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
const USERS_FILE = path.join(DATA_DIR, 'users.json');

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

function parseDataUriToFile(dataUri, orderId) {
  if (!dataUri || typeof dataUri !== 'string') return null;
  const m = dataUri.match(/^data:(image\/(png|jpeg|jpg|webp|gif));base64,(.+)$/i);
  if (!m) return null;
  const rawMime = m[1].toLowerCase();
  const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  const ext = m[2].toLowerCase() === 'jpeg' ? 'jpg' : m[2].toLowerCase();
  const safeOrder = String(orderId || 'order').replace(/[^A-Za-z0-9_-]/g, '');
  try {
    const buffer = Buffer.from(m[3], 'base64');
    if (!buffer.length || buffer.length > 8 * 1024 * 1024) return null;
    return { buffer, mime, ext, filename: `slip-${safeOrder}.${ext}` };
  } catch (_) {
    return null;
  }
}

function buildDiscordFormData(payload, slipFile) {
  const form = new FormData();
  form.append('payload_json', JSON.stringify(payload));
  form.append('files[0]', new Blob([slipFile.buffer], { type: slipFile.mime }), slipFile.filename);
  return form;
}

async function sendDiscordBotMessage(channelId, token, payload, slipFile = null) {
  if (!channelId || !token) return null;
  try {
    const url = `https://discord.com/api/v10/channels/${channelId}/messages`;
    const reqInit = slipFile
      ? {
          method: 'POST',
          headers: { 'Authorization': `Bot ${token}` },
          body: buildDiscordFormData(payload, slipFile)
        }
      : {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bot ${token}`
          },
          body: JSON.stringify(payload)
        };
    const r = await fetch(url, reqInit);
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function lookupPlayerNickname(gameId, rawPlayerId) {
  const game = String(gameId || '').toLowerCase().trim();
  const playerId = String(rawPlayerId || '').trim();
  if (!playerId) {
    return { ok: false, found: false, error: 'กรุณากรอกไอดีเกมก่อนตรวจสอบ' };
  }

  // 1. Roblox — Official Free Public API (Username -> DisplayName + Avatar Headshot)
  if (game === 'roblox') {
    const cleanUser = playerId.replace(/^@+/, '').trim();
    if (!/^[A-Za-z0-9_]{3,20}$/.test(cleanUser)) {
      return { ok: false, found: false, error: 'รูปแบบ @Username Roblox ไม่ถูกต้อง (3-20 ตัวอักษรภาษาอังกฤษ ตัวเลข หรือ _)' };
    }
    try {
      const r = await fetchWithTimeout('https://users.roblox.com/v1/usernames/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ usernames: [cleanUser], excludeBannedUsers: false })
      }, 9000);
      if (!r.ok) throw new Error('Roblox API HTTP ' + r.status);
      const json = await r.json();
      const user = json && Array.isArray(json.data) ? json.data[0] : null;
      if (!user || !user.id) {
        return {
          ok: true,
          found: false,
          live: true,
          game: 'roblox',
          error: `ไม่พบบัญชี Roblox "${cleanUser}" กรุณาเช็ก @Username ให้ตรง (ไม่ใช่ Display Name)`
        };
      }
      let avatar = '';
      try {
        const av = await fetchWithTimeout(
          `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${encodeURIComponent(user.id)}&size=150x150&format=Png&isCircular=true`,
          { headers: { 'Accept': 'application/json' } },
          6000
        );
        if (av.ok) {
          const avJson = await av.json();
          if (avJson && Array.isArray(avJson.data) && avJson.data[0] && avJson.data[0].imageUrl) {
            avatar = avJson.data[0].imageUrl;
          }
        }
      } catch (_) {}
      const displayName = user.displayName || user.name;
      return {
        ok: true,
        found: true,
        live: true,
        game: 'roblox',
        playerId: user.name,
        userId: String(user.id),
        nickname: displayName,
        username: user.name,
        avatar,
        meta: `@${user.name} • User ID: ${user.id}`
      };
    } catch (err) {
      return {
        ok: true,
        found: null,
        live: false,
        formatOk: true,
        game: 'roblox',
        playerId: cleanUser,
        message: 'รูปแบบ Username ถูกต้อง แต่เชื่อมต่อเซิร์ฟเวอร์ Roblox ช้าในขณะนี้ สามารถกดยืนยันหรือกรอกชื่อแสดงเพื่อเช็กตรงก่อนเติมได้'
      };
    }
  }

  // 2. Free Fire — Numeric UID Validation + Free Community UID Checker API
  if (game === 'freefire') {
    if (!/^\d{5,15}$/.test(playerId)) {
      return { ok: false, found: false, error: 'รูปแบบ UID Free Fire ต้องเป็นตัวเลข 5–15 หลัก' };
    }
    try {
      const r = await fetchWithTimeout(
        `https://auraffxserverinfocheckerapi.onrender.com/api/player?uid=${encodeURIComponent(playerId)}`,
        { headers: { 'Accept': 'application/json' } },
        12000
      );
      if (r.ok) {
        const json = await r.json();
        const basic = (json && (json.basicInfo || json.basic_info || json.player || json.data || json)) || {};
        const nick = basic.nickname || basic.nickName || basic.name || json.nickname || '';
        if (nick) {
          const level = basic.level || json.level || '';
          const region = basic.region || json.region || '';
          const guild = (json.clanBasicInfo && json.clanBasicInfo.clanName) ||
                        (json.guild && json.guild.name) || basic.clanName || '';
          const metaParts = [];
          if (level) metaParts.push(`Lv.${level}`);
          if (region) metaParts.push(`โซน ${region}`);
          if (guild) metaParts.push(`กิลด์ ${guild}`);
          return {
            ok: true,
            found: true,
            live: true,
            game: 'freefire',
            playerId,
            nickname: String(nick),
            avatar: '',
            meta: metaParts.join(' • ') || `UID: ${playerId}`
          };
        }
        if (json && json.found === false) {
          return {
            ok: true,
            found: false,
            live: true,
            game: 'freefire',
            error: `ไม่พบตัวละคร Free Fire สำหรับ UID ${playerId}`
          };
        }
      }
    } catch (_) {}

    return {
      ok: true,
      found: null,
      live: false,
      formatOk: true,
      game: 'freefire',
      playerId,
      message: 'รูปแบบ UID ถูกต้อง (ระบบดึงชื่อจากเซิร์ฟเวอร์ Free Fire ภายนอกตอบช้า กรุณากรอกชื่อตัวละครยืนยันเพื่อให้แอดมินเช็กตรงก่อนเติม)'
    };
  }

  // 3. Optional RapidAPI GameIDChecker for RoV / PUBG Mobile (if configured in env)
  const rapidKey = process.env.GAMEID_RAPIDAPI_KEY || '';
  const rapidHost = process.env.GAMEID_RAPIDAPI_HOST || '';
  const formatValid =
    game === 'pubg' ? /^\d{6,15}$/.test(playerId) :
    game === 'rov' ? /^[A-Za-z0-9_-]{6,64}$/.test(playerId) :
    playerId.length >= 4;

  if (!formatValid) {
    return {
      ok: false,
      found: false,
      error: game === 'pubg'
        ? 'รูปแบบ UID PUBG Mobile ต้องเป็นตัวเลข 6–15 หลัก'
        : 'รูปแบบ Open ID RoV ไม่ถูกต้อง กรุณาคัดลอกให้ครบอย่างน้อย 6 ตัวอักษร'
    };
  }

  if (rapidKey && rapidHost && (game === 'rov' || game === 'pubg')) {
    try {
      const apiGame = game === 'rov' ? 'aov' : 'pubgm';
      const r = await fetchWithTimeout(`https://${rapidHost}/check`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-rapidapi-key': rapidKey,
          'x-rapidapi-host': rapidHost
        },
        body: JSON.stringify({ game: apiGame, player_id: playerId })
      }, 9000);
      if (r.ok) {
        const json = await r.json();
        const data = json && (json.data || json);
        if (data && data.valid === true && data.nickname) {
          return {
            ok: true,
            found: true,
            live: true,
            game,
            playerId,
            nickname: String(data.nickname),
            avatar: '',
            meta: data.region_code ? `โซน ${data.region_code}` : `${game.toUpperCase()} ID: ${playerId}`
          };
        }
        if (data && data.valid === false) {
          return {
            ok: true,
            found: false,
            live: true,
            game,
            error: `ไม่พบตัวละครสำหรับรหัส ${playerId}`
          };
        }
      }
    } catch (_) {}
  }

  return {
    ok: true,
    found: null,
    live: false,
    formatOk: true,
    game,
    playerId,
    message: `รูปแบบ${game === 'rov' ? ' Open ID' : ' UID'} ถูกต้อง กรุณากรอกชื่อตัวละครในเกมด้านล่างเพื่อให้แอดมินเช็กตรงก่อนเติม`
  };
}

