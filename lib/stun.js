'use strict';
// 极简 STUN 服务（只处理 Binding Request）。
// 作用：让浏览器拿到"真实的局域网 IP:端口"候选，不必依赖 mDNS 的 .local 名字。
const dgram = require('dgram');

const MAGIC = 0x2112a442;
const MAGIC_BUF = Buffer.from([0x21, 0x12, 0xa4, 0x42]);

function buildBindingResponse(tid, rinfo) {
  const res = Buffer.alloc(32);
  res.writeUInt16BE(0x0101, 0); // Binding Success Response
  res.writeUInt16BE(12, 2); // attribute length
  res.writeUInt32BE(MAGIC, 4);
  tid.copy(res, 8);

  res.writeUInt16BE(0x0020, 20); // XOR-MAPPED-ADDRESS
  res.writeUInt16BE(12, 22);
  res.writeUInt8(0, 24);
  res.writeUInt8(0x01, 25); // IPv4
  res.writeUInt16BE(rinfo.port ^ 0x2112, 26);

  const parts = String(rinfo.address).split('.').map(Number);
  for (let i = 0; i < 4; i++) res.writeUInt8((parts[i] || 0) ^ MAGIC_BUF[i], 28 + i);
  return res;
}

function startStun(port, onError) {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });

  sock.on('message', (msg, rinfo) => {
    if (msg.length < 20) return;
    if (msg.readUInt16BE(0) !== 0x0001) return; // 只要 binding request
    if (msg.readUInt32BE(4) !== MAGIC) return;
    if (process.env.SH_STUN_DEBUG === '1') {
      console.log(`[stun] request from ${rinfo.address}:${rinfo.port}`);
    }
    try {
      sock.send(buildBindingResponse(msg.subarray(8, 20), rinfo), rinfo.port, rinfo.address);
    } catch (_) { /* 发不回去就算了，浏览器的其它候选还在 */ }
  });

  sock.on('error', (e) => { if (onError) onError(e); });
  sock.bind(port, '0.0.0.0');
  return sock;
}

module.exports = { startStun };
