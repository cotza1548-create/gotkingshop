const express = require('express');
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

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
    slipokApiUrl: process.env.SLIPOK_API_URL || saved.slipokApiUrl || 'https://api.slipok.com/api/line/apikey/83909',
    slipokApiKey: process.env.SLIPOK_API_KEY || saved.slipokApiKey || '',
    discordWebhookUrl: process.env.DISCORD_WEBHOOK_URL || saved.discordWebhookUrl || '',
    discordBotToken: process.env.DISCORD_BOT_TOKEN || saved.discordBotToken || '',
    discordChannelId: process.env.DISCORD_CHANNEL_ID || saved.discordChannelId || '',
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || saved.telegramBotToken || '',
    telegramChatId: process.env.TELEGRAM_CHAT_ID || saved.telegramChatId || '',
    lineChannelToken: process.env.LINE_CHANNEL_TOKEN || saved.lineChannelToken || '',
    lineAdminUserId: process.env.LINE_ADMIN_USER_ID || saved.lineAdminUserId || ''
  };
}

const SLIPOK_ERROR_MAP = {
  1000: 'กรุณาส่งรูปสลิปที่มี QR Code ชัดเจน',
  1001: 'ไม่พบข้อมูลสลิปในระบบธนาคาร',
  1002: 'รูปแบบการเชื่อมต่อ SlipOK ไม่ถูกต้อง',
  1003: 'API Key ของ SlipOK ไม่ถูกต้องหรือหมดอายุ',
  1004: 'โควต้าตรวจสลิป SlipOK หมดแล้ว',
  1005: 'ไฟล์ไม่ใช่รูปภาพ (รองรับ JPG / PNG)',
  1006: 'รูปสลิปไม่ชัดเจน อ่าน QR Code ไม่ได้',
  1007: 'รูปภาพไม่มี QR Code ของสลิปโอนเงิน',
  1008: 'QR Code นี้ไม่ใช่สลิปโอนเงินธนาคาร',
  1010: 'ธนาคารต้นทางกำลังประมวลผล กรุณารอสักครู่แล้วลองใหม่',
  1012: 'สลิปซ้ำ! สลิปนี้เคยถูกใช้งานไปแล้ว',
  1013: 'ยอดเงินในสลิปไม่ตรงกับยอดที่ต้องชำระ',
  1014: 'บัญชีผู้รับเงินในสลิปไม่ตรงกับบัญชีของร้าน GOTKINGShop'
};

async function verifySlipWithSlipOK(slipDataUrl, expectedAmount) {
  const cfg = getNotifyConfig();
  if (!cfg.slipokApiUrl || !cfg.slipokApiKey) {
    return { skipped: true, ok: true };
  }
  const m = String(slipDataUrl || '').match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!m) {
    return { ok: false, error: 'รูปแบบไฟล์รูปสลิปไม่ถูกต้อง' };
  }
  const buf = Buffer.from(m[2], 'base64');
  const fd = new FormData();
  fd.append('files', new Blob([buf], { type: m[1] }), 'slip.jpg');
  fd.append('amount', String(Number(expectedAmount) || 0));
  fd.append('log', 'true');

  try {
    const resp = await fetch(cfg.slipokApiUrl, {
      method: 'POST',
      headers: { 'x-authorization': cfg.slipokApiKey },
      body: fd
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || json.success === false) {
      const code = Number(json.code || (json.data && json.data.code) || 0);
      const msg = SLIPOK_ERROR_MAP[code] || json.message || 'สลิปไม่ผ่านการตรวจสอบจากธนาคาร';
      return { ok: false, code, error: msg };
    }
    return {
      ok: true,
      transRef: (json.data && json.data.transRef) || '',
      amount: (json.data && json.data.amount) || expectedAmount,
      sender: (json.data && json.data.sender && json.data.sender.displayName) || ''
    };
  } catch (err) {
    return { ok: false, error: 'เชื่อมต่อระบบตรวจสลิปไม่สำเร็จ กรุณาลองใหม่อีกครั้ง' };
  }
}

