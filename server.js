const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*', methods: ['GET','POST'] }, transports: ['websocket','polling'] });
const PORT = process.env.PORT || 3000;
const lobbies = new Map();
const id = () => crypto.randomBytes(4).toString('hex').toUpperCase();
const validDiff = d => ['normal','hardcore','extreme','endless','infection'].includes(d);
function publicLobby(l) { return { id:l.id, name:l.name, players:l.players.length, status:l.difficulty ? (l.players.length===2?'Игра':'Ожидание') : 'Выбор сложности' }; }
function publishList(){ io.emit('lobby:list', [...lobbies.values()].map(publicLobby)); }
function leave(socket, kicked=false){
 const lid=socket.data.lobbyId; if(!lid)return;
 const l=lobbies.get(lid); socket.leave(lid); socket.data.lobbyId=null; socket.data.role=null;
 if(!l)return;
 l.players=l.players.filter(p=>p!==socket.id);
 if(l.players.length===0){lobbies.delete(lid);}
 else {io.to(lid).emit('lobby:player-left',{kicked}); if(kicked)io.to(lid).emit('lobby:closed',{message:'Хост завершил подключение.'});}
 publishList();
}
io.on('connection', socket => {
 socket.on('lobby:list',()=>socket.emit('lobby:list',[...lobbies.values()].map(publicLobby)));
 socket.on('lobby:create',data=>{
  const name=String(data?.name||'').trim(); if(!/^[A-Za-z]{1,16}$/.test(name))return socket.emit('lobby:error',{message:'Название должно содержать 1–16 английских букв.'});
  if(socket.data.lobbyId)leave(socket);
  const lid=id();const l={id:lid,name,host:socket.id,players:[socket.id],difficulty:null,state:null};lobbies.set(lid,l);socket.join(lid);socket.data.lobbyId=lid;socket.data.role='host';socket.emit('lobby:created',{id:lid,name});publishList();
 });
 socket.on('lobby:join',data=>{
  const l=lobbies.get(String(data?.id||''));if(!l)return socket.emit('lobby:error',{message:'Лобби не найдено.'});if(l.players.length>=2)return socket.emit('lobby:error',{message:'Лобби уже заполнено.'});if(socket.data.lobbyId)leave(socket);
  l.players.push(socket.id);socket.join(l.id);socket.data.lobbyId=l.id;socket.data.role='guest';socket.emit('lobby:joined',{id:l.id,name:l.name,role:'guest'});io.to(l.id).emit('lobby:player-joined');if(l.difficulty)io.to(l.id).emit('game:begin',{difficulty:l.difficulty});publishList();
 });
 socket.on('lobby:difficulty',data=>{const l=lobbies.get(socket.data.lobbyId);if(!l||l.host!==socket.id)return;const d=data?.difficulty;if(!validDiff(d))return socket.emit('lobby:error',{message:'Неизвестная сложность.'});l.difficulty=d;if(l.players.length===2)io.to(l.id).emit('game:begin',{difficulty:d});publishList();});
 socket.on('game:state',state=>{const l=lobbies.get(socket.data.lobbyId);if(!l||l.players.length!==2)return;l.state=state;socket.to(l.id).emit('game:state',state);});
 socket.on('game:decision',()=>{const l=lobbies.get(socket.data.lobbyId);if(l&&l.host===socket.id)io.to(l.id).emit('game:decision');});
 socket.on('lobby:kick',()=>{const l=lobbies.get(socket.data.lobbyId);if(!l||l.host!==socket.id)return;const guest=l.players.find(p=>p!==socket.id);if(guest){const s=io.sockets.sockets.get(guest);if(s){s.emit('lobby:closed',{message:'Хост выгнал тебя из лобби.'});leave(s,true);}}});
 socket.on('lobby:close',()=>{const l=lobbies.get(socket.data.lobbyId);if(!l||l.host!==socket.id)return;io.to(l.id).emit('lobby:closed',{message:'Хост закрыл лобби.'});for(const pid of [...l.players]){const s=io.sockets.sockets.get(pid);if(s){s.leave(l.id);s.data.lobbyId=null;s.data.role=null;}}lobbies.delete(l.id);publishList();});
 socket.on('lobby:leave',()=>leave(socket));
 socket.on('disconnect',()=>leave(socket));
});
app.get('/',(req,res)=>res.json({ok:true,service:'horse-game-server',lobbies:lobbies.size}));
server.listen(PORT,'0.0.0.0',()=>console.log(`Horse game server listening on ${PORT}`));
