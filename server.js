const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 8;
const CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rooms = new Map();

const cleanStr = (v, max) =>
  String(v ?? '').replace(/[\u0000-\u001f\u202a-\u202e]/g, '').slice(0, max);

const clampNum = (v, min, max, fallback = 0) =>
  Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;

function makeCode() {
  let code = '';
  do {
    code = Array.from({ length: 5 }, () => CHARS[(Math.random() * CHARS.length) | 0]).join('');
  } while (rooms.has(code));
  return code;
}

function getRoomOfSocket(socket) {
  const code = socket.data.roomCode;
  return code ? rooms.get(code) : null;
}

function removePlayer(socket) {
  const room = getRoomOfSocket(socket);
  socket.data.roomCode = null;
  if (!room) return;

  room.players.delete(socket.id);
  socket.leave(room.code);
  socket.to(room.code).emit('net_msg', { t: 'bye', id: socket.id });

  if (room.players.size === 0) {
    rooms.delete(room.code);
    return;
  }

  if (room.hostId === socket.id) {
    const nextHostId = room.players.keys().next().value;
    room.hostId = nextHostId;
    io.to(nextHostId).emit('host_promoted');
  }
}

app.get('/', (req, res) => {
  res.json({ ok: true, rooms: rooms.size, uptime: process.uptime() });
});

io.on('connection', (socket) => {
  socket.data.roomCode = null;

  socket.on('create_room', (payload = {}, cb) => {
    if (typeof cb !== 'function') cb = () => {};
    if (getRoomOfSocket(socket)) removePlayer(socket);

    const code = makeCode();
    const name = cleanStr(payload.name, 14) || 'صاحب الأوضة';
    const room = {
      code,
      hostId: socket.id,
      pvp: false,
      world: null,
      players: new Map()
    };

    room.players.set(socket.id, { id: socket.id, name, state: null });
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;

    cb({ ok: true, code, id: socket.id, pvp: room.pvp });
  });

  socket.on('join_room', (payload = {}, cb) => {
    if (typeof cb !== 'function') cb = () => {};
    if (getRoomOfSocket(socket)) removePlayer(socket);

    const code = cleanStr(payload.code, 5).toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      return cb({ ok: false, error: 'مفيش أوضة بالكود ده. اتأكد من الكود' });
    }
    if (room.players.size >= MAX_PLAYERS) {
      return cb({ ok: false, error: 'الأوضة مليانة (حد أقصى 8 لاعبين)' });
    }

    const name = cleanStr(payload.name, 14) || 'لاعب';
    room.players.set(socket.id, { id: socket.id, name, state: null });
    socket.join(code);
    socket.data.roomCode = code;

    const snapshot = [];
    for (const [pid, p] of room.players) {
      if (pid !== socket.id && p.state) {
        snapshot.push({ ...p.state, id: pid, n: p.state.n || p.name });
      }
    }

    cb({
      ok: true,
      code,
      id: socket.id,
      pvp: room.pvp,
      world: room.world,
      players: snapshot
    });
  });

  socket.on('leave_room', () => {
    removePlayer(socket);
  });

  socket.on('net_msg', (m) => {
    const room = getRoomOfSocket(socket);
    if (!room || !m || typeof m !== 'object') return;

    const sender = room.players.get(socket.id);
    if (!sender) return;

    const msg = { ...m, id: socket.id };

    if (msg.t === 's') {
      const cleanName = cleanStr(msg.n, 14) || sender.name;
      sender.name = cleanName;
      msg.n = cleanName;
      msg.x = clampNum(msg.x, -60, 2000);
      msg.z = clampNum(msg.z, -60, 4000);
      msg.a = clampNum(msg.a, -1e6, 1e6);
      msg.y = clampNum(msg.y, -2, 20);
      msg.hp = clampNum(msg.hp, 0, 100) | 0;
      msg.heat = clampNum(msg.heat, 0, 5) | 0;
      sender.state = msg;
    }

    if (msg.t === 'w') {
      if (socket.id !== room.hostId) return;
      room.pvp = Boolean(msg.pvp);
      room.world = {
        t: 'w',
        tod: clampNum(msg.tod, 0, 24, 9),
        wx: clampNum(msg.wx, 0, 2, 0) | 0,
        wt: clampNum(msg.wt, 0, 999, 40),
        sigT: clampNum(msg.sigT, 0, 1e9, 0),
        pvp: room.pvp
      };
      socket.to(room.code).emit('net_msg', room.world);
      return;
    }

    if (msg.t === 'c') {
      msg.text = cleanStr(msg.text, 120).trim();
      if (!msg.text) return;
    }

    if (msg.t === 'g') {
      msg.amt = clampNum(msg.amt, 0, 1000) | 0;
      if (!msg.amt) return;
    }

    if (msg.t === 'h' && !room.pvp) return;

    if (msg.to && typeof msg.to === 'string') {
      if (room.players.has(msg.to)) {
        io.to(msg.to).emit('net_msg', msg);
      }
    } else {
      socket.to(room.code).emit('net_msg', msg);
    }
  });

  socket.on('disconnect', () => {
    removePlayer(socket);
  });
});

server.listen(PORT, () => {
  console.log(`Mishwar Socket.io server running on port ${PORT}`);
});