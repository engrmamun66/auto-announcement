const https = require('https');
const http_module = require('http');
const url = require('url');
const fs = require('fs');
const path = require('path');
const { getSettings } = require('./settings');
const checkAccess = require('./checkaccess');

const logDir = path.join(__dirname, '../logs');
if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });

const smsLogFile = path.join(logDir, 'sms-debug.log');
function logSmsDebug(msg) {
  const timestamp = new Date().toISOString();
  fs.appendFileSync(smsLogFile, `[${timestamp}] ${JSON.stringify(msg)}\n`);
}

class ClassSms {
  constructor(db) {
    this.db = db;
  }

  // ── Templates ──────────────────────────────────────────────────────────────

  getTemplates(req, res) {
    this.db.all(`SELECT * FROM sms_templates ORDER BY id ASC`, [], (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows || []);
    });
  }

  addTemplate(req, res) {
    const { title, message, type = 'custom' } = req.body;
    if (!title || !message) return res.status(400).json({ error: 'title and message required' });
    this.db.run(
      `INSERT INTO sms_templates (title, message, type) VALUES (?, ?, ?)`,
      [title, message, type],
      function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ id: this.lastID, title, message, type });
      }
    );
  }

  updateTemplate(req, res) {
    const { id } = req.params;
    const { title, message, type } = req.body;
    this.db.run(
      `UPDATE sms_templates SET title = ?, message = ?, type = ? WHERE id = ?`,
      [title, message, type, id],
      function(err) {
        if (err) return res.status(500).json({ error: err.message });
        if (this.changes === 0) return res.status(404).json({ error: 'not found' });
        res.json({ ok: true });
      }
    );
  }

  deleteTemplate(req, res) {
    const { id } = req.params;
    this.db.run(`DELETE FROM sms_templates WHERE id = ?`, [id], function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ ok: true });
    });
  }

  // ── Send ───────────────────────────────────────────────────────────────────

  async _sendSmsInternal(numbers, message) {
    if (!numbers || !numbers.length || !message) {
      throw new Error('numbers and message required');
    }

    let smsConfig = {};
    try {
      const allSettings = await getSettings(this.db);
      smsConfig = allSettings?.settings?.sms || {};
    } catch (getSettingsError) {
      smsConfig = global.config?.sms || {};
    }

    if (!smsConfig.enabled) throw new Error('SMS not enabled in config');

    const { api_base_url, api_key, sender_id, provider, user_name } = smsConfig;
    if (!api_key) throw new Error('api_key not configured');

    const normalizedNumbers = numbers.map(n => {
      let num = String(n).replace(/^\+/, '');
      if (!num.startsWith('88')) num = '88' + num;
      return num;
    });

    const request = { api_base_url, sender_id, provider, user_name, numbers: normalizedNumbers, message };

    const allowed = await checkAccess.IsAppAllowedToSendSms();
    if (!allowed) {
      const err = new Error('App access restricted — SMS not sent');
      this._logSms(normalizedNumbers, message, 'failed', request, err.message);
      throw err;
    }

    try {
      const response = await this._dispatch({ api_base_url, api_key, sender_id, provider, user_name }, normalizedNumbers, message);
      this._logSms(normalizedNumbers, message, 'success', request, response);
      return response;
    } catch (e) {
      this._logSms(normalizedNumbers, message, 'failed', request, e.message);
      throw e;
    }
  }

  _logSms(numbers, message, status, request, response) {
    this.db.run(
      `INSERT INTO sms_logs (numbers, message, status, request, response) VALUES (?, ?, ?, ?, ?)`,
      [
        Array.isArray(numbers) ? numbers.join(',') : String(numbers),
        message,
        status,
        JSON.stringify(request),
        typeof response === 'string' ? response : JSON.stringify(response),
      ],
      (err) => {
        if (err) console.error('Error inserting sms_logs row:', err.message);
      }
    );
    // Keep sms_logs from growing forever — drop anything older than 366 days on every send.
    this.db.run(`DELETE FROM sms_logs WHERE created < datetime('now', '-366 days')`, [], (err) => {
      if (err) console.error('Error pruning old sms_logs rows:', err.message);
    });
  }

  getLogs(req, res) {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(200, parseInt(req.query.limit) || 50);
    const offset = (page - 1) * limit;

    this.db.get(`SELECT COUNT(*) as total FROM sms_logs`, [], (countErr, countRow) => {
      if (countErr) return res.status(500).json({ error: countErr.message });
      this.db.all(
        `SELECT * FROM sms_logs ORDER BY id DESC LIMIT ? OFFSET ?`,
        [limit, offset],
        (err, rows) => {
          if (err) return res.status(500).json({ error: err.message });
          res.json({ total: countRow?.total || 0, page, limit, rows: rows || [] });
        }
      );
    });
  }

  async sendSms(req, res) {
    const { numbers, message } = req.body;

    try {
      const result = await this._sendSmsInternal(numbers, message);
      res.json({ ok: true, result });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  }

  async checkBalance(req, res) {
    try {
      let smsConfig = {};
      try {
        const allSettings = await getSettings(this.db);
        smsConfig = allSettings?.settings?.sms || {};
        logSmsDebug({ source: 'DB', action: 'checkBalance', smsConfig, settingsKeys: Object.keys(allSettings?.settings || {}) });
      } catch (getSettingsError) {
        smsConfig = global.config?.sms || {};
        logSmsDebug({ source: 'fallback', action: 'checkBalance', error: getSettingsError.message, smsConfig });
      }

      if (!smsConfig.enabled) return res.status(403).json({ error: 'SMS not enabled in config' });

      const { api_base_url, api_key, provider, user_name } = smsConfig;
      if (!api_key) return res.status(400).json({ error: 'api_key not configured' });

      let result;
      if (provider === 'mimsms') {
        result = await this._balanceCheckMimSms({ api_base_url, api_key, user_name });
      } else {
        return res.status(501).json({ error: 'Balance check not supported for this provider' });
      }
      res.json({ ok: true, balance: result });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  }

  _dispatch({ api_base_url, api_key, sender_id, provider, user_name }, numbers, message) {
    if (provider === 'mimsms') {
      return this._dispatchMimSms({ api_base_url, api_key, sender_id, user_name }, numbers, message);
    }
    return this._dispatchSslWireless({ api_base_url, api_key, sender_id }, numbers, message);
  }

  _dispatchMimSms({ api_base_url, api_key, sender_id, user_name }, numbers, message) {
    return new Promise((resolve, reject) => {
      const base = api_base_url || 'https://api.mimsms.com';
      const parsed = url.parse(base);
      const isHttps = parsed.protocol === 'https:';
      const lib = isHttps ? https : http_module;

      const body = JSON.stringify({
        UserName: user_name,
        Apikey: api_key,
        MobileNumber: numbers.join(','),
        SenderName: sender_id,
        TransactionType: 'T',
        Message: message,
      });

      const options = {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: '/api/SmsSending/OneToMany',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'Authorization': 'bearer',
        },
      };

      console.log(`📨 SMS Request → MIMSMS API:`);
      console.log(`   Host: ${options.hostname}:${options.port}`);
      console.log(`   Path: ${options.path}`);
      console.log(`   Recipients: ${numbers.join(', ')}`);
      console.log(`   Sender: ${sender_id}`);

      const req = lib.request(options, (resp) => {
        let data = '';
        resp.on('data', d => { data += d; });
        resp.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (parsed.statusCode && parsed.statusCode !== '200') {
              console.error(`❌ MIMSMS Error [${parsed.statusCode}]: ${parsed.responseResult || parsed.status}`);
              return reject(new Error(parsed.responseResult || `MiMSMS Error: ${parsed.status}`));
            }
            console.log(`✅ MIMSMS Response: ${parsed.statusCode || 'Success'}`);
            resolve(parsed);
          } catch (e) {
            console.log(`✅ MIMSMS Response received`);
            resolve(data);
          }
        });
      });
      req.on('error', (err) => {
        console.error(`❌ MIMSMS Request Error: ${err.message}`);
        reject(err);
      });
      req.write(body);
      req.end();
    });
  }

  _balanceCheckMimSms({ api_base_url, api_key, user_name }) {
    return new Promise((resolve, reject) => {
      const base = api_base_url || 'https://api.mimsms.com';
      const parsed = url.parse(base);
      const isHttps = parsed.protocol === 'https:';
      const lib = isHttps ? https : http_module;

      const body = JSON.stringify({
        UserName: user_name,
        Apikey: api_key,
      });

      const options = {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: '/api/SmsSending/balanceCheck',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'Authorization': 'bearer',
        },
      };

      console.log(`🔍 Balance Check → MIMSMS API:`);
      console.log(`   Host: ${options.hostname}:${options.port}`);
      console.log(`   Path: ${options.path}`);
      console.log(`   User: ${user_name}`);

      const req = lib.request(options, (resp) => {
        let data = '';
        resp.on('data', d => { data += d; });
        resp.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (parsed.statusCode && parsed.statusCode !== '200') {
              console.error(`❌ Balance Check Error [${parsed.statusCode}]: ${parsed.responseResult || parsed.status}`);
              return reject(new Error(parsed.responseResult || `Balance check failed: ${parsed.status}`));
            }
            console.log(`✅ Balance Check Response: ${parsed.statusCode || 'Success'}`);
            resolve(parsed);
          } catch (e) {
            console.log(`✅ Balance Check Response received`);
            resolve(data);
          }
        });
      });
      req.on('error', (err) => {
        console.error(`❌ Balance Check Error: ${err.message}`);
        reject(err);
      });
      req.write(body);
      req.end();
    });
  }

  _dispatchSslWireless({ api_base_url, api_key, sender_id }, numbers, message) {
    return new Promise((resolve, reject) => {
      const to = numbers.join(',');
      const parsed = url.parse(api_base_url);
      const isHttps = parsed.protocol === 'https:';
      const lib = isHttps ? https : http_module;

      const body = JSON.stringify({ api_key, msg: message, to, sender_id });
      const options = {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.path + '/send-sms',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      };

      console.log(`📨 SMS Request → SSL Wireless API:`);
      console.log(`   Host: ${options.hostname}:${options.port}`);
      console.log(`   Path: ${options.path}`);
      console.log(`   Recipients: ${numbers.join(', ')}`);
      console.log(`   Sender: ${sender_id}`);

      const req = lib.request(options, (resp) => {
        let data = '';
        resp.on('data', d => { data += d; });
        resp.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            console.log(`✅ SSL Wireless Response:`, JSON.stringify(parsed));
            resolve(parsed);
          } catch (e) {
            console.log(`✅ SSL Wireless Response received`);
            resolve(data);
          }
        });
      });
      req.on('error', (err) => {
        console.error(`❌ SSL Wireless Error: ${err.message}`);
        reject(err);
      });
      req.write(body);
      req.end();
    });
  }
}

module.exports = ClassSms;
