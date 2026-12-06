'use strict';
// PlainCast 启动器
//
// 每台电脑第一次运行会：
//   1. 生成一个这台机器专属的 SSH 密钥（tools/serveo_key）
//   2. 生成一个专属名字（data/machine.json），例如 plaincast-a1b2c3d4
//   3. 用「名字@serveo.net」连隧道 —— 名字注册过的话，网址永久固定
//
// 名字没注册时会自动退回随机地址，功能不受影响，只是网址会变。

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const crypto = require('crypto');

const ROOT = __dirname;
const CF = path.join(ROOT, 'tools', 'cloudflared.exe');
const KEY = path.join(ROOT, 'tools', 'serveo_key');
const MACHINE = path.join(ROOT, 'data', 'machine.json');
const URL_FILE = path.join(ROOT, 'public-url.txt');

let tunnel = null;
let server = null;
let publicUrl = '';
let closing = false;
let restarting = false;
let opened = false;
let machine = null;

const log = (m) => console.log(m);

/* ---------------- 机器身份 ---------------- */

function loadMachine() {
  try {
    if (fs.existsSync(MACHINE)) return JSON.parse(fs.readFileSync(MACHINE, 'utf8'));
  } catch (_) {}
  return null;
}

function makeName() {
  const h = os.hostname().replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 8) || 'pc';
  const r = crypto.randomBytes(3).toString('hex');
  return 'plaincast-' + h + '-' + r;
}

function ensureKey() {
  if (fs.existsSync(KEY)) return true;
  try { fs.mkdirSync(path.dirname(KEY), { recursive: true }); } catch (_) {}
  const r = spawnSync('ssh-keygen', ['-t', 'ed25519', '-f', KEY, '-N', '', '-C', 'plaincast'], {
    stdio: 'ignore',
  });
  return fs.existsSync(KEY) && r.status === 0;
}

function ensureMachine() {
  let m = loadMachine();
  if (!m) {
    m = { name: makeName(), createdAt: new Date().toISOString() };
    try {
      fs.mkdirSync(path.dirname(MACHINE), { recursive: true });
      fs.writeFileSync(MACHINE, JSON.stringify(m, null, 2));
    } catch (_) {}
  }
  if (process.env.SH_SERVEO_NAME) m.name = process.env.SH_SERVEO_NAME.trim();
  machine = m;
  return m;
}

function pubkey() {
  try { return fs.readFileSync(KEY + '.pub', 'utf8').trim(); } catch (_) { return ''; }
}

/* ---------------- 工具 ---------------- */

function portBusy(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(true));
    srv.once('listening', () => srv.close(() => resolve(false)));
    srv.listen(port, '127.0.0.1');
  });
}

function openConsoleOnce() {
  if (opened || process.env.SH_NO_OPEN === '1') return;
  opened = true;
  try {
    spawn('cmd', ['/c', 'start', '', 'http://127.0.0.1:8444'], { detached: true, stdio: 'ignore' }).unref();
  } catch (_) {}
}

function saveUrl(u) {
  try { fs.writeFileSync(URL_FILE, u + '\n'); } catch (_) {}
}

/* ---------------- 公网通道 ---------------- */

function serveoArgs(withName) {
  const args = [
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'UserKnownHostsFile=NUL',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=4',
    '-o', 'TCPKeepAlive=yes',
    '-o', 'ExitOnForwardFailure=yes',
  ];
  if (fs.existsSync(KEY)) args.push('-i', KEY);
  args.push('-R', '80:localhost:8445');
  args.push(withName ? machine.name + '@serveo.net' : 'serveo.net');
  return args;
}

