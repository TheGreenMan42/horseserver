const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  transports: ['websocket', 'polling'],
  maxHttpBufferSize: 64 * 1024 * 1024
});
const PORT = process.env.PORT || 3000;
const lobbies = new Map();
const id = () => crypto.randomBytes(4).toString('hex').toUpperCase();
const validDiff = d => ['normal', 'hardcore', 'extreme', 'endless', 'infection', 'custom'].includes(d);

function publicLobby(l) {
  return {
    id: l.id,
    name: l.name,
    players: l.players.length,
    maxPlayers: l.maxPlayers,
    status: l.difficulty ? (l.players.length === l.maxPlayers ? 'Игра' : 'Ожидание игроков') : 'Выбор сложности'
  };
}
function publishList() { io.emit('lobby:list', [...lobbies.values()].map(publicLobby)); }
function startIfReady(l) {
  if (l.difficulty && l.players.length === l.maxPlayers) {
    io.to(l.id).emit('game:begin', { difficulty: l.difficulty, maxPlayers: l.maxPlayers, customConfig: l.customConfig || null });
  }
}
function leave(socket, kicked = false) {
  const lid = socket.data.lobbyId;
  if (!lid) return;
  const l = lobbies.get(lid);
  socket.leave(lid);
  socket.data.lobbyId = null;
  socket.data.role = null;
  socket.data.playerIndex = null;
  if (!l) return;
  l.players = l.players.filter(pid => pid !== socket.id);
  if (l.players.length === 0) {
    lobbies.delete(lid);
  } else {
    l.players.forEach((pid, index) => {
      const player = io.sockets.sockets.get(pid);
      if (player) {
        player.data.playerIndex = index;
        player.emit('lobby:roster', { index, players: l.players.length, maxPlayers: l.maxPlayers });
      }
    });
    io.to(lid).emit('lobby:player-left', { kicked, players: l.players.length, maxPlayers: l.maxPlayers });
  }
  publishList();
}

io.on('connection', socket => {
  socket.on('lobby:list', () => socket.emit('lobby:list', [...lobbies.values()].map(publicLobby)));

  socket.on('lobby:create', data => {
    const name = String(data?.name || '').trim();
    const maxPlayers = Number(data?.maxPlayers);
    if (!/^[A-Za-z]{1,16}$/.test(name)) return socket.emit('lobby:error', { message: 'Название должно содержать 1–16 английских букв.' });
    if (![2, 3, 4].includes(maxPlayers)) return socket.emit('lobby:error', { message: 'Количество игроков должно быть от 2 до 4.' });
    if (socket.data.lobbyId) leave(socket);
    const lid = id();
    const l = { id: lid, name, host: socket.id, players: [socket.id], maxPlayers, difficulty: null, customConfig: null, state: null };
    lobbies.set(lid, l);
    socket.join(lid);
    socket.data.lobbyId = lid;
    socket.data.role = 'host';
    socket.data.playerIndex = 0;
    socket.emit('lobby:created', { id: lid, name, maxPlayers, index: 0 });
    publishList();
  });

  socket.on('lobby:join', data => {
    const l = lobbies.get(String(data?.id || ''));
    if (!l) return socket.emit('lobby:error', { message: 'Лобби не найдено.' });
    if (l.players.length >= l.maxPlayers) return socket.emit('lobby:error', { message: 'Лобби уже заполнено.' });
    if (socket.data.lobbyId) leave(socket);
    const index = l.players.length;
    l.players.push(socket.id);
    socket.join(l.id);
    socket.data.lobbyId = l.id;
    socket.data.role = 'guest';
    socket.data.playerIndex = index;
    socket.emit('lobby:joined', { id: l.id, name: l.name, role: 'guest', index, maxPlayers: l.maxPlayers });
    io.to(l.id).emit('lobby:player-joined', { players: l.players.length, maxPlayers: l.maxPlayers });
    startIfReady(l);
    publishList();
  });

  socket.on('lobby:difficulty', data => {
    const l = lobbies.get(socket.data.lobbyId);
    if (!l || l.host !== socket.id) return;
    const d = data?.difficulty;
    if (!validDiff(d)) return socket.emit('lobby:error', { message: 'Неизвестная сложность.' });
    if (l.maxPlayers > 2 && ['endless', 'infection'].includes(d)) {
      return socket.emit('lobby:error', { message: 'Special-сложности доступны только для 2 игроков.' });
    }
    l.difficulty = d;
    if (d === 'custom') {
      const c = data?.customConfig || {};
      const size = Math.max(3, Math.min(999, Math.floor(Number(c.size) || 40)));
      const greenPercent = Math.max(0.01, Math.min(0.99, Number(c.greenPercent) || 0.35));
      const allowed = ['changeCells','fakeHorses','wall','baltic','magnus','bomber','flood','mines','usa','chess','godmode'];
      const mods = {}; for (const key of allowed) mods[key] = !!c.mods?.[key];
      l.customConfig = { size, greenPercent, sandbox: !!c.sandbox, mods };
    } else l.customConfig = null;
    startIfReady(l);
    publishList();
  });

  socket.on('game:state', state => {
    const l = lobbies.get(socket.data.lobbyId);
    if (!l || l.players.length !== l.maxPlayers) return;
    l.state = state;
    socket.to(l.id).emit('game:state', state);
  });
  socket.on('game:decision', () => {
    const l = lobbies.get(socket.data.lobbyId);
    if (l && l.host === socket.id) io.to(l.id).emit('game:decision');
  });
  socket.on('lobby:kick', () => {
    const l = lobbies.get(socket.data.lobbyId);
    if (!l || l.host !== socket.id) return;
    for (const pid of [...l.players]) {
      if (pid === socket.id) continue;
      const target = io.sockets.sockets.get(pid);
      if (target) {
        target.emit('lobby:closed', { message: 'Хост выгнал тебя из лобби.' });
        leave(target, true);
      }
    }
  });
  socket.on('lobby:close', () => {
    const l = lobbies.get(socket.data.lobbyId);
    if (!l || l.host !== socket.id) return;
    io.to(l.id).emit('lobby:closed', { message: 'Хост закрыл лобби.' });
    for (const pid of [...l.players]) {
      const target = io.sockets.sockets.get(pid);
      if (target) {
        target.leave(l.id);
        target.data.lobbyId = null;
        target.data.role = null;
        target.data.playerIndex = null;
      }
    }
    lobbies.delete(l.id);
    publishList();
  });
  socket.on('lobby:leave', () => leave(socket));
  socket.on('disconnect', () => leave(socket));
});

app.get('/', (req, res) => res.json({ ok: true, service: 'horse-game-server', lobbies: lobbies.size }));
server.listen(PORT, '0.0.0.0', () => console.log(`Horse game server listening on ${PORT}`));
