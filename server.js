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
let QR_FOR = '';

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

function currentPublicUrl() {
  try {
    const f = path.join(ROOT, 'public-url.txt');
    const u = fs.readFileSync(f, 'utf8').trim();
    if (/^https?:\/\//.test(u)) return u;
  } catch (_) {}
  return PUBLIC_URL || (PUBLIC_IP ? `http://${PUBLIC_IP}:${PUBLIC_PORT}` : '');
}

function infoPayload() {
  const ips = lanIps();
  const host = ips[0] || 'localhost';
  return {
    token: TOKEN,
    qr: QR_DATA,
    maxViewers: viewers.max,
    iceServers: ICE_SERVERS,
    conn: { ...CONN },
    lanIps: ips,
    viewerUrl: `https://${host}:${HTTPS_PORT}/#t=${TOKEN}`,
    compatUrl: `http://${host}:${COMPAT_PORT}/#t=${TOKEN}`,
    allUrls: ips.map((ip) => `http://${ip}:${COMPAT_PORT}/#t=${TOKEN}`),
    compatUrl6: lanV6()[0] ? `http://[${lanV6()[0]}]:${COMPAT_PORT}/#t=${TOKEN}` : '',
    publicIp: PUBLIC_IP,
    publicUrl: (currentPublicUrl() ? currentPublicUrl().replace(/\/+$/, '') + '/#t=' + TOKEN : ''),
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
      if (state.viewers.size >= viewers.max) {
        ws.close(4003, 'full');
        return;
      }
      const id = 'v' + ++state.seq;
      ws.viewerId = id;
      ws.viewerMobile = isMobileUa(req.headers['user-agent']);
      // 这是观看端在这台电脑眼里看到的真实地址，用来替掉 .local 名字
      ws.viewerIp = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
      ws.viewerRelay = u.searchParams.get('relay') === '1';
      state.viewers.set(id, ws);
      send(ws, {
        type: 'welcome',
        id,
        senderOnline: !!state.sender,
        iceServers: ICE_SERVERS,
      });
      send(state.sender, { type: 'viewer-joined', id, mobile: !!ws.viewerMobile, ip: ws.viewerIp, relay: !!ws.viewerRelay });
      console.log(`[signal] 观众 ${id} 加入（共 ${state.viewers.size}）`);
      ws.on('close', () => {
        state.viewers.delete(id);
        send(state.sender, { type: 'viewer-left', id });
        console.log(`[signal] 观众 ${id} 离开（剩 ${state.viewers.size}）`);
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

/* ---------------------------------------------------------------- 心跳 */

setInterval(async () => {
  const u = currentPublicUrl();
  if (u && u !== QR_FOR) {
    try {
      QR_DATA = await QRCode.toDataURL(u.replace(/\/+$/, '') + '/#t=' + TOKEN, { margin: 1, width: 420, errorCorrectionLevel: 'M' });
      QR_FOR = u;
    } catch (_) {}
  }
}, 4000).unref();

setInterval(() => {
  const all = [];
  if (state.sender) all.push(state.sender);
  for (const v of state.viewers.values()) all.push(v);
  for (const ws of all) {
    if (ws.readyState !== 1) continue;
    if (ws.isAlive === false) { try { ws.terminate(); } catch (_) {} continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (_) {}
  }
}, 25000).unref();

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

  const line = '═'.repeat(64);
  const machineName = process.env.SH_MACHINE_NAME || '';
  const machineKey = process.env.SH_MACHINE_KEY || '';
  const isRandom = !info.publicUrl || !machineName || !info.publicUrl.includes(machineName);

  console.log('');
  console.log(line);
  console.log('  PlainCast 已启动');
  console.log(line);
  console.log('');
  console.log('【怎么用】');
  console.log('  1. 浏览器打开下面的「操作台」，点「开始共享」，选「整个屏幕」');
  console.log('  2. 把界面上的二维码或链接发给对方');
  console.log('  3. 对方第一次打开会看到一个英文提示页，点 Continue to Site 就行');
  console.log('');
  console.log('  操作台      http://127.0.0.1:' + HTTP_PORT);
  if (info.publicUrl) console.log('  公网链接    ' + info.publicUrl);
  console.log('  访问码      ' + TOKEN);
  console.log('');
  console.log('【注意事项】');
  console.log('  · 这个黑窗口别关，关了共享就断');
  console.log('  · 共享时别把浏览器最小化，否则系统会降低后台刷新频率');
  console.log('  · 最多 ' + viewers.max + ' 人同时看，人多了自动降清晰度');
  console.log('');

  const usingServeo = /serveo/i.test(info.publicUrl || '');
  if (usingServeo && machineName && machineKey) {
    console.log('【让网址永久不变】（可选，每台电脑做一次，约 1 分钟）');
    console.log('  现在这个地址每次重连都会变，配好之后会固定成：');
    console.log('    ' + (info.publicUrl ? info.publicUrl.split('#')[0] : ''));
    console.log('');
    console.log('  第 1 步  复制下面这整行公钥');
    console.log(machineKey);
    console.log('');
    console.log('  第 2 步  打开 https://console.serveo.net ，用 GitHub 账号登录');
    console.log('  第 3 步  点 + Add SSH Key，粘贴公钥，名字填：' + machineName);
    console.log('  第 4 步  关掉本窗口，重新双击启动');
    console.log('');
    if (isRandom) {
      console.log('  （当前是随机地址，重连会变。配好后这里会显示你的专属地址）');
    } else {
      console.log('  （固定地址已生效：重连、重启都不会变）');
    }
    console.log('');
  }

  if (!usingServeo && info.publicUrl) {
    console.log('【说明】当前走 Cloudflare 隧道，速度和稳定性比免费 SSH 隧道好，');
    console.log('      但每次启动域名会变。需要永久固定网址时再配 serveo（docs/固定网址.md）。');
    console.log('');
  }
  console.log('【备选连接方式】（上面那个打不开时再试）');
  console.log('  局域网      ' + info.compatUrl);
  if (info.compatUrl6) console.log('  IPv6        ' + info.compatUrl6);
  console.log('  直连入口    ' + info.viewerUrl + '  （需接受证书）');
  console.log('  本机自测    ' + info.localViewerUrl);
  console.log('');
  console.log('  局域网地址  ' + (info.lanIps.join(', ') || '（无）'));
  console.log('  本机 STUN   ' + (lanIp ? 'stun:' + lanIp + ':' + STUN_PORT : '未启用'));
  console.log(line);
  console.log('');
}

main().catch((e) => {
  console.error('启动失败:', e);
  process.exit(1);
});
