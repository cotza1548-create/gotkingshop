const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'gotking2026';

const DATA_DIR = path.join(__dirname, 'data');
const CATALOG_FILE = path.join(DATA_DIR, 'catalog.json');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const NOTIFY_FILE = path.join(DATA_DIR, 'notify.json');


app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, x-admin-user, x-admin-pass');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    return fallback;
  }
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function requireAdmin(req, res, next) {
  const user = req.headers['x-admin-user'];
  const pass = req.headers['x-admin-pass'];
  if (user !== ADMIN_USER || pass !== ADMIN_PASS) {
    return res.status(401).json({ error: 'Unauthorized: Admin access only' });
  }
  next();
}


function getNotifyConfig() {
  const saved = readJson(NOTIFY_FILE, {});
  return {
    discordWebhookUrl: process.env.DISCORD_WEBHOOK_URL || saved.discordWebhookUrl || '',
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || saved.telegramBotToken || '',
    telegramChatId: process.env.TELEGRAM_CHAT_ID || saved.telegramChatId || '',
    lineChannelToken: process.env.LINE_CHANNEL_TOKEN || saved.lineChannelToken || '',
    lineAdminUserId: process.env.LINE_ADMIN_USER_ID || saved.lineAdminUserId || ''
  };
}

async function sendOrderNotification(eventLabel, order) {
  const cfg = getNotifyConfig();
  const results = [];
  const textMsg = [
    `${eventLabel} (${order.orderId})`,
    `เกม: ${order.gameName}`,
    `แพ็กเกจ: ${order.pkgName} x${order.qty || 1} (${order.total}฿)`,
    `${order.idLabel || 'UID'}: ${order.playerId}`,
    `ชำระผ่าน: ${order.pmLabel || '-'}`,
    `เวลา: ${order.time || '-'}`
  ].join('\n');

  if (cfg.discordWebhookUrl) {
    try {
      const r = await fetch(cfg.discordWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: `${eventLabel} **${order.orderId}**`,
          embeds: [{
            title: `${order.gameName} — ${order.pkgName} x${order.qty || 1}`,
            color: 61695,
            fields: [
              { name: order.idLabel || 'UID', value: '`' + order.playerId + '`', inline: true },
              { name: 'ยอดเงิน', value: `${order.total}฿`, inline: true },
              { name: 'ช่องทาง', value: order.pmLabel || '-', inline: true }
            ],
            footer: { text: `GOTKINGShop • ${order.time || ''}` }
          }]
        })
      });
      results.push({ channel: 'Discord', ok: r.ok });
    } catch (e) {
      results.push({ channel: 'Discord', ok: false, error: e.message });
    }
  }

  if (cfg.telegramBotToken && cfg.telegramChatId) {
    try {
      const tgText = `${eventLabel} <b>${order.orderId}</b>\n` +
        `เกม: ${order.gameName}\n` +
        `แพ็กเกจ: ${order.pkgName} x${order.qty || 1} (<b>${order.total}฿</b>)\n` +
        `${order.idLabel || 'UID'}: <code>${order.playerId}</code> (แตะเพื่อคัดลอก)\n` +
        `ชำระผ่าน: ${order.pmLabel || '-'} • ${order.time || '-'}`;
      const r = await fetch(`https://api.telegram.org/bot${cfg.telegramBotToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: cfg.telegramChatId,
          text: tgText,
          parse_mode: 'HTML'
        })
      });
      results.push({ channel: 'Telegram', ok: r.ok });
      if (order.slipData && order.slipData.startsWith('data:image/')) {
        const m = order.slipData.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
        if (m) {
          const buf = Buffer.from(m[2], 'base64');
          const fd = new FormData();
          fd.append('chat_id', cfg.telegramChatId);
          fd.append('caption', `สลิปออเดอร์ ${order.orderId} (${order.total}฿)`);
          fd.append('photo', new Blob([buf], { type: m[1] }), 'slip.jpg');
          await fetch(`https://api.telegram.org/bot${cfg.telegramBotToken}/sendPhoto`, { method: 'POST', body: fd });
        }
      }
    } catch (e) {
      results.push({ channel: 'Telegram', ok: false, error: e.message });
    }
  }

  if (cfg.lineChannelToken && cfg.lineAdminUserId) {
    try {
      const r = await fetch('https://api.line.me/v2/bot/message/push', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${cfg.lineChannelToken}`
        },
        body: JSON.stringify({
          to: cfg.lineAdminUserId,
          messages: [{ type: 'text', text: textMsg }]
        })
      });
      results.push({ channel: 'LINE', ok: r.ok });
    } catch (e) {
      results.push({ channel: 'LINE', ok: false, error: e.message });
    }
  }

  return results;
}

app.get('/admin', (req, res) => {
  res.redirect('/#admin');
});

app.get('/api/catalog', (req, res) => {
  res.json(readJson(CATALOG_FILE, { config: { lineId: '@436itbwd', deliveryTime: '1-15 นาที' }, games: [] }));
});

app.post('/api/orders', (req, res) => {
  const orders = readJson(ORDERS_FILE, []);
  const newOrder = {
    ...req.body,
    status: req.body.status || 'รอส่งสลิป',
    createdAt: new Date().toISOString()
  };
  orders.unshift(newOrder);
  writeJson(ORDERS_FILE, orders);
  sendOrderNotification('🛒 มีออเดอร์ใหม่!', newOrder).catch(() => {});
  res.status(201).json(newOrder);
});


app.patch('/api/orders/:orderId/slip', (req, res) => {
  const orders = readJson(ORDERS_FILE, []);
  const target = orders.find(o => o.orderId === req.params.orderId);
  if (!target) return res.status(404).json({ error: 'Order not found' });
  if (req.body.slipData) target.slipData = req.body.slipData;
  target.status = req.body.status || 'แนบสลิปแล้ว';
  writeJson(ORDERS_FILE, orders);
  res.json(target);
});


app.delete('/api/orders/:orderId', (req, res) => {
  const orders = readJson(ORDERS_FILE, []);
  const target = orders.find(o => o.orderId === req.params.orderId);
  if (!target) return res.json({ ok: true });
  if (target.status === 'สำเร็จ' || target.status === 'กำลังเติม') {
    return res.status(409).json({ error: 'ไม่สามารถยกเลิกออเดอร์ที่กำลังเติมหรือสำเร็จแล้วได้' });
  }
  const next = orders.filter(o => o.orderId !== req.params.orderId);
  writeJson(ORDERS_FILE, next);
  res.json({ ok: true });
});

app.get('/api/orders/status', (req, res) => {
  const ids = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean);
  const orders = readJson(ORDERS_FILE, []);
  const map = {};
  orders.forEach(o => {
    if (ids.includes(o.orderId)) {
      map[o.orderId] = { status: o.status, slipData: o.slipData || '' };
    }
  });
  res.json(map);
});

app.put('/api/admin/catalog', requireAdmin, (req, res) => {
  writeJson(CATALOG_FILE, req.body);
  res.json({ ok: true });
});


app.get('/api/admin/notify', requireAdmin, (req, res) => {
  res.json(getNotifyConfig());
});

app.put('/api/admin/notify', requireAdmin, (req, res) => {
  const next = {
    discordWebhookUrl: String(req.body.discordWebhookUrl || '').trim(),
    telegramBotToken: String(req.body.telegramBotToken || '').trim(),
    telegramChatId: String(req.body.telegramChatId || '').trim(),
    lineChannelToken: String(req.body.lineChannelToken || '').trim(),
    lineAdminUserId: String(req.body.lineAdminUserId || '').trim()
  };
  writeJson(NOTIFY_FILE, next);
  res.json({ ok: true, config: getNotifyConfig() });
});

app.post('/api/admin/notify/test', requireAdmin, async (req, res) => {
  const sample = {
    orderId: 'GK-TEST',
    gameName: 'Free Fire',
    pkgName: '1,052 เพชร',
    qty: 1,
    total: 294,
    idLabel: 'UID',
    playerId: '1234567890',
    pmLabel: 'PromptPay QR',
    time: 'ทดสอบระบบ'
  };
  const results = await sendOrderNotification('🔔 ทดสอบแจ้งเตือน GOTKINGShop', sample);
  res.json({ ok: results.some(r => r.ok), results });
});

app.get('/api/admin/orders', requireAdmin, (req, res) => {
  res.json(readJson(ORDERS_FILE, []));
});

app.patch('/api/admin/orders/:orderId', requireAdmin, (req, res) => {
  const orders = readJson(ORDERS_FILE, []);
  const target = orders.find(o => o.orderId === req.params.orderId);
  if (!target) return res.status(404).json({ error: 'Order not found' });
  if (req.body.status) target.status = req.body.status;
  writeJson(ORDERS_FILE, orders);
  res.json(target);
});

app.delete('/api/admin/orders/:orderId', requireAdmin, (req, res) => {
  const orders = readJson(ORDERS_FILE, []).filter(o => o.orderId !== req.params.orderId);
  writeJson(ORDERS_FILE, orders);
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`GOTKINGShop server running at http://localhost:${PORT}`);
});