async function sendOrderNotification(eventLabel, order) {
  const cfg = getNotifyConfig();
  const results = [];
  const slipFile = parseDataUriToFile(order.slipData, order.orderId);
  const textMsg = [
    `${eventLabel} (${order.orderId})`,
    `เกม: ${order.gameName}`,
    `แพ็กเกจ: ${order.pkgName} x${order.qty || 1} (${order.total}฿)`,
    `${order.idLabel || 'UID'}: ${order.playerId}`,
    `ชำระผ่าน: ${order.pmLabel || '-'}`,
    `เวลา: ${order.time || '-'}`
  ].join('\n');

  const embedObj = {
    title: `${order.gameName} — ${order.pkgName} x${order.qty || 1}`,
    color: 61695,
    fields: [
      { name: order.idLabel || 'UID', value: '`' + order.playerId + '`', inline: true },
      { name: 'ยอดเงิน', value: `${order.total}฿`, inline: true },
      { name: 'สถานะเว็บ', value: order.status || 'กำลังเติม', inline: true },
      { name: 'ช่องทางชำระ', value: order.pmLabel || '-', inline: true },
      { name: 'เวลาทำรายการ', value: order.time || '-', inline: true }
    ],
    footer: { text: `GOTKINGShop • ${order.time || ''}` }
  };

  if (slipFile) {
    embedObj.image = { url: `attachment://${slipFile.filename}` };
  }

  const embedPayload = {
    content: `${eventLabel} **${order.orderId}**\nส่งรูปหลักฐานการเติมในห้องนี้ (หรือ Reply ข้อความนี้) เพื่อเปลี่ยนสถานะเป็น **เติมสำเร็จ** อัตโนมัติ`,
    embeds: [embedObj]
  };

  if (cfg.discordBotToken && cfg.discordChannelId) {
    const msg = await sendDiscordBotMessage(cfg.discordChannelId, cfg.discordBotToken, embedPayload, slipFile);
    if (msg && msg.id) {
      order.discordMessageId = msg.id;
      results.push({ channel: 'Discord Bot', ok: true });
    } else {
      results.push({ channel: 'Discord Bot', ok: false });
    }
  } else if (cfg.discordWebhookUrl) {
    try {
      const sep = cfg.discordWebhookUrl.includes('?') ? '&' : '?';
      const reqInit = slipFile
        ? { method: 'POST', body: buildDiscordFormData(embedPayload, slipFile) }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(embedPayload)
          };
      const r = await fetch(`${cfg.discordWebhookUrl}${sep}wait=true`, reqInit);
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

// ==========================================
// Member Auth Helpers (Email/Password + Social Quick Connect)
// ==========================================
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function sanitizeUser(u) {
  if (!u) return null;
  return {
    userId: u.userId,
    name: u.name,
    email: u.email,
    provider: u.provider || 'สมัครสมาชิก',
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt || u.createdAt
  };
}

function formatThaiNow() {
  try {
    return new Date().toLocaleString('th-TH', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  } catch (_) {
    return new Date().toISOString();
  }
}

app.post('/api/auth/register', (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!name || !email || password.length < 4) {
    return res.status(400).json({ ok: false, error: 'กรุณากรอกชื่อ อีเมล และรหัสผ่านอย่างน้อย 4 ตัวอักษร' });
  }
  const users = readJson(USERS_FILE, []);
  if (users.find(u => u.email.toLowerCase() === email && u.provider === 'สมัครสมาชิก')) {
    return res.status(409).json({ ok: false, error: 'อีเมลนี้สมัครสมาชิกไว้แล้ว กรุณาเข้าสู่ระบบแทน' });
  }
  const now = formatThaiNow();
  const newUser = {
    userId: 'U-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
    name,
    email,
    provider: 'สมัครสมาชิก',
    passwordHash: hashPassword(password),
    createdAt: now,
    lastLoginAt: now
  };
  users.unshift(newUser);
  writeJson(USERS_FILE, users);
  res.status(201).json({ ok: true, user: sanitizeUser(newUser) });
});

app.post('/api/auth/login', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!email || !password) {
    return res.status(400).json({ ok: false, error: 'กรุณากรอกอีเมลและรหัสผ่านให้ครบ' });
  }
  const users = readJson(USERS_FILE, []);
  const user = users.find(u => u.email.toLowerCase() === email && u.provider === 'สมัครสมาชิก');
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ ok: false, error: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' });
  }
  user.lastLoginAt = formatThaiNow();
  writeJson(USERS_FILE, users);
  res.json({ ok: true, user: sanitizeUser(user) });
});