async function sendDiscordBotMessage(channelId, token, payload) {
  if (!channelId || !token) return null;
  try {
    const r = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bot ${token}`
      },
      body: JSON.stringify(payload)
    });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null;
  }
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

  const embedPayload = {
    content: `${eventLabel} **${order.orderId}**\nส่งรูปหลักฐานการเติมในห้องนี้ (หรือ Reply ข้อความนี้) เพื่อเปลี่ยนสถานะเป็น **เติมสำเร็จ** อัตโนมัติ`,
    embeds: [{
      title: `${order.gameName} — ${order.pkgName} x${order.qty || 1}`,
      color: 61695,
      fields: [
        { name: order.idLabel || 'UID', value: '`' + order.playerId + '`', inline: true },
        { name: 'ยอดเงิน', value: `${order.total}฿`, inline: true },
        { name: 'สถานะเว็บ', value: order.status || 'กำลังเติม', inline: true }
      ],
      footer: { text: `GOTKINGShop • ${order.time || ''}` }
    }]
  };

  if (cfg.discordBotToken && cfg.discordChannelId) {
    const msg = await sendDiscordBotMessage(cfg.discordChannelId, cfg.discordBotToken, embedPayload);
    if (msg && msg.id) {
      order.discordMessageId = msg.id;
      results.push({ channel: 'Discord Bot', ok: true });
    } else {
      results.push({ channel: 'Discord Bot', ok: false });
    }
  } else if (cfg.discordWebhookUrl) {
    try {
      const sep = cfg.discordWebhookUrl.includes('?') ? '&' : '?';
      const r = await fetch(`${cfg.discordWebhookUrl}${sep}wait=true`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(embedPayload)
      });
      if (r.ok) {
        const msg = await r.json().catch(() => null);
        if (msg && msg.id) order.discordMessageId = msg.id;
      }
      results.push({ channel: 'Discord Webhook', ok: r.ok });
    } catch (e) {
      results.push({ channel: 'Discord Webhook', ok: false, error: e.message });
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

// ==========================================
// Zero-dependency Discord Gateway Bot Client
// Listens for proof images in Discord -> marks order as 'สำเร็จ'
// ==========================================
let discordBotState = {
  connected: false,
  botTag: '',
  lastError: '',
  socket: null,
  heartbeatTimer: null,
  reconnectTimer: null,
  activeToken: ''
};

function createRawWssClient(urlStr, onOpen, onJsonMessage, onClose) {
  const u = new URL(urlStr);
  const key = crypto.randomBytes(16).toString('base64');
  const req = https.request({
    hostname: u.hostname,
    port: u.port || 443,
    path: u.pathname + u.search,
    method: 'GET',
    headers: {
      'Connection': 'Upgrade',
      'Upgrade': 'websocket',
      'Sec-WebSocket-Key': key,
      'Sec-WebSocket-Version': '13'
    }
  });

  let closed = false;
  let socketRef = null;
  let recvBuf = Buffer.alloc(0);

  function cleanup(reason) {
    if (closed) return;
    closed = true;
    try { if (socketRef) socketRef.destroy(); } catch (e) {}
    onClose(reason || 'closed');
  }

  function sendFrame(opcode, payloadBuf) {
    if (closed || !socketRef || socketRef.destroyed) return;
    const mask = crypto.randomBytes(4);
    const len = payloadBuf.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
      mask.copy(header, 2);
    } else if (len < 65536) {
      header = Buffer.alloc(8);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
      mask.copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
      mask.copy(header, 10);
    }
    const masked = Buffer.alloc(len);
    for (let i = 0; i < len; i++) masked[i] = payloadBuf[i] ^ mask[i & 3];
    socketRef.write(Buffer.concat([header, masked]));
  }

  req.on('upgrade', (res, socket) => {
    socketRef = socket;
    socket.on('error', (err) => cleanup(err.message));
    socket.on('close', () => cleanup('socket closed'));
    socket.on('data', (chunk) => {
      recvBuf = Buffer.concat([recvBuf, chunk]);
      while (recvBuf.length >= 2) {
        const b0 = recvBuf[0];
        const b1 = recvBuf[1];
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (recvBuf.length < 4) return;
          len = recvBuf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (recvBuf.length < 10) return;
          len = Number(recvBuf.readBigUInt64BE(2));
          offset = 10;
        }
        const total = offset + (masked ? 4 : 0) + len;
        if (recvBuf.length < total) return;
        let payload = recvBuf.subarray(offset + (masked ? 4 : 0), total);
        if (masked) {
          const m = recvBuf.subarray(offset, offset + 4);
          const unmasked = Buffer.alloc(len);
          for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ m[i & 3];
          payload = unmasked;
        }
        recvBuf = recvBuf.subarray(total);
        if (opcode === 8) {
          cleanup('gateway closed');
          return;
        } else if (opcode === 9) {
          sendFrame(10, payload);
        } else if (opcode === 1) {
          try {
            onJsonMessage(JSON.parse(payload.toString('utf8')));
          } catch (e) {}
        }
      }
    });
    onOpen({
      sendJson: (obj) => sendFrame(1, Buffer.from(JSON.stringify(obj), 'utf8')),
      close: () => {
        try { sendFrame(8, Buffer.alloc(0)); } catch (e) {}
        cleanup('manual close');
      }
    });
  });

  req.on('error', (err) => cleanup(err.message));
  req.end();
}

function stopDiscordBot() {
  if (discordBotState.heartbeatTimer) {
    clearInterval(discordBotState.heartbeatTimer);
    discordBotState.heartbeatTimer = null;
  }
  if (discordBotState.reconnectTimer) {
    clearTimeout(discordBotState.reconnectTimer);
    discordBotState.reconnectTimer = null;
  }
  if (discordBotState.socket) {
    discordBotState.socket.close();
    discordBotState.socket = null;
  }
  discordBotState.connected = false;
  discordBotState.botTag = '';
}

function handleDiscordMessageCreate(msg) {
  if (!msg || !msg.author || msg.author.bot) return;
  const cfg = getNotifyConfig();
  if (cfg.discordChannelId && msg.channel_id !== cfg.discordChannelId) return;

  const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
  const hasImage = attachments.some(a =>
    (a.content_type && a.content_type.startsWith('image/')) ||
    /\.(png|jpe?g|webp|gif)$/i.test(a.filename || '')
  );
  if (!hasImage) return;

  const orders = readJson(ORDERS_FILE, []);
  let target = null;

  // 1. Check if admin replied directly to the bot's order notification message
  if (msg.referenced_message) {
    const refId = msg.referenced_message.id;
    target = orders.find(o => o.discordMessageId === refId && o.status !== 'สำเร็จ');
    if (!target) {
      const refText = [
        msg.referenced_message.content || '',
        ...(msg.referenced_message.embeds || []).map(e => `${e.title || ''} ${e.description || ''}`)
      ].join(' ');
      const mRef = refText.match(/GK-\d+/i);
      if (mRef) {
        target = orders.find(o => o.orderId.toUpperCase() === mRef[0].toUpperCase() && o.status !== 'สำเร็จ');
      }
    }
  }

  // 2. Check if admin typed GK-XXXX alongside the image
  if (!target && msg.content) {
    const mTxt = msg.content.match(/GK-\d+/i);
    if (mTxt) {
      target = orders.find(o => o.orderId.toUpperCase() === mTxt[0].toUpperCase() && o.status !== 'สำเร็จ');
    }
  }

  // 3. Otherwise pick the oldest active order waiting to be fulfilled ('กำลังเติม' or 'แนบสลิปแล้ว')
  if (!target) {
    const activeQueue = orders.filter(o => o.status === 'กำลังเติม' || o.status === 'แนบสลิปแล้ว');
    if (activeQueue.length > 0) {
      target = activeQueue[activeQueue.length - 1];
    }
  }

  if (!target) return;

  // Mark order as completed on the website WITHOUT attaching proof image to website
  target.status = 'สำเร็จ';
  target.completedAt = new Date().toISOString();
  writeJson(ORDERS_FILE, orders);

  if (cfg.discordBotToken && msg.channel_id) {
    sendDiscordBotMessage(msg.channel_id, cfg.discordBotToken, {
      content: `✅ อัปเดตออเดอร์ **${target.orderId}** (${target.gameName} • ${target.idLabel || 'UID'}: \`${target.playerId}\`) เป็น **เติมสำเร็จแล้ว** บนหน้าเว็บเรียบร้อย!`,
      message_reference: { message_id: msg.id }
    }).catch(() => {});
  }
}

