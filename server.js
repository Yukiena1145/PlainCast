'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const { startStun } = require('./lib/stun');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const CERT_DIR = path.join(ROOT, 'cert');

function numEnv(name, def) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : def;
}

const HTTP_PORT = numEnv('SH_HTTP_PORT', 8444);
const HTTPS_PORT = numEnv('SH_HTTPS_PORT', 8443);
const COMPAT_PORT = numEnv('SH_COMPAT_PORT', 8445);
const PUBLIC_PORT = numEnv('SH_PUBLIC_PORT', COMPAT_PORT);
const STUN_PORT = numEnv('SH_STUN_PORT', 3478);
const MAX_VIEWERS = numEnv('SH_MAX_VIEWERS', 6);
const viewers = { max: MAX_VIEWERS };
const STUN = (process.env.SH_STUN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

/** 浏览器要用的 ICE 服务器列表。默认用本机自带的 STUN，避开 mDNS。 */
let ICE_SERVERS = [];

const TURN_FILE = path.join(__dirname, 'data', 'turn.json');

function loadTurn() {
  try {
    const j = JSON.parse(fs.readFileSync(TURN_FILE, 'utf8'));
    if (!j || !j.urls) return null;
    return { urls: j.urls, username: j.username || '', credential: j.credential || '' };
  } catch (_) {
    return null;
  }
}

function mergedIceServers() {
  const list = ICE_SERVERS.slice();
  const t = loadTurn();
  if (t) list.push(t);
  return list;
}

const TOKEN_FILE = path.join(ROOT, 'data', 'token.txt');
let TOKEN = '';
try {
  if (fs.existsSync(TOKEN_FILE)) TOKEN = String(fs.readFileSync(TOKEN_FILE, 'utf8')).trim();
} catch (_) {}
if (!/^[0-9a-f]{8,32}$/.test(TOKEN)) {
  TOKEN = crypto.randomBytes(8).toString('hex');
  try {
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
    fs.writeFileSync(TOKEN_FILE, TOKEN);
  } catch (_) {}
}
const CONN = { tcp8443: 0, tcp8445: 0, http: 0, lastIp: '' };
let QR_DATA = '';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

/* ---------------------------------------------------------------- cert */

async function ensureCert() {
  const crt = path.join(CERT_DIR, 'dev.crt');
  const key = path.join(CERT_DIR, 'dev.key');
  const meta = path.join(CERT_DIR, 'dev.json');

  // 证书必须把当前局域网 IP 写进 SAN，否则手机浏览器会报"名称不匹配"并直接拒绝
  const ips = lanIps().filter((ip) => !ip.startsWith('169.254.'));
  const want = ['127.0.0.1', ...ips].sort().join(',');

  if (fs.existsSync(crt) && fs.existsSync(key) && fs.existsSync(meta)) {
    try {
      const same = JSON.parse(fs.readFileSync(meta, 'utf8')).ips === want;
      const x = new crypto.X509Certificate(fs.readFileSync(crt));
      const daysLeft = (new Date(x.validTo).getTime() - Date.now()) / 86400000;
      if (same && daysLeft > 30) {
        return { cert: fs.readFileSync(crt), key: fs.readFileSync(key) };
      }
    } catch (_) { /* 读不出来就重签 */ }
  }

  fs.mkdirSync(CERT_DIR, { recursive: true });
  const selfsigned = require('selfsigned');
  const altNames = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
    { type: 7, ip: '::1' },
    ...ips.map((ip) => ({ type: 7, ip })),
  ];
  const p = await selfsigned.generate([{ name: 'commonName', value: ips[0] || 'localhost' }], {
    days: 3650,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [{ name: 'subjectAltName', altNames }],
  });
  fs.writeFileSync(crt, p.cert);
  fs.writeFileSync(key, p.private);
  fs.writeFileSync(meta, JSON.stringify({ ips: want }));
  return { cert: Buffer.from(p.cert), key: Buffer.from(p.private) };
}

/* ---------------------------------------------------------------- net */

let PUBLIC_IP = '';
const PUBLIC_URL = process.env.SH_PUBLIC_URL || '';
let PUBLIC_V6 = '';

function detectPublicIp() {
  return new Promise((resolve) => {
    const req = require('http').get('http://ip.3322.net', { timeout: 4000 }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        const m = String(b).match(/(\d{1,3}\.){3}\d{1,3}/);
        if (m) PUBLIC_IP = m[0];
        resolve(PUBLIC_IP);
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(''); });
    req.on('error', () => resolve(''));
  });
}

