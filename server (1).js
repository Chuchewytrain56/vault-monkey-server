// Vault Monkey server. It does not run the game: one player hosts, and this passes everyone's messages along.
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8765;
const MAX_PLAYERS = 8, MAX_ROOMS = 50, MAX_MESSAGE = 256 * 1024, MAX_PER_SECOND = 400, MAX_AT_ONCE = 8000;
const VERSION = 1;                 // has to match NET_VERSION in the game
const rooms = new Map();           // code -> { host, players: Map(id -> socket) }

const web = http.createServer((req, res) => {
  let players = 0;
  for (const r of rooms.values()) players += r.players.size;
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(`Vault Monkey server is awake.\nVaults open: ${rooms.size}\nPlayers: ${players}\n`);
});
const wss = new WebSocketServer({ server: web, maxPayload: MAX_MESSAGE });

const say = (ws, m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
// a moment between the reason and hanging up, or the reason never arrives
const refuse = (ws, why) => {
  say(ws, { t: 'no', why });
  ws.gone = true;
  leave(ws);
  setTimeout(() => ws.close(), 400);
  setTimeout(() => ws.terminate(), 2000);
};

// Someone is out: tell the others. If it was the host, the vault closes.
function leave(ws) {
  const room = ws.id && rooms.get(ws.code);
  if (!room || room.players.get(ws.id) !== ws) return;
  room.players.delete(ws.id);
  if (ws.id === room.host) {
    rooms.delete(ws.code);
    for (const s of [...room.players.values()]) refuse(s, 'THE HOST LEFT');
  } else for (const s of room.players.values()) say(s, { t: 'out', id: ws.id });
}

// The host may ask for a code (the one from last time), so that friends find the way back.
function newCode(wish) {
  if (/^[1-9]\d{3}$/.test(wish) && !rooms.has(wish)) return wish;
  for (let i = 0; i < 500; i++) {
    const c = String(1000 + Math.floor(Math.random() * 9000));
    if (!rooms.has(c)) return c;
  }
  return null;
}

function enter(ws, m) {
  if (m.v !== VERSION) return refuse(ws, 'DIFFERENT GAME VERSION');
  let code, room;
  if (m.t === 'host') {
    if (rooms.size >= MAX_ROOMS || !(code = newCode(String(m.code)))) return refuse(ws, 'SERVER IS FULL');
    room = { host: 1, players: new Map() };
    rooms.set(code, room);
  } else if (m.t === 'join') {
    code = String(m.code);
    room = rooms.get(code);
    if (!room) return refuse(ws, 'NO VAULT WITH THAT CODE');
    if (room.players.size >= MAX_PLAYERS) return refuse(ws, 'THAT VAULT IS FULL');
  } else return refuse(ws, 'BAD MESSAGE');
  ws.id = 1;
  while (room.players.has(ws.id)) ws.id++;
  ws.code = code;
  const others = [...room.players.keys()];
  room.players.set(ws.id, ws);
  say(ws, { t: 'ok', id: ws.id, code, host: room.host, others });
  for (const id of others) say(room.players.get(id), { t: 'in', id: ws.id });
}

wss.on('connection', (ws) => {
  ws.alive = true; ws.count = 0;
  ws._socket.setNoDelay(true);
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('message', (data, binary) => {
    if (ws.gone) return;
    if (++ws.count > MAX_AT_ONCE) return refuse(ws, 'TOO MANY MESSAGES');
    if (!binary) {
      let m;
      try { m = JSON.parse(data.toString()); } catch { return refuse(ws, 'BAD MESSAGE'); }
      if (ws.id) {                       // only the host may send someone away
        const r = rooms.get(ws.code);
        if (m && m.t === 'kick' && r && ws.id === r.host && m.id !== r.host && r.players.has(m.id)) refuse(r.players.get(m.id), 'YOU WERE SENT AWAY');
        return;
      }
      return enter(ws, m || {});
    }
    // first byte: who it is for (0 = everyone else). It is swapped for who it came from.
    const room = ws.id && rooms.get(ws.code);
    if (!room || data.length < 2) return;
    const to = data[0];
    data[0] = ws.id;
    if (to) { const s = room.players.get(to); if (s && s.readyState === 1) s.send(data); }
    else for (const [id, s] of room.players) if (id !== ws.id && s.readyState === 1) s.send(data);
  });
  ws.on('close', () => leave(ws));
  setTimeout(() => { if (!ws.id) ws.close(); }, 10000);
});

// After a hiccup of the line everything said in the meantime arrives at once: that is no reason to throw anybody out.
setInterval(() => { for (const ws of wss.clients) ws.count = Math.max(0, ws.count - MAX_PER_SECOND); }, 1000);
setInterval(() => {
  for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
}, 20000);
web.listen(PORT, () => console.log('Vault Monkey server on port ' + PORT));