function startDiscordBot() {
  const cfg = getNotifyConfig();
  const token = (cfg.discordBotToken || '').trim();
  if (!token) {
    stopDiscordBot();
    return;
  }
  if (discordBotState.socket && discordBotState.activeToken === token) return;

  stopDiscordBot();
  discordBotState.activeToken = token;
  let lastSeq = null;

  createRawWssClient(
    'wss://gateway.discord.gg/?v=10&encoding=json',
    (ws) => {
      discordBotState.socket = ws;
      discordBotState.lastError = '';
    },
    (pkt) => {
      if (pkt.s !== null && pkt.s !== undefined) lastSeq = pkt.s;
      if (pkt.op === 10 && pkt.d && pkt.d.heartbeat_interval) {
        if (discordBotState.heartbeatTimer) clearInterval(discordBotState.heartbeatTimer);
        discordBotState.heartbeatTimer = setInterval(() => {
          if (discordBotState.socket) {
            discordBotState.socket.sendJson({ op: 1, d: lastSeq });
          }
        }, pkt.d.heartbeat_interval);

        discordBotState.socket.sendJson({
          op: 2,
          d: {
            token,
            intents: 33281, // GUILDS (1) + GUILD_MESSAGES (512) + MESSAGE_CONTENT (32768)
            properties: { os: 'linux', browser: 'gotkingshop', device: 'gotkingshop' }
          }
        });
      } else if (pkt.op === 0) {
        if (pkt.t === 'READY' && pkt.d && pkt.d.user) {
          discordBotState.connected = true;
          discordBotState.botTag = `${pkt.d.user.username}`;
          console.log(`Discord Bot connected as ${discordBotState.botTag}`);
        } else if (pkt.t === 'MESSAGE_CREATE') {
          handleDiscordMessageCreate(pkt.d);
        }
      }
    },
    (reason) => {
      discordBotState.connected = false;
      discordBotState.socket = null;
      if (discordBotState.heartbeatTimer) {
        clearInterval(discordBotState.heartbeatTimer);
        discordBotState.heartbeatTimer = null;
      }
      const latestToken = (getNotifyConfig().discordBotToken || '').trim();
      if (latestToken) {
        discordBotState.lastError = reason;
        discordBotState.reconnectTimer = setTimeout(() => startDiscordBot(), 6000);
      }
    }
  );
}