function isLoop(ip) {
  return !ip || ip === '::1' || ip.startsWith('127.') || ip.startsWith('::ffff:127.');
}

function lanV6() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const a of ifaces[name] || []) {
      if (a.family !== 'IPv6' || a.internal) continue;
      if (/^fe80:/i.test(a.address)) continue;
      if (/^fd7a:115c:a1e0:/i.test(a.address)) continue;   // Tailscale 内网地址，不可公网访问
      out.push(a.address);
    }
  }
  return out;
}

function lanIps() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const a of ifaces[name] || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/^169\.254\./.test(a.address)) continue;
      if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address)) continue; // CGNAT / Tailscale
      out.push(a.address);
    }
  }
  const score = (ip) =>
    /^192\.168\./.test(ip) ? 0
      : /^10\./.test(ip) ? 1
        : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2
          : 3;
  return out.sort((a, b) => score(a) - score(b));
}

/* ---------------------------------------------------------------- http */

function sendFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('404');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(buf);
  });
}

function resolvePublic(urlPath) {
  const rel = decodeURIComponent(urlPath).replace(/^\/+/, '');
  const full = path.resolve(PUBLIC_DIR, rel);
  if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + path.sep)) return null;
  return full;
}

function infoPayload() {
  const ips = lanIps();
  const host = ips[0] || 'localhost';
  return {
    token: TOKEN,
    qr: QR_DATA,
    maxViewers: viewers.max,
    iceServers: mergedIceServers(),
    turn: !!loadTurn(),
    conn: { ...CONN },
    lanIps: ips,
    viewerUrl: `https://${host}:${HTTPS_PORT}/#t=${TOKEN}`,
    compatUrl: `http://${host}:${COMPAT_PORT}/#t=${TOKEN}`,
    allUrls: ips.map((ip) => `http://${ip}:${COMPAT_PORT}/#t=${TOKEN}`),
    compatUrl6: lanV6()[0] ? `http://[${lanV6()[0]}]:${COMPAT_PORT}/#t=${TOKEN}` : '',
    publicIp: PUBLIC_IP,
    publicUrl: PUBLIC_URL ? PUBLIC_URL.replace(/\/+$/, '') + '/#t=' + TOKEN
      : (lanV6()[0] ? `http://[${lanV6()[0]}]:${COMPAT_PORT}/#t=${TOKEN}` : ''),
    pingUrl: `http://${host}:${COMPAT_PORT}/ping`,
    localViewerUrl: `https://localhost:${HTTPS_PORT}/#t=${TOKEN}`,
    httpPort: HTTP_PORT,
    httpsPort: HTTPS_PORT,
    compatPort: COMPAT_PORT,
  };
}

function makeConsoleHandler() {
  return (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname === '/api/config' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 4096) req.destroy(); });
      req.on('end', () => {
        try {
          const cfg = JSON.parse(body || '{}');
          const n = Number(cfg.maxViewers);
          if (Number.isFinite(n)) {
            viewers.max = Math.min(50, Math.max(1, Math.round(n)));
            console.log('[config] 最多观众改为 ' + viewers.max);
          }
        } catch (_) {}
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, maxViewers: viewers.max }));
      });
      return;
    }
    if (u.pathname === '/api/turn') {
      if (req.method !== 'POST') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ turn: loadTurn() }));
        return;
      }
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 4096) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(body || '{}');
          const urls = String(j.urls || '').trim();
          if (!urls) {
            try { fs.unlinkSync(TURN_FILE); } catch (_) {}
            console.log('[turn] 已清除');
          } else {
            fs.mkdirSync(path.dirname(TURN_FILE), { recursive: true });
            fs.writeFileSync(TURN_FILE, JSON.stringify({
              urls,
              username: String(j.username || ''),
              credential: String(j.credential || ''),
            }, null, 2));
            console.log('[turn] 已保存');
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: true, turn: loadTurn() }));
        } catch (e) {
          res.writeHead(400);
          res.end('bad json');
        }
      });
      return;
    }
    if (u.pathname === '/api/info') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(infoPayload()));
      return;
    }
    if (u.pathname === '/' || u.pathname === '/index.html') {
      sendFile(res, path.join(PUBLIC_DIR, 'sender.html'));
      return;
    }
    const file = resolvePublic(u.pathname);
    if (!file) {
      res.writeHead(403);
      res.end('403');
      return;
    }
    sendFile(res, file);
  };
}

