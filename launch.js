'use strict';
// PlainCast 启动器
//
//   1. 开公网通道：优先 SSH 反向隧道（serveo），可选 Cloudflare 隧道
//   2. 拿到公网网址后启动共享服务，二维码和「复制」按钮都指向它
//   3. 通道断了自动重连；重连后重启服务并更新网址
//
// 想让网址固定不变（不再每次重连都换域名）：
//   设 SH_SERVEO_NAME=你注册的名字，见 docs/固定网址.md

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');

const ROOT = __dirname;
const CF = path.join(ROOT, 'tools', 'cloudflared.exe');
const KEY = path.join(ROOT, 'tools', 'serveo_key');
const URL_FILE = path.join(ROOT, 'public-url.txt');

let tunnel = null;
let server = null;
let publicUrl = '';
let closing = false;
let restarting = false;
let opened = false;

function log(msg) { console.log(msg); }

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

function viaServeo() {
  return new Promise((resolve) => {
    let done = false;
    const finish = (u) => { if (!done) { done = true; resolve(u); } };

    const name = (process.env.SH_SERVEO_NAME || '').trim();
    const target = name ? `${name}@serveo.net` : 'serveo.net';
    const args = [
      '-o', 'StrictHostKeyChecking=no',
      '-o', 'UserKnownHostsFile=NUL',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=4',
      '-o', 'TCPKeepAlive=yes',
      '-o', 'ExitOnForwardFailure=yes',
    ];
    if (fs.existsSync(KEY)) args.push('-i', KEY);
    args.push('-R', '80:localhost:8445', target);

    let proc;
    try {
      proc = spawn('ssh', args, { stdio: ['ignore', 'pipe', 'pipe'] });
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
    setTimeout(() => finish(''), 25000);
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
  return viaServeo();
}

/* ---------------- 服务 ---------------- */

function startServer(env) {
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...env },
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
      log('[!] 公网通道暂时连不上，只会话内可用；稍后继续重试');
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

  log('正在建立公网通道…');
  publicUrl = await openTunnel();

  if (publicUrl) {
    saveUrl(publicUrl);
    log('公网通道已建立：' + publicUrl);
  } else {
    log('公网通道没起来，先按局域网模式运行');
    try { if (tunnel) tunnel.kill(); } catch (_) {}
    tunnel = null;
  }

  startServer(publicUrl ? { SH_PUBLIC_URL: publicUrl } : {});
  setTimeout(openConsoleOnce, 1500);
  watchTunnel();
})();
