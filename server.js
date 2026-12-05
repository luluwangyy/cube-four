// 立体四子棋 · 联机服务器
// 同时提供静态网页（public/）和 WebSocket 实时对战（/ws）。
// 启动：npm install && npm start   默认端口 3000，可用环境变量 PORT 修改。
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
const MAX_ROOMS = 5000;
const ROOM_TTL = 24 * 3600 * 1000; // 无人连接且 24 小时没动静的房间会被清理
const HEIGHT = 10;
const DEFAULT_WIDTH = 4;

/* ---------- 静态文件 ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (p === '/healthz') return res.end('ok');
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUB, p));
  if (!file.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': file.endsWith('.html') ? 'no-cache' : 'public, max-age=604800',
    });
    res.end(buf);
  });
});

/* ---------- 棋局逻辑（服务器是裁判，客户端只能请求落子） ---------- */
const DIRS = [];
for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) { const f = a || b || c; if (f > 0) DIRS.push([a, b, c]); }
const idx = (width, x, y, z) => (x * width + z) * HEIGHT + y;
const inB = (width, x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < width && y < HEIGHT && z < width;
const turnOf = r => (r.starter + r.moves.length) % 2;

function isWin(r, x, y, z, p) {
  const { width, board } = r;
  for (const [a, b, c] of DIRS) {
    let n = 1;
    for (let s = 1; inB(width, x + a * s, y + b * s, z + c * s) && board[idx(width, x + a * s, y + b * s, z + c * s)] === p; s++) n++;
    for (let s = 1; inB(width, x - a * s, y - b * s, z - c * s) && board[idx(width, x - a * s, y - b * s, z - c * s)] === p; s++) n++;
    if (n >= width) return true;
  }
  return false;
}
function play(r, v) {
  const { width } = r;
  const x = Math.floor(v / width), z = v % width, y = r.h[v], p = turnOf(r);
  r.board[idx(width, x, y, z)] = p; r.h[v]++; r.moves.push(v);
  if (isWin(r, x, y, z, p)) r.over = p;
  else if (r.moves.length === r.board.length) r.over = -1;
}
function rebuild(r) {
  const ms = r.moves;
  const columns = r.width * r.width;
  r.board = new Int8Array(columns * HEIGHT).fill(-1); r.h = new Uint8Array(columns); r.over = null; r.moves = [];
  for (const v of ms) play(r, v);
}

/* ---------- 房间 ---------- */
const rooms = new Map();
const AL = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function genCode() {
  for (;;) {
    const c = Array.from(crypto.randomBytes(4), b => AL[b % AL.length]).join('');
    if (!rooms.has(c)) return c;
  }
}
function newRoom(width) {
  const r = { code: genCode(), width, seats: [null, null], names: ['', ''], moves: [], starter: 0, score: [0, 0, 0], socks: new Set(), touched: Date.now() };
  rebuild(r); rooms.set(r.code, r); return r;
}
const seatOf = ws => (ws.room ? ws.room.seats.indexOf(ws.pid) : -1);
function stateFor(r, ws) {
  const online = [0, 1].map(i => !!r.seats[i] && [...r.socks].some(s => s.pid === r.seats[i]));
  return { t: 'state', code: r.code, width: r.width, seat: seatOf(ws), moves: r.moves, starter: r.starter, score: r.score, names: r.names, taken: r.seats.map(Boolean), online };
}
const send = (ws, m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
function broadcast(r) { r.touched = Date.now(); for (const s of r.socks) send(s, stateFor(r, s)); }
function enterRoom(ws, r) {
  leaveRoom(ws);
  ws.room = r; r.socks.add(ws);
  const i = r.seats.indexOf(ws.pid);
  if (i >= 0) r.names[i] = ws.name;
  else { const e = r.seats.indexOf(null); if (e >= 0) { r.seats[e] = ws.pid; r.names[e] = ws.name; } }
  broadcast(r);
}
function leaveRoom(ws) {
  const r = ws.room; if (!r) return;
  r.socks.delete(ws); ws.room = null; broadcast(r);
}

const cleanId = v => (typeof v === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(v) ? v : null);
const cleanName = v => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 16) : '');

/* ---------- WebSocket ---------- */
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2048 });
wss.on('connection', ws => {
  ws.pid = null; ws.name = ''; ws.room = null; ws.alive = true; ws.budget = 20;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', raw => {
    if (--ws.budget < 0) return; // 简单限流：每秒最多 20 条
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'hello') {
      ws.pid = cleanId(m.pid);
      ws.name = cleanName(m.name);
      ws.boardSizes = m.boardSizes === true;
      return;
    }
    if (!ws.pid) return;
    const r = ws.room, seat = seatOf(ws);
    switch (m.t) {
      case 'create':
        if (rooms.size >= MAX_ROOMS) return send(ws, { t: 'error', code: 'full', msg: '服务器房间已满，请稍后再试。' });
        return enterRoom(ws, newRoom(ws.boardSizes && m.width === 3 ? 3 : DEFAULT_WIDTH));
      case 'join': {
        const code = String(m.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
        const room = rooms.get(code);
        if (!room) return send(ws, { t: 'error', code: 'no_room', msg: `没有找到房间 ${code}。` });
        if (room.width !== DEFAULT_WIDTH && !ws.boardSizes) {
          return send(ws, { t: 'error', code: 'update_required', msg: '请刷新页面后加入 3×3 房间。' });
        }
        return enterRoom(ws, room);
      }
      case 'name':
        ws.name = cleanName(m.name);
        if (r && seat >= 0) { r.names[seat] = ws.name; broadcast(r); }
        return;
      case 'move': {
        if (!r) return;
        const v = m.v;
        if (seat < 0 || r.over !== null || turnOf(r) !== seat || !Number.isInteger(v) || v < 0 || v >= r.h.length || r.h[v] >= HEIGHT) return send(ws, stateFor(r, ws));
        play(r, v);
        if (r.over !== null) r.score[r.over < 0 ? 2 : r.over]++;
        return broadcast(r);
      }
      case 'undo': {
        if (!r) return;
        const n = r.moves.length;
        if (seat < 0 || !n || (r.starter + n - 1) % 2 !== seat) return send(ws, stateFor(r, ws));
        if (r.over !== null) r.score[r.over < 0 ? 2 : r.over]--;
        r.moves.pop(); rebuild(r);
        return broadcast(r);
      }
      case 'reset':
        if (!r || seat < 0) return;
        r.starter = 1 - r.starter; r.moves = []; rebuild(r);
        return broadcast(r);
      case 'leave':
        return leaveRoom(ws);
    }
  });
  ws.on('close', () => leaveRoom(ws));
});

setInterval(() => { for (const ws of wss.clients) ws.budget = 20; }, 1000);
setInterval(() => { // 心跳：清掉断线的连接
  for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
}, 30000);
setInterval(() => { // 清理长时间无人的房间
  const now = Date.now();
  for (const [c, r] of rooms) if (!r.socks.size && now - r.touched > ROOM_TTL) rooms.delete(c);
}, 10 * 60 * 1000);

server.listen(PORT, () => console.log(`立体四子棋已启动： http://localhost:${PORT}`));