function makeViewerHandler() {
  return (req, res) => {
    const rip = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
    if (!isLoop(rip)) {
      CONN.http++;
      CONN.lastIp = rip;
      console.log('[http] ' + req.method + ' ' + String(req.url).split('?')[0] + ' ← ' + rip);
    }
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname === '/ping') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end('ok');
      return;
    }
    if (u.pathname === '/' || u.pathname === '/index.html') {
      sendFile(res, path.join(PUBLIC_DIR, 'viewer.html'));
      return;
    }
    const file = resolvePublic(u.pathname);
    if (!file) {
      res.writeHead(403);
      res.end('403');
      return;
    }
    sendFile(res, file);
  };
}

/* ---------------------------------------------------------------- signal */

const state = {
    grace: new Map(),
  sender: null,
  viewers: new Map(),
  seq: 0,
};

function send(ws, obj) {
  if (ws && ws.readyState === 1) {
    try {
      ws.send(JSON.stringify(obj));
    } catch (_) { /* ignore */ }
  }
}

function viewerList() {
  return Array.from(state.viewers.values()).map((ws) => ({
    id: ws.viewerId,
    mobile: !!ws.viewerMobile,
    ip: ws.viewerIp || '',
    relay: !!ws.viewerRelay,
  }));
}

function isMobileUa(ua) {
  return /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|MiuiBrowser/i.test(ua || '');
}

function attachSignal(wss) {
  wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => {});
    const u = new URL(req.url, 'http://x');
    const role = u.searchParams.get('role');
    const token = u.searchParams.get('token');
    const remote = req.socket.remoteAddress || '';
    const isLocal = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';

    if (token !== TOKEN) {
      ws.close(4001, 'bad token');
      return;
    }

    if (role === 'sender') {
      if (!isLocal) {
        ws.close(4004, 'sender must be local');
        return;
      }
      if (state.sender && state.sender !== ws) {
        try { state.sender.close(4002, 'replaced'); } catch (_) {}
      }
      state.sender = ws;
      send(ws, { type: 'ready', viewers: viewerList(), maxViewers: MAX_VIEWERS });
      console.log(`[signal] 操作台已连接（当前观众 ${state.viewers.size}）`);
      ws.on('close', () => {
        if (state.sender === ws) {
          state.sender = null;
          for (const v of state.viewers.values()) send(v, { type: 'sender-gone' });
          console.log('[signal] 操作台已断开');
        }
      });
    } else if (role === 'viewer') {
      // 先清掉已经关闭的残留连接，避免幽灵占位
      for (const [k, w] of state.viewers) {
        if (!w || w.readyState === 2 || w.readyState === 3) state.viewers.delete(k);
      }
      if (state.viewers.size >= viewers.max) {
        console.log('[signal] 拒绝新观众：已满（' + state.viewers.size + '/' + viewers.max + '）');
        ws.close(4003, 'full');
        return;
      }
      let id = 'v' + ++state.seq;
      const dev = String(u.searchParams.get('dev') || '').slice(0, 40);
      let resumed = false;
      if (dev && state.grace.has(dev)) {
        const g = state.grace.get(dev);
        clearTimeout(g.timer);
        state.grace.delete(dev);
        id = g.id;
        resumed = true;
      }
      ws.viewerId = id;
      ws.viewerMobile = isMobileUa(req.headers['user-agent']);
      // 这是观看端在这台电脑眼里看到的真实地址，用来替掉 .local 名字
      ws.viewerIp = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
      ws.viewerRelay = u.searchParams.get('relay') === '1';
      ws.viewerDev = dev;
      state.viewers.set(id, ws);
      send(ws, {
        type: 'welcome',
        id,
        senderOnline: !!state.sender,
        iceServers: mergedIceServers(),
      });
      if (resumed) {
        const old = state.viewers.get(id);
        if (old && old !== ws) { try { old.close(4007, 'superseded'); } catch (_) {} }
        // 告诉发送端：这台设备回来了。发送端会检查自己那条 PC 是否还活着，
        // 活着就什么都不做，死了就重发 offer。
        send(state.sender, { type: 'viewer-resumed', id });
      } else {
        send(state.sender, { type: 'viewer-joined', id, mobile: !!ws.viewerMobile, ip: ws.viewerIp, relay: !!ws.viewerRelay });
      }
      console.log(`[signal] 观众 ${id} 加入（共 ${state.viewers.size}）`);
      ws.on('close', () => {
        // 如果这个 id 已经被新连接接管，直接退出，不要误删
        if (state.viewers.get(id) !== ws) {
          console.log(`[signal] 观众 ${id} 旧连接关闭（已被新连接接管，忽略）`);
          return;
        }
        state.viewers.delete(id);
        const finish = () => {
          const g = state.grace.get(dev);
          if (g && g.id === id) state.grace.delete(dev);
          send(state.sender, { type: 'viewer-left', id });
          console.log(`[signal] 观众 ${id} 离开（剩 ${state.viewers.size}）`);
        };
        if (dev) {
          console.log(`[signal] 观众 ${id} 信令断开，保留 30 秒等待重连`);
          const timer = setTimeout(finish, 30000);
          state.grace.set(dev, { id, timer });
        } else {
          finish();
        }
      });
    } else {
      ws.close(4005, 'bad role');
      return;
    }

    ws.on('message', (raw, isBinary) => {
      // 二进制帧 = 中继模式下发送端推来的画面，直接转给所有观众
      if (isBinary) {
        if (ws.viewerId) return; // 只接受发送端发来的
        for (const v of state.viewers.values()) {
          if (v.readyState === 1) {
            try { v.send(raw, { binary: true }); } catch (_) {}
          }
        }
        return;
      }

      let m;
      try {
        m = JSON.parse(String(raw));
      } catch (_) {
        return;
      }
      if (!m || typeof m.type !== 'string') return;

      if (m.type === 'kick') {
        const target = state.viewers.get(m.to);
        if (target) {
          try { target.close(4006, 'kicked'); } catch (_) {}
        }
        return;
      }

      const types = ['offer', 'answer', 'ice', 'quality', 'bye', 'mode', 'want-relay', 'nack', 'keyframe', 'relay-idle'];
      if (!types.includes(m.type)) return;

      const target = m.to === 'sender' ? state.sender : state.viewers.get(m.to);
      if (!target) return;
      send(target, { ...m, from: ws.viewerId || 'sender' });
    });
  });
}


