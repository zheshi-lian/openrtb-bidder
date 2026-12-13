// scripts/_probe_dbproxy.js — 诊断工具：架在服务进程与 MySQL 之间的时间戳转发器（不解析不改动任何字节）
// 监听 3307 → 转发到 3306。对每条「客户端命令 → 服务端首批响应」计时，写 logs/dbproxy.log（JSON 行）。
// 用途：判定成交路径上的卡顿发生在数据库内部（转发器量到的响应时间就长）
//       还是数据库之外（数据库很快、服务进程却等了很久）。
// 用法：node scripts/_probe_dbproxy.js [监听端口=3307] [目标端口=3306]
//       临时把 .env 的 DB_PORT 改成监听端口并重启服务。
// ⚠ 拆除顺序必须是：先把 DB_PORT 改回并重启服务（确认新进程连的是 3306），再停转发器。
//    反过来做，线上会有一段时间连不上数据库（12-13 实测约 45 秒，9 次连接被拒）。
const net = require('net');
const fs = require('fs');
const path = require('path');

const LISTEN = Number(process.argv[2] || 3307);
const TARGET = Number(process.argv[3] || 3306);
const LOG = path.join(__dirname, '..', 'logs', 'dbproxy.log');
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;
const write = (s) => { fs.promises.appendFile(LOG, s + '\n').catch(() => {}); };

const CMD = { 0x01: 'quit', 0x02: 'init_db', 0x03: 'query', 0x0e: 'ping', 0x11: 'change_user', 0x16: 'prepare', 0x17: 'stmt_exec', 0x19: 'stmt_close', 0x1b: 'set_option', 0x1d: 'reset', 0x1a: 'set_option' };

let seqConn = 0;
const server = net.createServer((client) => {
  const id = ++seqConn;
  const upstream = net.connect(TARGET, '127.0.0.1');
  upstream.setNoDelay(true); client.setNoDelay(true);
  let pending = null, buf = Buffer.alloc(0), firstPacket = true, done = false;
  client.on('data', (chunk) => {
    upstream.write(chunk);
    if (done) return;
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (buf.length < 4) break;
      const len = buf[0] | (buf[1] << 8) | (buf[2] << 16);
      if (buf.length < 4 + len) break;
      const payload = buf.subarray(4, 4 + len);
      buf = buf.subarray(4 + len);
      let label = null;
      if (firstPacket) { firstPacket = false; label = 'handshake'; }
      else {
        const c = payload[0];
        if (c === 0x03 || c === 0x16) label = (CMD[c] || 'cmd') + ' ' + String(payload.subarray(1).toString('utf8')).replace(/\s+/g, ' ').slice(0, 110);
        else if (c === 0x19 || c === 0x01) label = null;              // 无响应
        else label = CMD[c] || ('cmd_' + c);
      }
      if (label) {
        if (pending) finish('overlapped');
        pending = { t: now(), label };
      }
    }
  });
  function finish(how) {
    if (!pending) return;
    const p = pending; pending = null;
    write(JSON.stringify({ cid: id, at: Date.now(), ms: +(now() - p.t).toFixed(3), label: p.label, how }));
  }
  upstream.on('data', (chunk) => { client.write(chunk); if (pending) finish('ok'); });
  const shutdown = () => { if (done) return; done = true; finish('closed'); client.destroy(); upstream.destroy(); };
  client.on('error', shutdown); upstream.on('error', shutdown);
  client.on('close', shutdown); upstream.on('close', shutdown);
  client.on('end', () => upstream.end());
});
server.on('error', (e) => { console.error('[dbproxy] ' + e.message); process.exit(1); });
server.listen(LISTEN, '127.0.0.1', () => console.log(new Date().toLocaleTimeString() + ` [dbproxy] 127.0.0.1:${LISTEN} -> 127.0.0.1:${TARGET}  log=${LOG}`));