// ==========================================
// Routes
// ==========================================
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
    status: req.body.status || 'รอแนบสลิป',
    createdAt: new Date().toISOString()
  };
  orders.unshift(newOrder);
  writeJson(ORDERS_FILE, orders);
  res.status(201).json(newOrder);
});

app.patch('/api/orders/:orderId/slip', async (req, res) => {
  const orders = readJson(ORDERS_FILE, []);
  const target = orders.find(o => o.orderId === req.params.orderId);
  if (!target) return res.status(404).json({ error: 'ไม่พบเลขออเดอร์นี้ในระบบ' });
  if (!req.body.slipData) return res.status(400).json({ error: 'กรุณาแนบรูปสลิปก่อนยืนยัน' });

  // Prevent duplicate slip reuse across orders in local DB too
  const slipHash = crypto.createHash('sha256').update(String(req.body.slipData)).digest('hex');
  const dupLocal = orders.find(o => o.orderId !== target.orderId && o.slipHash === slipHash && o.slipVerified);
  if (dupLocal) {
    return res.status(400).json({ ok: false, error: 'สลิปซ้ำ! สลิปนี้ถูกใช้กับออเดอร์อื่นไปแล้ว' });
  }

  const check = await verifySlipWithSlipOK(req.body.slipData, target.total);
  if (!check.ok) {
    return res.status(400).json({ ok: false, error: check.error || 'สลิปไม่ผ่านการตรวจสอบ' });
  }

  if (check.transRef) {
    const dupRef = orders.find(o => o.orderId !== target.orderId && o.slipTransRef === check.transRef);
    if (dupRef) {
      return res.status(400).json({ ok: false, error: 'สลิปซ้ำ! รหัสอ้างอิงธนาคารนี้ถูกใช้ไปแล้ว' });
    }
    target.slipTransRef = check.transRef;
  }

  target.slipData = req.body.slipData;
  target.slipHash = slipHash;
  target.slipVerified = !check.skipped;
  target.status = !check.skipped ? 'กำลังเติม' : (req.body.status || 'แนบสลิปแล้ว');

  const label = !check.skipped ? '✅ สลิปผ่านแล้ว! กำลังเติม' : '🛒 มีออเดอร์ใหม่ (แนบสลิปแล้ว)';
  await sendOrderNotification(label, target).catch(() => {});

  writeJson(ORDERS_FILE, orders);
  res.json({ ok: true, verified: !check.skipped, order: target });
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
      map[o.orderId] = { status: o.status, slipData: o.slipData || '', slipVerified: !!o.slipVerified };
    }
  });
  res.json(map);
});