// --- Real LINE Login OAuth 2.1 ---
const LINE_LOGIN_STATES = new Map();

function getPublicBaseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return `${proto}://${host}`;
}

app.get('/api/auth/config', (req, res) => {
  res.json({
    lineOAuth: Boolean(process.env.LINE_LOGIN_CHANNEL_ID && process.env.LINE_LOGIN_CHANNEL_SECRET),
    facebookOAuth: Boolean(process.env.FACEBOOK_APP_ID && process.env.FACEBOOK_APP_SECRET),
    googleOAuth: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET)
  });
});

app.get('/api/auth/line/start', (req, res) => {
  const clientId = String(process.env.LINE_LOGIN_CHANNEL_ID || '').trim();
  const clientSecret = String(process.env.LINE_LOGIN_CHANNEL_SECRET || '').trim();
  if (!clientId || !clientSecret) {
    return res.redirect('/?auth_error=' + encodeURIComponent('ยังไม่ได้ตั้งค่า LINE_LOGIN_CHANNEL_ID / LINE_LOGIN_CHANNEL_SECRET บน Render'));
  }
  const stateToken = crypto.randomBytes(16).toString('hex');
  LINE_LOGIN_STATES.set(stateToken, Date.now());
  // Cleanup stale states > 15 min
  const nowMs = Date.now();
  for (const [k, v] of LINE_LOGIN_STATES.entries()) {
    if (nowMs - v > 15 * 60 * 1000) LINE_LOGIN_STATES.delete(k);
  }
  const redirectUri = `${getPublicBaseUrl(req)}/api/auth/line/callback`;
  const authUrl = `https://access.line.me/oauth2/v2.1/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(stateToken)}&scope=${encodeURIComponent('profile openid email')}`;
  res.redirect(authUrl);
});