/* ---------------------------------------------------------------- 启动横幅 */

function printBanner(info, lanIp) {
  const line = '═'.repeat(64);
  const dash = '─'.repeat(64);
  const ts = tailscaleInfo();

  const fixedUrl = PUBLIC_URL
    ? PUBLIC_URL.replace(/\/+$/, '')
    : (ts.installed && ts.name && ts.funnel ? 'https://' + ts.name : '');
  const pub = fixedUrl || (info.publicUrl ? info.publicUrl.split('#')[0].replace(/\/+$/, '') : '');
  const token = TOKEN;

  console.log('');
  console.log(line);
  console.log('  PlainCast 已启动');
  console.log(line);

  // ---------- 用起来 ----------
  console.log('');
  console.log('【怎么用：三步】');
  console.log('');
  console.log('  第 1 步  在这台电脑上打开操作台（复制到浏览器）：');
  console.log('           http://127.0.0.1:' + HTTP_PORT);
  console.log('');
  console.log('  第 2 步  点「开始共享」，选「整个屏幕」，然后点「共享」');
  console.log('');
  if (process.env.SH_TS_PENDING === '1') {
    console.log('  第 3 步  还不能发给对方 —— 公网发布还没配好。');
    console.log('           照上面开头的提示，在网页上打开两个开关，');
    console.log('           然后重启本程序，这里就会出现对外链接。');
  } else if (pub) {
    console.log('  第 3 步  把下面这个链接发给对方（微信、QQ 都行）：');
    console.log('           ' + pub + '/#t=' + token);
  } else {
    console.log('  第 3 步  把操作台上显示的链接或二维码发给对方');
  }
  console.log('');

  // ---------- 注意事项 ----------
  console.log(dash);
  console.log('【注意事项】');
  console.log('  · 这个黑窗口不要关，关了共享就停');
  console.log('  · 共享时别把操作台标签页最小化，否则会掉帧');
  console.log('  · 最多 ' + viewers.max + ' 人同时看，人多了自动降清晰度');
  console.log('  · 访问码：' + token + '（每次启动都会变）');
  console.log(dash);

  // ---------- 固定地址状态 ----------
  console.log('');
  if (fixedUrl) {
    console.log('【固定地址已生效】' + fixedUrl);
    console.log('  这个链接永久不变，重启电脑、换网络都能用，对方也随时能打开。');
    console.log('');
    console.log('  想换地址：  setx SH_PUBLIC_URL "https://新地址"   然后重启本程序');
    console.log('  想取消固定：setx SH_PUBLIC_URL ""                 重启后回到自动隧道');
  } else {
    // ---------- 引导配置 ----------
    console.log(line);
    console.log('  想要一个永久不变的链接？按下面做一次就行');
    console.log('  （不做也能用，但每次重启链接会变，之前发出去的会失效）');
    console.log(line);
    console.log('');

    if (!ts.installed) {
      console.log('  第 1 步  下载并安装 Tailscale（免费，不用银行卡、不用域名）');
      console.log('           网址：https://tailscale.com/download/windows');
      console.log('           下载后双击，一路点下一步就行。');
      console.log('');
      console.log('  第 2 步  打开装好的 Tailscale，点「Log in」');
      console.log('           浏览器会跳到一个全英文的登录页，不用怕，看这里：');
      console.log('           · 页面上有 "Sign in with GitHub" 和 "Sign in with Google"');
      console.log('           · 点任意一个，用你已有的账号登录（没有就现注册一个，免费）');
      console.log('           · 登录完看到 "Success" 或直接关掉网页就行');
      console.log('');
      console.log('  第 3 步  关掉本窗口，重新双击启动 PlainCast');
      console.log('           程序会自动检测，然后告诉你下一步。');
    } else if (!ts.name) {
      console.log('  Tailscale 已经装好了，但还没登录。');
      console.log('');
      console.log('  第 1 步  打开开始菜单，找到 Tailscale，点开它');
      console.log('  第 2 步  点「Log in」');
      console.log('           浏览器会跳到一个全英文页面，不用怕：');
      console.log('           点 "Sign in with GitHub" 或 "Sign in with Google"，');
      console.log('           用已有账号登录即可（免费，不用填银行卡）。');
      console.log('  第 3 步  关掉本窗口，重新双击启动 PlainCast');
    } else {
      console.log('  Tailscale 已登录，你的专属域名：' + ts.name);
      console.log('');
      if (!ts.funnel) {
        console.log('  第 1 步  开启对外发布（复制下面整行，粘到 PowerShell 回车）：');
        console.log('           & "C:\\Program Files\\Tailscale\\tailscale.exe" funnel --bg 8445');
        console.log('');
        console.log('           如果提示 Funnel is not enabled，会给你一个网址，');
        console.log('           形如 https://login.tailscale.com/f/funnel?node=xxxx');
        console.log('           打开它，页面全英文，点绿色的确认按钮即可，然后重新执行上面那行。');
      } else {
        console.log('  第 1 步  Funnel 已开启 ✓');
        console.log('');
        console.log('  都配置好了。关掉本窗口，重新双击启动 PlainCast，');
        console.log('  程序会自动使用这个固定地址，不需要任何手动设置。');
      }
    }
    console.log('');
    console.log(line);
  }

  // ---------- 备选方式 ----------
  console.log('');
  console.log('【其他链接】（上面那个打不开时再试）');
  console.log('  局域网    ' + info.compatUrl);
  if (info.compatUrl6) console.log('  IPv6      ' + info.compatUrl6);
  console.log('  直连      ' + info.viewerUrl + '   （浏览器会提示证书，点「继续访问」）');
  console.log('  本机自测  ' + info.localViewerUrl);
  console.log('');
  console.log('  本机地址  ' + (info.lanIps.join(', ') || '（无）'));
  console.log('  本机 STUN ' + (lanIp ? 'stun:' + lanIp + ':' + STUN_PORT : '未启用'));
  console.log('');
}