function tryServeo(withName) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (u) => { if (!done) { done = true; resolve(u); } };

    let proc;
    try {
      proc = spawn('ssh', serveoArgs(withName), { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (_) { finish(''); return; }

    tunnel = proc;
    const onData = (buf) => {
      const s = String(buf);
      const m = s.match(/https:\/\/[a-z0-9.-]+\.serveousercontent\.com/) ||
                s.match(/https:\/\/[a-z0-9.-]+\.serveo\.net/);
      if (m) finish(m[0]);
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('error', () => finish(''));
    proc.on('exit', () => finish(''));
    setTimeout(() => finish(''), withName ? 20000 : 25000);
  });
}

function viaCloudflare() {
  return new Promise((resolve) => {
    if (!fs.existsSync(CF)) { resolve(''); return; }
    let done = false;
    const finish = (u) => { if (!done) { done = true; resolve(u); } };
    let proc;
    try {
      proc = spawn(CF, ['tunnel', '--url', 'http://127.0.0.1:8445', '--no-autoupdate'], {
        cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (_) { finish(''); return; }
    tunnel = proc;
    const onData = (buf) => {
      const m = String(buf).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m) finish(m[0]);
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('error', () => finish(''));
    proc.on('exit', () => finish(''));
    setTimeout(() => finish(''), 30000);
  });
}

async function openTunnel() {
  if (process.env.SH_TUNNEL === 'cf') {
    const u = await viaCloudflare();
    if (u) return u;
    if (tunnel) { try { tunnel.kill(); } catch (_) {} }
    tunnel = null;
  }

  // 先试注册过的固定名字
  let u = await tryServeo(true);
  if (u) return u;
  if (tunnel) { try { tunnel.kill(); } catch (_) {} }
  tunnel = null;

  // 名字没注册成功，退回随机地址（功能照常，只是网址会变）
  u = await tryServeo(false);
  return u;
}

/* ---------------- 服务 ---------------- */

function startServer(env) {
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...env, SH_MACHINE_NAME: machine ? machine.name : '' },
  });
  server.on('exit', (code) => {
    if (closing || restarting) return;
    log('[!] 服务退出（code ' + code + '），2 秒后自动重启…');
    setTimeout(() => {
      if (closing) return;
      startServer(publicUrl ? { SH_PUBLIC_URL: publicUrl } : {});
    }, 2000);
  });
}

function cleanup() {
  if (closing) return;
  closing = true;
  try { if (tunnel && !tunnel.killed) tunnel.kill(); } catch (_) {}
  try { if (server && !server.killed) server.kill(); } catch (_) {}
}

process.on('SIGINT', () => { cleanup(); process.exit(0); });
process.on('SIGTERM', () => { cleanup(); process.exit(0); });
process.on('exit', cleanup);

async function watchTunnel() {
  while (!closing) {
    const t = tunnel;
    if (!t) {
      await new Promise((r) => setTimeout(r, 5000));
      tunnel = await openTunnel();
      continue;
    }
    await new Promise((resolve) => t.once('exit', resolve));
    if (closing) return;

    log('');
    log('[!] 公网通道断开，正在重连…');
    tunnel = null;

    let again = '';
    for (let i = 0; i < 6 && !closing; i++) {
      await new Promise((r) => setTimeout(r, i === 0 ? 2000 : 5000));
      again = await openTunnel();
      if (again) break;
      log('[!] 第 ' + (i + 1) + ' 次重连失败，继续尝试…');
    }
    if (closing) return;
    if (!again) {
      log('[!] 公网通道暂时连不上，稍后继续重试');
      continue;
    }

    publicUrl = again;
    saveUrl(again);
    log('公网通道已重建：' + again);
    try { if (server && !server.killed) server.kill(); } catch (_) {}
    restarting = true;
    await new Promise((r) => setTimeout(r, 800));
    startServer({ SH_PUBLIC_URL: again });
    restarting = false;
    log('服务已重启，操作台按 F5 刷新即可看到新链接');
  }
}

/* ---------------- 入口 ---------------- */

(async () => {
  if (await portBusy(8444)) {
    log('已经有一个 PlainCast 在运行了，直接打开它的操作台。');
    openConsoleOnce();
    process.exit(3);
  }

  ensureKey();
  const m = ensureMachine();

  log('');
  log('  本机固定名：' + m.name);
  if (pubkey()) {
    log('  想让网址永久不变？把下面这行公钥贴到 https://console.serveo.net 即可：');
    log('  ' + pubkey());
  }
  log('');

  log('正在建立公网通道…');
  publicUrl = await openTunnel();

  if (publicUrl) {
    saveUrl(publicUrl);
    log('公网通道已建立：' + publicUrl);
    if (publicUrl.includes('.serveousercontent.com')) {
      log('（这是随机地址，说明固定名还没在 serveo 注册，网址仍会随重连变化）');
    }
  } else {
    log('公网通道没起来，先按局域网模式运行');
    try { if (tunnel) tunnel.kill(); } catch (_) {}
    tunnel = null;
  }

  startServer(publicUrl ? { SH_PUBLIC_URL: publicUrl } : {});
  setTimeout(openConsoleOnce, 1500);
  watchTunnel();
})();