app.get('/api/auth/line/callback', async (req, res) => {
  const code = String(req.query.code || '');
  const stateToken = String(req.query.state || '');
  const errParam = String(req.query.error_description || req.query.error || '');
  if (errParam) {
    return res.redirect('/?auth_error=' + encodeURIComponent('ยกเลิกหรือล็อกอิน LINE ไม่สำเร็จ: ' + errParam));
  }
  if (!code || !stateToken || !LINE_LOGIN_STATES.has(stateToken)) {
    return res.redirect('/?auth_error=' + encodeURIComponent('เซสชันการล็อกอิน LINE หมดอายุ กรุณากดลองใหม่อีกครั้ง'));
  }
  LINE_LOGIN_STATES.delete(stateToken);
  const clientId = String(process.env.LINE_LOGIN_CHANNEL_ID || '').trim();
  const clientSecret = String(process.env.LINE_LOGIN_CHANNEL_SECRET || '').trim();
  const redirectUri = `${getPublicBaseUrl(req)}/api/auth/line/callback`;
  try {
    const tokenResp = await fetch('https://api.line.me/oauth2/v2.1/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        client_secret: clientSecret
      })
    });
    const tokenData = await tokenResp.json().catch(() => ({}));
    if (!tokenResp.ok || !tokenData.access_token) {
      return res.redirect('/?auth_error=' + encodeURIComponent('แลก token จาก LINE ไม่สำเร็จ กรุณาตรวจสอบ Callback URL และ Channel Secret'));
    }
    const profResp = await fetch('https://api.line.me/v2/profile', {
      headers: { 'Authorization': `Bearer ${tokenData.access_token}` }
    });
    const prof = await profResp.json().catch(() => ({}));
    const lineUserId = String(prof.userId || '').trim();
    const displayName = String(prof.displayName || 'สมาชิก LINE').trim();
    const pictureUrl = String(prof.pictureUrl || '').trim();
    let emailFromIdToken = '';
    if (tokenData.id_token && typeof tokenData.id_token === 'string') {
      try {
        const parts = tokenData.id_token.split('.');
        if (parts.length === 3) {
          const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
          if (payload && payload.email) emailFromIdToken = String(payload.email).trim().toLowerCase();
        }
      } catch (_) {}
    }
    const contactId = emailFromIdToken || (lineUserId ? `line:${lineUserId}` : displayName);

    const users = readJson(USERS_FILE, []);
    const now = formatThaiNow();
    let user = users.find(u => u.provider === 'LINE' && ((lineUserId && u.lineUserId === lineUserId) || String(u.email).toLowerCase() === contactId.toLowerCase()));
    if (!user) {
      user = {
        userId: 'USR-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
        name: displayName,
        email: contactId,
        provider: 'LINE',
        lineUserId,
        avatarUrl: pictureUrl,
        createdAt: now,
        lastLoginAt: now
      };
      users.unshift(user);
    } else {
      user.name = displayName;
      user.lineUserId = lineUserId || user.lineUserId;
      user.avatarUrl = pictureUrl || user.avatarUrl;
      user.lastLoginAt = now;
    }
    writeJson(USERS_FILE, users);

    const safeUser = sanitizeUser(user);
    const encoded = Buffer.from(JSON.stringify(safeUser), 'utf8').toString('base64url');
    res.redirect(`/?line_auth=${encoded}`);
  } catch (err) {
    res.redirect('/?auth_error=' + encodeURIComponent('เชื่อมต่อ LINE ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง'));
  }
});


// --- Real Facebook Login OAuth 2.0 ---
const FB_LOGIN_STATES = new Map();

app.get('/api/auth/facebook/start', (req, res) => {
  const appId = String(process.env.FACEBOOK_APP_ID || '').trim();
  const appSecret = String(process.env.FACEBOOK_APP_SECRET || '').trim();
  if (!appId || !appSecret) {
    return res.redirect('/?auth_error=' + encodeURIComponent('ยังไม่ได้ตั้งค่า FACEBOOK_APP_ID / FACEBOOK_APP_SECRET บน Render'));
  }
  const stateToken = crypto.randomBytes(16).toString('hex');
  FB_LOGIN_STATES.set(stateToken, Date.now());
  const nowMs = Date.now();
  for (const [k, v] of FB_LOGIN_STATES.entries()) {
    if (nowMs - v > 15 * 60 * 1000) FB_LOGIN_STATES.delete(k);
  }
  const redirectUri = `${getPublicBaseUrl(req)}/api/auth/facebook/callback`;
  const authUrl = `https://www.facebook.com/v20.0/dialog/oauth?client_id=${encodeURIComponent(appId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(stateToken)}&scope=${encodeURIComponent('public_profile,email')}&response_type=code`;
  res.redirect(authUrl);
});

app.get('/api/auth/facebook/callback', async (req, res) => {
  const code = String(req.query.code || '');
  const stateToken = String(req.query.state || '');
  const errParam = String(req.query.error_description || req.query.error || '');
  if (errParam) {
    return res.redirect('/?auth_error=' + encodeURIComponent('ยกเลิกหรือล็อกอิน Facebook ไม่สำเร็จ: ' + errParam));
  }
  if (!code || !stateToken || !FB_LOGIN_STATES.has(stateToken)) {
    return res.redirect('/?auth_error=' + encodeURIComponent('เซสชันการล็อกอิน Facebook หมดอายุ กรุณากดลองใหม่อีกครั้ง'));
  }
  FB_LOGIN_STATES.delete(stateToken);
  const appId = String(process.env.FACEBOOK_APP_ID || '').trim();
  const appSecret = String(process.env.FACEBOOK_APP_SECRET || '').trim();
  const redirectUri = `${getPublicBaseUrl(req)}/api/auth/facebook/callback`;
  try {
    const tokenUrl = `https://graph.facebook.com/v20.0/oauth/access_token?client_id=${encodeURIComponent(appId)}&redirect_uri=${encodeURIComponent(redirectUri)}&client_secret=${encodeURIComponent(appSecret)}&code=${encodeURIComponent(code)}`;
    const tokenResp = await fetch(tokenUrl);
    const tokenData = await tokenResp.json().catch(() => ({}));
    if (!tokenResp.ok || !tokenData.access_token) {
      return res.redirect('/?auth_error=' + encodeURIComponent('แลก token จาก Facebook ไม่สำเร็จ กรุณาตรวจสอบ Redirect URI และ App Secret'));
    }
    const profUrl = `https://graph.facebook.com/me?fields=id,name,email,picture.type(large)&access_token=${encodeURIComponent(tokenData.access_token)}`;
    const profResp = await fetch(profUrl);
    const prof = await profResp.json().catch(() => ({}));
    const fbUserId = String(prof.id || '').trim();
    const displayName = String(prof.name || 'สมาชิก Facebook').trim();
    const email = prof.email ? String(prof.email).trim().toLowerCase() : (fbUserId ? `fb:${fbUserId}` : displayName);
    const pictureUrl = (prof.picture && prof.picture.data && prof.picture.data.url) ? String(prof.picture.data.url) : '';

    const users = readJson(USERS_FILE, []);
    const now = formatThaiNow();
    let user = users.find(u => u.provider === 'Facebook' && ((fbUserId && u.facebookUserId === fbUserId) || String(u.email).toLowerCase() === email.toLowerCase()));
    if (!user) {
      user = {
        userId: 'USR-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
        name: displayName,
        email,
        provider: 'Facebook',
        facebookUserId: fbUserId,
        avatarUrl: pictureUrl,
        createdAt: now,
        lastLoginAt: now
      };
      users.unshift(user);
    } else {
      user.name = displayName;
      user.facebookUserId = fbUserId || user.facebookUserId;
      user.avatarUrl = pictureUrl || user.avatarUrl;
      user.lastLoginAt = now;
    }
    writeJson(USERS_FILE, users);

    const safeUser = sanitizeUser(user);
    const encoded = Buffer.from(JSON.stringify(safeUser), 'utf8').toString('base64url');
    res.redirect(`/?social_auth=${encoded}`);
  } catch (err) {
    res.redirect('/?auth_error=' + encodeURIComponent('เชื่อมต่อ Facebook ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง'));
  }
});