/* ---------------------------------------------------------------- tailscale */

function tailscaleInfo() {
  const ts = 'C:\\Program Files\\Tailscale\\tailscale.exe';
  if (!fs.existsSync(ts)) return { installed: false };
  const out = { installed: true, ts, name: '', funnel: false };
  try {
    const raw = require('child_process').execFileSync(ts, ['status', '--json'], {
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const j = JSON.parse(String(raw));
    const dns = j.Self && j.Self.DNSName ? String(j.Self.DNSName) : '';
    out.name = dns.replace(/\.$/, '');
  } catch (_) {}
  try {
    const f = require('child_process').execFileSync(ts, ['funnel', 'status'], {
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    out.funnel = /Funnel on/i.test(String(f));
  } catch (_) {}
  return out;
}

/* ---------------------------------------------------------------- 保活 */
// 空闲的 WebSocket 会被隧道/运营商 NAT 静默回收，导致观众每隔几秒就断一次。
// 每 10 秒 ping 一次，浏览器自动回 pong，顺带把 NAT 映射焐热。
setInterval(() => {
  const all = [];
  if (state.sender) all.push(state.sender);
  for (const v of state.viewers.values()) all.push(v);
  for (const ws of all) {
    if (!ws || ws.readyState !== 1) continue;
    if (ws.isAlive === false) {
      try { ws.terminate(); } catch (_) {}
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch (_) {}
  }
}, 10000).unref();

/* ---------------------------------------------------------------- main */

async function main() {
  const creds = await ensureCert();

  const ips = lanIps();
  const lanIp = ips[0];

  // 本机 STUN：让浏览器拿到真实的局域网地址，而不是 .local 名字
  const stunUrls = [];
  if (lanIp) stunUrls.push(`stun:${lanIp}:${STUN_PORT}`);
  // 公网 STUN：让异地两端能互相打洞，媒体不走隧道
  stunUrls.push('stun:stun.miwifi.com:3478');
  stunUrls.push('stun:stun.l.google.com:19302');
  stunUrls.push('stun:stun1.l.google.com:19302');
  stunUrls.push('stun:stun.qq.com:3478');
  stunUrls.push('stun:stun.chat.bilibili.com:3478');
  for (const s of STUN) stunUrls.push(s);
  ICE_SERVERS = stunUrls.map((urls) => ({ urls }));
  if (lanIp) {
    startStun(STUN_PORT, (e) => console.log(`[stun] ${e.message}（不影响其它候选）`));
  }

  await detectPublicIp();
  PUBLIC_V6 = lanV6()[0] || '';
  const info = infoPayload();
  // 二维码指向 HTTP 入口：没有证书警告，握手也少几个往返，弱 Wi-Fi 下最容易打开
  QR_DATA = await QRCode.toDataURL(info.publicUrl || info.compatUrl, { margin: 1, width: 420, errorCorrectionLevel: 'M' });
  try {
    const bare = QR_DATA.replace(/^data:image\/png;base64,/, '');
    fs.writeFileSync(path.join(ROOT, 'qr.png'), Buffer.from(bare, 'base64'));
  } catch (_) { /* 写不出二维码文件不影响运行 */ }

  const consoleServer = http.createServer(makeConsoleHandler());
  consoleServer.listen(HTTP_PORT, '127.0.0.1');
  const consoleWss = new WebSocketServer({ server: consoleServer, path: '/ws' });
  attachSignal(consoleWss);

  const viewerServer = https.createServer(creds, makeViewerHandler());
  viewerServer.listen(HTTPS_PORT, '::');
  viewerServer.on('connection', (sock) => {
    const ip = String(sock.remoteAddress || '').replace(/^::ffff:/, '');
    if (!isLoop(ip)) { CONN.tcp8443++; CONN.lastIp = ip; console.log('[tcp 8443] 连入 ' + ip); }
  });
  const viewerWss = new WebSocketServer({ server: viewerServer, path: '/ws' });
  attachSignal(viewerWss);

  // 兼容入口：纯 HTTP，没有证书警告，也不需要安全上下文。只能走中继模式。
  const compatServer = http.createServer(makeViewerHandler());
  compatServer.listen(COMPAT_PORT, '::');
  compatServer.on('connection', (sock) => {
    const ip = String(sock.remoteAddress || '').replace(/^::ffff:/, '');
    if (!isLoop(ip)) { CONN.tcp8445++; CONN.lastIp = ip; console.log('[tcp 8445] 连入 ' + ip); }
  });
  const compatWss = new WebSocketServer({ server: compatServer, path: '/ws' });
  attachSignal(compatWss);

  consoleServer.on('error', (e) => {
    console.error(`本机操作台端口 ${HTTP_PORT} 启动失败: ${e.message}`);
    process.exit(1);
  });
  viewerServer.on('error', (e) => {
    console.error(`观看端口 ${HTTPS_PORT} 启动失败: ${e.message}`);
    process.exit(1);
  });
  compatServer.on('error', (e) => {
    console.error(`备用端口 ${COMPAT_PORT} 启动失败: ${e.message}（不影响主入口）`);
  });

  printBanner(info, lanIp);

}

main().catch((e) => {
  console.error('启动失败:', e);
  process.exit(1);
});