app.put('/api/admin/catalog', requireAdmin, (req, res) => {
  writeJson(CATALOG_FILE, req.body);
  res.json({ ok: true });
});

app.get('/api/admin/notify', requireAdmin, (req, res) => {
  res.json({
    ...getNotifyConfig(),
    botConnected: discordBotState.connected,
    botTag: discordBotState.botTag
  });
});

app.put('/api/admin/notify', requireAdmin, (req, res) => {
  const next = {
    slipokApiUrl: String(req.body.slipokApiUrl || '').trim(),
    slipokApiKey: String(req.body.slipokApiKey || '').trim(),
    discordWebhookUrl: String(req.body.discordWebhookUrl || '').trim(),
    discordBotToken: String(req.body.discordBotToken || '').trim(),
    discordChannelId: String(req.body.discordChannelId || '').trim(),
    telegramBotToken: String(req.body.telegramBotToken || '').trim(),
    telegramChatId: String(req.body.telegramChatId || '').trim(),
    lineChannelToken: String(req.body.lineChannelToken || '').trim(),
    lineAdminUserId: String(req.body.lineAdminUserId || '').trim()
  };
  writeJson(NOTIFY_FILE, next);
  startDiscordBot();
  setTimeout(() => {
    res.json({
      ok: true,
      config: getNotifyConfig(),
      botConnected: discordBotState.connected,
      botTag: discordBotState.botTag
    });
  }, 1200);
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
    status: 'กำลังเติม',
    time: 'ทดสอบระบบ'
  };
  const results = await sendOrderNotification('🔔 ทดสอบแจ้งเตือน GOTKINGShop', sample);
  res.json({ ok: results.some(r => r.ok), results, botConnected: discordBotState.connected });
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
  startDiscordBot();
});