// Simple built-in Privacy Policy page (useful for Meta/Facebook Live Mode & LINE)
app.get('/privacy', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>นโยบายความเป็นส่วนตัว - GOTKINGShop</title><style>body{font-family:system-ui,sans-serif;background:#070b18;color:#e2e8f0;max-width:680px;margin:0 auto;padding:24px;line-height:1.7}h1{color:#00f0ff}a{color:#38bdf8}</style></head><body><h1>นโยบายความเป็นส่วนตัว (Privacy Policy) — GOTKINGShop</h1><p>ร้าน GOTKINGShop จัดเก็บข้อมูลพื้นฐานของผู้ใช้งานจากการเข้าสู่ระบบ (ชื่อที่แสดง อีเมล/รหัสสมาชิกจากผู้ให้บริการ เช่น LINE หรือ Facebook) และประวัติการสั่งซื้อ เพื่อใช้ยืนยันตัวตน แสดงประวัติการเติมเกม และดูแลลูกค้าเท่านั้น</p><p>เราไม่มีการขายหรือเปิดเผยข้อมูลส่วนบุคคลให้บุคคลภายนอก หากต้องการขอลบข้อมูลบัญชีหรือสอบถามเพิ่มเติม กรุณาติดต่อ LINE OA: <strong>@436itbwd</strong></p><p><a href="/">← กลับหน้าหลัก GOTKINGShop</a></p></body></html>`);
});


// --- Real Google / Gmail OAuth 2.0 ---
const GOOGLE_LOGIN_STATES = new Map();

