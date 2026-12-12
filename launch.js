'use strict';
// 一键启动：
//   1. 开公网通道（优先 Cloudflare 隧道，失败再退回 ssh 隧道）
//   2. 拿到公网网址后启动共享服务，二维码和「复制」按钮都指向它
//   3. 通道断了自动重连，重连后重启服务

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');

const ROOT = __dirname;
const CF = path.join(ROOT, 'tools', 'cloudflared.exe');

let tunnel = null;
let server = null;
let publicUrl = '';
let closing = false;
let restarting = false;
let opened = false;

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

function viaCloudflare() {
  return new Promise((resolve) => {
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
    setTimeout(() => finish(''), 60000);
  });
}

function viaServeo() {
  return new Promise((resolve) => {
    let done = false;
    const finish = (u) => { if (!done) { done = true; resolve(u); } };

    let proc;
    try {
      proc = spawn('ssh', [
        '-o', 'StrictHostKeyChecking=no',
        '-o', 'UserKnownHostsFile=NUL',
        '-o', 'ServerAliveInterval=30',
        '-R', '80:localhost:8445',
        'serveo.net',
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (_) { finish(''); return; }

    tunnel = proc;
    const onData = (buf) => {
      const m = String(buf).match(/https:\/\/[a-z0-9-]+\.serveousercontent\.com/);
      if (m) finish(m[0]);
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('error', () => finish(''));
    proc.on('exit', () => finish(''));
    setTimeout(() => finish(''), 45000);
  });
}

async function openTunnel() {
  if (process.env.SH_TUNNEL === 'cf' && fs.existsSync(CF)) {
    const u = await viaCloudflare();
    if (u) return u;
    try { if (tunnel) tunnel.kill(); } catch (_) {}
  }
  return viaServeo();
}

/* ---------------- Tailscale 自动检测 ---------------- */

function ensureTailscaleService() {
  try {
    const q = spawnSync('sc.exe', ['qc', 'Tailscale'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const txt = String(q.stdout || '');
    if (!/SERVICE_NAME/i.test(txt)) return;
    if (!/AUTO_START/i.test(txt)) {
      spawnSync('sc.exe', ['config', 'Tailscale', 'start=', 'auto'], { windowsHide: true, stdio: 'ignore' });
      console.log('已把 Tailscale 设置为开机自动启动');
    }
    if (/STOPPED/i.test(txt)) {
      spawnSync('sc.exe', ['start', 'Tailscale'], { windowsHide: true, stdio: 'ignore' });
    }
  } catch (_) {}
}

function detectTailscale() {
  ensureTailscaleService();
  const ts = 'C:\\Program Files\\Tailscale\\tailscale.exe';
  try { if (!fs.existsSync(ts)) return ''; } catch (_) { return ''; }

  // 同时抓 stdout 和 stderr，funnel 的提示都走 stderr
  const run = (args, timeout) => {
    const r = spawnSync(ts, args, { timeout, windowsHide: true, encoding: 'utf8' });
    return String(r.stdout || '') + String(r.stderr || '');
  };

  let name = '';
  try {
    const j = JSON.parse(run(['status', '--json'], 8000));
    name = (j.Self && j.Self.DNSName ? String(j.Self.DNSName) : '').replace(/\.$/, '');
  } catch (_) { return ''; }
  if (!name) return '';

  let on = false;
  try { on = /Funnel on/i.test(run(['funnel', 'status'], 8000)); } catch (_) {}

  if (!on) {
    console.log('检测到 Tailscale（' + name + '），尝试开启对外发布…');
    const out = run(['funnel', '--bg', '8445'], 30000);
    on = /Funnel on/i.test(out) || /Available on the internet/i.test(out);

    // 抓取「需要先在网页确认」的链接
    const m = out.match(/https:\/\/login\.tailscale\.com\/f\/funnel\?[^\s"']+/);
    if (!on && m) {
      console.log('');
      console.log('  ┌──────────────────────────────────────────────────────┐');
      console.log('  │  还需要在网页上点两个开关，一次就好                    │');
      console.log('  └──────────────────────────────────────────────────────┘');
      console.log('');
      console.log('  打开这个网址：');
      console.log('');
      console.log('    ' + m[0]);
      console.log('');
      console.log('  页面上会有两个开关，都打开：');
      console.log('    1. 「Enable Funnel」  —— 允许这台机器对外发布');
      console.log('    2. 「Enable HTTPS」   —— 自动签发证书');
      console.log('');
      console.log('  点完确认后，关掉本窗口，重新双击启动 PlainCast。');
      console.log('');
      return '';
    }
    if (!on) {
      console.log('（自动开启失败，可能是网络问题，重启一次会再试）');
      return '';
    }
  }
  return 'https://' + name;
}

// 验证固定域名在公网 DNS 上是否真的能解析
function verifyDns(host) {
  return new Promise((resolve) => {
    const dns = require('dns');
    const timer = setTimeout(() => resolve(false), 5000);
    dns.lookup(host, (err, addr) => {
      clearTimeout(timer);
      resolve(!err && !!addr);
    });
  });
}


function startServer(env) {
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env },
  });
  server.on('exit', (code) => {
    if (closing || restarting) return;
    console.log('[!] 服务退出了（code ' + code + '），2 秒后自动重启…');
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
  if (!tunnel) return;
  const myTunnel = tunnel;
  myTunnel.on('exit', async () => {
    if (closing) return;
    console.log('\n[!] 公网通道断开，正在重连…');
    await new Promise((r) => setTimeout(r, 3000));
    const again = await openTunnel();
    if (!again) {
      console.log('[!] 重连失败，请重启程序');
      return;
    }
    publicUrl = again;
    console.log('公网通道已重建：' + again);
    try { if (server && !server.killed) server.kill(); } catch (_) {}
    restarting = true;
    await new Promise((r) => setTimeout(r, 800));
    startServer({ SH_PUBLIC_URL: again });
    restarting = false;
    console.log('服务已重启，请在操作台按 F5 刷新（链接已更新）');
    watchTunnel();
  });
}

(async () => {
  if (await portBusy(8444)) {
    console.log('已经有一个 PlainCast 在运行了，直接打开它的操作台。');
    openConsoleOnce();
    process.exit(3);
  }
  // 固定地址优先级：环境变量 > 自动检测到的 Tailscale
  if (!process.env.SH_PUBLIC_URL) {
    const detected = detectTailscale();
    if (detected) {
      process.env.SH_PUBLIC_URL = detected;
      console.log('已自动识别 Tailscale 固定地址（无需配置）');
      const host = detected.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      const ok = await verifyDns(host);
      if (!ok) {
        console.log('');
        console.log('  ⚠ 域名 ' + host + ' 在公网 DNS 上查不到。');
        console.log('    说明 Funnel 还没真正生效。请打开：');
        console.log('    https://login.tailscale.com/admin/machines');
        console.log('    找到这台机器，确认 Funnel 和 HTTPS 两项都是开启状态。');
        console.log('    如果那里也显示未开启，先双击启动一次，窗口里会打印');
        console.log('    形如 login.tailscale.com/f/funnel?node=xxx 的确认链接。');
        console.log('');
      }
    }
  }

  // 已经配好固定公网地址（Tailscale Funnel）时，不再开隧道
  if (process.env.SH_PUBLIC_URL) {
    publicUrl = process.env.SH_PUBLIC_URL.trim();
    console.log('使用已配置的公网地址：' + publicUrl);
    startServer({ SH_PUBLIC_URL: publicUrl });
    setTimeout(openConsoleOnce, 1500);
    return;
  }

  console.log('正在建立公网通道…');
  for (let i = 0; i < 3 && !publicUrl; i++) {
    publicUrl = await openTunnel();
    if (!publicUrl) {
      console.log('隧道没起来，重试 ' + (i + 1) + '/3…');
      try { if (tunnel) tunnel.kill(); } catch (_) {}
      tunnel = null;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  if (publicUrl) {
    console.log('公网通道已建立：' + publicUrl);
  } else {
    console.log('公网通道没起来，先按局域网模式运行');
    try { if (tunnel) tunnel.kill(); } catch (_) {}
    tunnel = null;
  }

  startServer(publicUrl ? { SH_PUBLIC_URL: publicUrl } : {});
  setTimeout(openConsoleOnce, 1500);
  watchTunnel();
})();