app.get('/api/auth/google/start', (req, res) => {
  const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) {
    return res.redirect('/?auth_error=' + encodeURIComponent('ยังไม่ได้ตั้งค่า GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET บน Render'));
  }
  const stateToken = crypto.randomBytes(16).toString('hex');
  GOOGLE_LOGIN_STATES.set(stateToken, Date.now());
  const nowMs = Date.now();
  for (const [k, v] of GOOGLE_LOGIN_STATES.entries()) {
    if (nowMs - v > 15 * 60 * 1000) GOOGLE_LOGIN_STATES.delete(k);
  }
  const redirectUri = `${getPublicBaseUrl(req)}/api/auth/google/callback`;
  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${encodeURIComponent('openid email profile')}&state=${encodeURIComponent(stateToken)}&prompt=select_account`;
  res.redirect(authUrl);
});

app.get('/api/auth/google/callback', async (req, res) => {
  const code = String(req.query.code || '');
  const stateToken = String(req.query.state || '');
  const errParam = String(req.query.error || '');
  if (errParam) {
    return res.redirect('/?auth_error=' + encodeURIComponent('ยกเลิกหรือล็อกอิน Google ไม่สำเร็จ: ' + errParam));
  }
  if (!code || !stateToken || !GOOGLE_LOGIN_STATES.has(stateToken)) {
    return res.redirect('/?auth_error=' + encodeURIComponent('เซสชันการล็อกอิน Google หมดอายุ กรุณากดลองใหม่อีกครั้ง'));
  }
  GOOGLE_LOGIN_STATES.delete(stateToken);
  const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
  const redirectUri = `${getPublicBaseUrl(req)}/api/auth/google/callback`;
  try {
    const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code'
      })
    });
    const tokenData = await tokenResp.json().catch(() => ({}));
    if (!tokenResp.ok || !tokenData.access_token) {
      return res.redirect('/?auth_error=' + encodeURIComponent('แลก token จาก Google ไม่สำเร็จ กรุณาตรวจสอบ Redirect URI และ Client Secret'));
    }
    const profResp = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { 'Authorization': `Bearer ${tokenData.access_token}` }
    });
    const prof = await profResp.json().catch(() => ({}));
    const googleSub = String(prof.sub || '').trim();
    const displayName = String(prof.name || prof.given_name || 'สมาชิก Gmail').trim();
    const email = String(prof.email || (googleSub ? `google:${googleSub}` : displayName)).trim().toLowerCase();
    const pictureUrl = String(prof.picture || '').trim();

    const users = readJson(USERS_FILE, []);
    const now = formatThaiNow();
    let user = users.find(u => u.provider === 'Gmail' && ((googleSub && u.googleSub === googleSub) || String(u.email).toLowerCase() === email));
    if (!user) {
      user = {
        userId: 'USR-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
        name: displayName,
        email,
        provider: 'Gmail',
        googleSub,
        avatarUrl: pictureUrl,
        createdAt: now,
        lastLoginAt: now
      };
      users.unshift(user);
    } else {
      user.name = displayName;
      user.googleSub = googleSub || user.googleSub;
      user.avatarUrl = pictureUrl || user.avatarUrl;
      user.lastLoginAt = now;
    }
    writeJson(USERS_FILE, users);

    const safeUser = sanitizeUser(user);
    const encoded = Buffer.from(JSON.stringify(safeUser), 'utf8').toString('base64url');
    res.redirect(`/?social_auth=${encoded}`);
  } catch (err) {
    res.redirect('/?auth_error=' + encodeURIComponent('เชื่อมต่อ Google ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง'));
  }
});

app.post('/api/auth/social', (req, res) => {
  const rawProv = String(req.body.provider || '').trim().toLowerCase();
  const provider =
    rawProv === 'gmail' || rawProv === 'google' ? 'Gmail' :
    rawProv === 'facebook' || rawProv === 'fb' ? 'Facebook' :
    rawProv === 'line' ? 'LINE' : '';
  if (!provider) {
    return res.status(400).json({ ok: false, error: 'ไม่รองรับช่องทางเข้าสู่ระบบนี้' });
  }
  const name = String(req.body.name || '').trim();
  const contact = String(req.body.contact || req.body.email || '').trim().toLowerCase();
  if (!name || !contact) {
    return res.status(400).json({ ok: false, error: `กรุณากรอกชื่อและ${provider === 'LINE' ? 'LINE ID / อีเมล' : provider === 'Facebook' ? 'อีเมล / ชื่อเฟส' : 'อีเมล Gmail'}` });
  }
  const users = readJson(USERS_FILE, []);
  let user = users.find(u => u.provider === provider && u.email.toLowerCase() === contact);
  const now = formatThaiNow();
  if (user) {
    user.name = name || user.name;
    user.lastLoginAt = now;
  } else {
    user = {
      userId: 'U-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
      name,
      email: contact,
      provider,
      createdAt: now,
      lastLoginAt: now
    };
    users.unshift(user);
  }
  writeJson(USERS_FILE, users);
  res.json({ ok: true, user: sanitizeUser(user) });
});

app.get('/api/orders/history', (req, res) => {
  const userId = String(req.query.userId || '').trim();
  const email = String(req.query.email || '').trim().toLowerCase();
  if (!userId && !email) return res.json([]);
  const orders = readJson(ORDERS_FILE, []);
  const mine = orders.filter(o =>
    (userId && o.userId && o.userId === userId) ||
    (email && o.customerEmail && String(o.customerEmail).toLowerCase() === email)
  );
  res.json(mine);
});

app.get('/api/admin/users', requireAdmin, (req, res) => {
  const users = readJson(USERS_FILE, []);
  const orders = readJson(ORDERS_FILE, []);
  const enriched = users.map(u => {
    const mine = orders.filter(o =>
      (o.userId && o.userId === u.userId) ||
      (o.customerEmail && String(o.customerEmail).toLowerCase() === String(u.email).toLowerCase())
    );
    const done = mine.filter(o => o.status === 'สำเร็จ');
    const totalSpent = done.reduce((acc, o) => acc + Number(o.total || 0), 0);
    return {
      ...sanitizeUser(u),
      orderCount: mine.length,
      doneCount: done.length,
      totalSpent
    };
  });
  res.json(enriched);
});

app.get('/api/check-player', async (req, res) => {
  const result = await lookupPlayerNickname(req.query.game, req.query.id);
  res.json(result);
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


// ─── Wholesale Supplier API Engine (เครื่อง API ร้านส่ง) ──────────────────────
const SUPPLIER_FILE = path.join(DATA_DIR, 'supplier_api.json');
const SUPPLIER_LOGS_FILE = path.join(DATA_DIR, 'supplier_logs.json');

function getSupplierConfig() {
  const saved = readJson(SUPPLIER_FILE, {});
  return {
    enabled: Boolean(saved.enabled ?? (process.env.SUPPLIER_API_ENABLED === 'true')),
    autoDispatch: Boolean(saved.autoDispatch ?? (process.env.SUPPLIER_AUTO_DISPATCH === 'true')),
    providerName: String(saved.providerName || process.env.SUPPLIER_PROVIDER_NAME || 'ร้านส่งหลัก (AIMUP / อื่นๆ)').trim(),
    baseUrl: String(saved.baseUrl || process.env.SUPPLIER_API_URL || '').trim().replace(/\/+$/, ''),
    orderPath: String(saved.orderPath || '/orders').trim(),
    balancePath: String(saved.balancePath || '/balance').trim(),
    authMode: String(saved.authMode || 'bearer').trim(), // bearer | x-api-key | header_key_secret | body
    apiKey: String(saved.apiKey || process.env.SUPPLIER_API_KEY || '').trim(),
    apiSecret: String(saved.apiSecret || process.env.SUPPLIER_API_SECRET || '').trim(),
    productMap: saved.productMap && typeof saved.productMap === 'object' ? saved.productMap : {}
  };
}

function appendSupplierLog(entry) {
  const logs = readJson(SUPPLIER_LOGS_FILE, []);
  logs.unshift({
    id: 'LOG-' + Date.now(),
    time: new Date().toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' }),
    ...entry
  });
  writeJson(SUPPLIER_LOGS_FILE, logs.slice(0, 30));
}

function buildSupplierHeaders(cfg) {
  const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
  if (cfg.authMode === 'bearer' && cfg.apiKey) {
    headers['Authorization'] = `Bearer ${cfg.apiKey}`;
  } else if (cfg.authMode === 'x-api-key' && cfg.apiKey) {
    headers['X-API-Key'] = cfg.apiKey;
  } else if (cfg.authMode === 'header_key_secret') {
    if (cfg.apiKey) headers['api-key'] = cfg.apiKey;
    if (cfg.apiSecret) headers['api-secret'] = cfg.apiSecret;
  }
  return headers;
}

async function callSupplierApi(cfg, method, endpointPath, bodyObj = null) {
  if (!cfg.baseUrl) {
    return { ok: false, status: 0, error: 'ยังไม่ได้ตั้งค่า API Base URL ของร้านส่ง' };
  }
  const cleanPath = endpointPath.startsWith('/') ? endpointPath : '/' + endpointPath;
  const url = endpointPath.startsWith('http') ? endpointPath : (cfg.baseUrl + cleanPath);
  const headers = buildSupplierHeaders(cfg);
  const opts = { method, headers };
  if (method !== 'GET' && method !== 'HEAD') {
    const payload = { ...(bodyObj || {}) };
    if (cfg.authMode === 'body') {
      if (cfg.apiKey) payload.api_key = cfg.apiKey;
      if (cfg.apiSecret) payload.api_secret = cfg.apiSecret;
    }
    opts.body = JSON.stringify(payload);
  }
  try {
    const resp = await fetch(url, opts);
    const text = await resp.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return {
      ok: resp.ok,
      status: resp.status,
      url,
      data: json,
      raw: text.slice(0, 1200)
    };
  } catch (err) {
    return { ok: false, status: 0, url, error: err.message || 'Network error' };
  }
}

async function dispatchOrderToSupplier(order) {
  const cfg = getSupplierConfig();
  if (!cfg.enabled) {
    return { ok: false, skipped: true, error: 'ปิดใช้งานเครื่อง API ร้านส่งอยู่' };
  }
  if (!cfg.baseUrl || !cfg.apiKey) {
    return { ok: false, error: 'ยังไม่ได้กรอก API Base URL หรือ API Key ของร้านส่ง' };
  }
  const mapKey = `${order.gameId || order.gameName || ''}::${order.pkgId || order.pkgName || ''}`;
  const productCode = cfg.productMap[mapKey] || order.supplierCode || order.pkgId || order.pkgName || '';
  const payload = {
    ref_id: order.orderId,
    product_code: productCode,
    game: order.gameName || '',
    package: order.pkgName || '',
    player_id: order.playerId || '',
    quantity: Number(order.qty || 1),
    amount: Number(order.total || 0)
  };
  const result = await callSupplierApi(cfg, 'POST', cfg.orderPath || '/orders', payload);
  appendSupplierLog({
    action: 'ORDER',
    orderId: order.orderId,
    endpoint: cfg.orderPath || '/orders',
    status: result.status,
    ok: result.ok,
    message: result.ok
      ? (result.data?.message || result.data?.status || 'ส่งคำสั่งซื้อสำเร็จ')
      : (result.error || result.data?.message || result.raw || 'ส่งไม่สำเร็จ')
  });
  return result;
}

app.get('/api/admin/supplier', requireAdmin, (req, res) => {
  const cfg = getSupplierConfig();
  res.json({
    ...cfg,
    apiKeyMasked: cfg.apiKey ? (cfg.apiKey.slice(0, 4) + '••••' + cfg.apiKey.slice(-4)) : '',
    hasApiKey: Boolean(cfg.apiKey),
    hasApiSecret: Boolean(cfg.apiSecret),
    logs: readJson(SUPPLIER_LOGS_FILE, []).slice(0, 15)
  });
});

app.put('/api/admin/supplier', requireAdmin, (req, res) => {
  const current = getSupplierConfig();
  const nextKey = String(req.body.apiKey ?? '').trim();
  const nextSecret = String(req.body.apiSecret ?? '').trim();
  const next = {
    enabled: Boolean(req.body.enabled),
    autoDispatch: Boolean(req.body.autoDispatch),
    providerName: String(req.body.providerName || 'ร้านส่งหลัก').trim(),
    baseUrl: String(req.body.baseUrl || '').trim().replace(/\/+$/, ''),
    orderPath: String(req.body.orderPath || '/orders').trim(),
    balancePath: String(req.body.balancePath || '/balance').trim(),
    authMode: String(req.body.authMode || 'bearer').trim(),
    apiKey: nextKey === '__KEEP__' ? current.apiKey : nextKey,
    apiSecret: nextSecret === '__KEEP__' ? current.apiSecret : nextSecret,
    productMap: req.body.productMap && typeof req.body.productMap === 'object' ? req.body.productMap : current.productMap
  };
  writeJson(SUPPLIER_FILE, next);
  res.json({
    ok: true,
    config: {
      ...next,
      hasApiKey: Boolean(next.apiKey),
      hasApiSecret: Boolean(next.apiSecret)
    }
  });
});

app.post('/api/admin/supplier/test', requireAdmin, async (req, res) => {
  const cfg = getSupplierConfig();
  const targetPath = cfg.balancePath || '/';
  const result = await callSupplierApi(cfg, 'GET', targetPath);
  appendSupplierLog({
    action: 'TEST',
    orderId: '-',
    endpoint: targetPath,
    status: result.status,
    ok: result.ok,
    message: result.ok ? 'เชื่อมต่อ API ร้านส่งสำเร็จ' : (result.error || result.data?.message || result.raw || 'เชื่อมต่อไม่สำเร็จ')
  });
  res.json(result);
});

app.get('/api/admin/supplier/balance', requireAdmin, async (req, res) => {
  const cfg = getSupplierConfig();
  const result = await callSupplierApi(cfg, 'GET', cfg.balancePath || '/balance');
  const balance = result.data?.balance ?? result.data?.credit ?? result.data?.data?.balance ?? null;
  res.json({ ...result, balance });
});

app.post('/api/admin/supplier/dispatch/:orderId', requireAdmin, async (req, res) => {
  const orders = readJson(ORDERS_FILE, []);
  const target = orders.find(o => o.orderId === req.params.orderId);
  if (!target) return res.status(404).json({ ok: false, error: 'ไม่พบออเดอร์นี้' });
  const result = await dispatchOrderToSupplier(target);
  if (result.ok) {
    target.supplierRef = result.data?.order_id || result.data?.ref_id || result.data?.id || 'SENT';
    target.supplierStatus = 'ส่งแล้ว';
    writeJson(ORDERS_FILE, orders);
  }
  res.json(result);
});
// ─── End Wholesale Supplier API Engine ────────────────────────────────────────


// ─── Real Store Stats & Reviews (ยอดเติมจริง & รีวิวจริงตามระบบ) ──────────────
const REVIEWS_FILE = path.join(DATA_DIR, 'reviews.json');

app.get('/api/stats', (req, res) => {
  const orders = readJson(ORDERS_FILE, []);
  const completedOrders = orders.filter(o => o.status === 'สำเร็จ' || o.status === 'เติมสำเร็จ').length;
  const reviews = readJson(REVIEWS_FILE, []);
  const reviewCount = reviews.length;
  const avgRating = reviewCount > 0
    ? Number((reviews.reduce((sum, r) => sum + Number(r.rating || 0), 0) / reviewCount).toFixed(1))
    : null;
  const maskUid = (val) => {
    const str = String(val || '').trim();
    if (!str) return '***';
    return str.slice(0, 3) + '***';
  };
  const recentFeed = orders
    .filter(o => o.status === 'สำเร็จ' || o.status === 'เติมสำเร็จ')
    .slice(0, 10)
    .map(o => ({
      gameName: o.gameName || '',
      pkgName: o.pkgName || '',
      maskedUid: maskUid(o.playerId),
      time: o.time || ''
    }));
  res.json({
    completedOrders,
    totalOrders: orders.length,
    reviewCount,
    avgRating,
    recentFeed
  });
});

app.post('/api/reviews', (req, res) => {
  const rating = Math.max(1, Math.min(5, Math.round(Number(req.body.rating || 0))));
  if (!rating) return res.status(400).json({ error: 'กรุณาให้คะแนน 1-5 ดาว' });
  const orderId = String(req.body.orderId || '').trim();
  const comment = String(req.body.comment || '').trim().slice(0, 300);
  const reviews = readJson(REVIEWS_FILE, []);
  if (orderId && reviews.some(r => r.orderId === orderId)) {
    return res.status(409).json({ error: 'ออเดอร์นี้รีวิวไปแล้วครับ' });
  }
  const entry = {
    id: 'REV-' + Date.now(),
    orderId,
    rating,
    comment,
    createdAt: new Date().toISOString()
  };
  reviews.unshift(entry);
  writeJson(REVIEWS_FILE, reviews);
  res.json({ ok: true, review: entry });
});
// ─── End Real Store Stats & Reviews ───────────────────────────────────────────


// ─── Roblox Real Display Name & Avatar Lookup ────────────────────────────────
app.get('/api/roblox-profile', async (req, res) => {
  const username = String(req.query.username || '').trim();
  if (!username) return res.status(400).json({ ok: false, error: 'กรุณากรอก Username Roblox' });
  try {
    const uRes = await fetch('https://users.roblox.com/v1/usernames/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usernames: [username], excludeBannedUsers: false })
    });
    const uJson = await uRes.json();
    const user = uJson && Array.isArray(uJson.data) ? uJson.data[0] : null;
    if (!user || !user.id) {
      return res.status(404).json({ ok: false, error: 'ไม่พบผู้เล่น Roblox นี้' });
    }
    let avatarUrl = '';
    try {
      const tRes = await fetch(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${user.id}&size=150x150&format=Png&isCircular=false`);
      const tJson = await tRes.json();
      avatarUrl = tJson?.data?.[0]?.imageUrl || '';
    } catch (_) {}
    res.json({
      ok: true,
      id: user.id,
      username: user.name,
      displayName: user.displayName || user.name,
      avatarUrl
    });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message || 'ไม่สามารถเชื่อมต่อ Roblox API ได้' });
  }
});
// ─── End Roblox Lookup ───────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`GOTKINGShop server running at http://localhost:${PORT}`);
  startDiscordBot();
});
