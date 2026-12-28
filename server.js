// Servidor online da Cidade Zumbi RP + SG Vida Louca
// Cidade Zumbi: "servidor1" e "servidor2" (dois mapas).
// SG Vida Louca: sala com codigo "sg-XXXXXX" (criada na hora, some vazia).
// O codigo da sala so aparece pra quem entrou nela (welcome); nunca e
// mandado pra sala toda nem pra lista publica.
// Leve, sem banco de dados: quem entra aparece pros outros da mesma sala.
// ADM: quem entrar com a chave certa vira ADM. A chave vem SOMENTE da
// variavel de ambiente ADMIN_KEY (configurada no painel do Render).
// Sem ADMIN_KEY configurada, ninguem vira ADM. A chave nunca fica no codigo.
// Rodar: npm install && npm start   (porta pela variavel PORT, padrao 8080)

const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const MAX_PLAYERS_PER_ROOM = 30;      // limite por servidor/sala
const MAX_MESSAGE_BYTES = 16384;      // sinalizacao de voz (SDP) cabe; resto continua validado
const CHAT_MIN_INTERVAL_MS = 400;     // protecao basica contra spam de chat
const STATE_MIN_INTERVAL_MS = 30;     // posicao no maximo ~33x por segundo
const ADMIN_MIN_INTERVAL_MS = 300;    // protecao basica contra spam de comando
const VOICE_MIN_INTERVAL_MS = 25;     // sinalizacao do microfone (WebRTC)
const VOICE_KINDS = ['mic', 'offer', 'answer', 'ice', 'bye', 'hora'];
const HEARTBEAT_MS = 30000;
const ADMIN_KEY = typeof process.env.ADMIN_KEY === 'string' ? process.env.ADMIN_KEY : '';

const ROOMS = ['servidor1', 'servidor2'];
const JOBS = ['civil', 'policia', 'exercito', 'hospital', 'bombeiro',
  'gangue', 'lixeiro', 'onibus', 'lenhador', 'minerador', 'fazenda'];

// salas: nome -> Map(id -> jogador)
const rooms = new Map(ROOMS.map((r) => [r, new Map()]));
let nextId = 1;
const SG_ROOM_RE = /^sg-[A-Z0-9]{4,8}$/;
const MAX_SG_ROOMS = 200;
function getRoom(name) {
  if (rooms.has(name)) return rooms.get(name);
  if (!SG_ROOM_RE.test(name)) return null;
  let sgCount = 0;
  for (const key of rooms.keys()) if (key.startsWith('sg-')) sgCount++;
  if (sgCount >= MAX_SG_ROOMS) return null;
  const room = new Map();
  rooms.set(name, room);
  return room;
}
function dropRoomIfEmpty(name) {
  if (name.startsWith('sg-') && rooms.get(name) && rooms.get(name).size === 0) {
    rooms.delete(name);
  }
}

function cleanText(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLen);
}
function cleanNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(-10000, Math.min(10000, n)) : fallback;
}
function cleanColor(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#ff7a1a';
}
function cleanName(value) {
  // Ninguem finge ser ADM escrevendo [ADM] no nome: o selo so vem da chave.
  let name = cleanText(value, 20);
  while (/^\[adm\]\s*/i.test(name)) name = name.replace(/^\[adm\]\s*/i, '').trim();
  return name || 'Jogador';
}
function isAdminKey(value) {
  if (!ADMIN_KEY || typeof value !== 'string' || !value) return false;
  const given = Buffer.from(value);
  const expected = Buffer.from(ADMIN_KEY);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}
function displayName(p) {
  return p.role === 'adm' ? `[ADM] ${p.name}` : p.name;
}

function publicPlayer(p) {
  return {
    id: p.id, name: p.name, displayName: displayName(p), role: p.role,
    job: p.job, color: p.color, outfit: p.outfit,
    x: p.x, y: p.y, z: p.z, rot: p.rot, anim: p.anim,
  };
}

function send(ws, obj) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}
function broadcast(roomName, obj, exceptId = null) {
  const msg = JSON.stringify(obj);
  for (const p of rooms.get(roomName).values()) {
    if (p.id !== exceptId && p.ws.readyState === p.ws.OPEN) p.ws.send(msg);
  }
}

// HTTP simples: pagina de status (o Render usa pra saber que ta vivo)
const httpServer = http.createServer((req, res) => {
  const status = {
    jogo: 'Cidade Zumbi RP',
    servidores: Object.fromEntries(
      ROOMS.map((r) => [r, { jogadores: rooms.get(r).size, limite: MAX_PLAYERS_PER_ROOM }])
    ),
  };
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(status, null, 2));
});

const wss = new WebSocketServer({ server: httpServer, maxPayload: MAX_MESSAGE_BYTES });

wss.on('connection', (ws) => {
  let player = null;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data) => {
    if (data.length > MAX_MESSAGE_BYTES) return;
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;

    // Entrar numa sala: {type:"join", room:"servidor1", name:"Fernando", job:"policia", color:"#ff7a1a", outfit:"laranja"}
    // O dono entra como ADM mandando tambem adminKey com a chave secreta dele.
    if (msg.type === 'join') {
      if (player) return;
      const wanted = typeof msg.room === 'string' ? msg.room : '';
      const roomName = ROOMS.includes(wanted) || SG_ROOM_RE.test(wanted) ? wanted : 'servidor1';
      const room = getRoom(roomName);
      if (!room) {
        send(ws, { type: 'error', message: 'Muitas salas abertas, tenta de novo daqui a pouco.' });
        ws.close();
        return;
      }
      if (room.size >= MAX_PLAYERS_PER_ROOM) {
        send(ws, { type: 'error', message: 'Servidor cheio, tenta o outro servidor.' });
        ws.close();
        return;
      }
      player = {
        id: nextId++,
        ws,
        room: roomName,
        name: cleanName(msg.name),
        role: isAdminKey(msg.adminKey) ? 'adm' : 'jogador',
        job: JOBS.includes(msg.job) ? msg.job : 'civil',
        color: cleanColor(msg.color),
        outfit: cleanText(msg.outfit, 30),
        x: 0, y: 0, z: 0, rot: 0, anim: 'parado',
        lastChatAt: 0, lastStateAt: 0, lastAdminAt: 0, lastVoiceAt: 0, removed: false,
      };
      room.set(player.id, player);
      send(ws, {
        type: 'welcome',
        voice: true, // este servidor repassa a sinalizacao do microfone
        id: player.id,
        room: roomName,
        role: player.role,
        displayName: displayName(player),
        players: [...room.values()].filter((p) => p.id !== player.id).map(publicPlayer),
      });
      broadcast(roomName, { type: 'playerJoin', player: publicPlayer(player) }, player.id);
      console.log(`[entra] ${displayName(player)} (${player.job}) no ${roomName} - ${room.size} online`);
      return;
    }

    if (!player) return; // resto so depois de entrar

    // Posicao/rotacao/animacao: {type:"state", x, y, z, rot, anim}
    if (msg.type === 'state') {
      const now = Date.now();
      if (now - player.lastStateAt < STATE_MIN_INTERVAL_MS) return;
      player.lastStateAt = now;
      player.x = cleanNumber(msg.x, player.x);
      player.y = cleanNumber(msg.y, player.y);
      player.z = cleanNumber(msg.z, player.z);
      player.rot = cleanNumber(msg.rot, player.rot);
      player.anim = cleanText(msg.anim, 20) || 'parado';
      broadcast(player.room, {
        type: 'playerState', id: player.id,
        x: player.x, y: player.y, z: player.z, rot: player.rot, anim: player.anim,
      }, player.id);
      return;
    }

    // Trocar roupa/cor/trabalho: {type:"look", color, outfit, job}
    if (msg.type === 'look') {
      if (msg.color !== undefined) player.color = cleanColor(msg.color);
      if (msg.outfit !== undefined) player.outfit = cleanText(msg.outfit, 30);
      if (JOBS.includes(msg.job)) player.job = msg.job;
      broadcast(player.room, {
        type: 'playerLook', id: player.id,
        color: player.color, outfit: player.outfit, job: player.job,
      }, player.id);
      return;
    }

    // Chat da sala: {type:"chat", text:"oi"}
    if (msg.type === 'chat') {
      const now = Date.now();
      if (now - player.lastChatAt < CHAT_MIN_INTERVAL_MS) return;
      const text = cleanText(msg.text, 200);
      if (!text) return;
      player.lastChatAt = now;
      broadcast(player.room, {
        type: 'chat', id: player.id, name: displayName(player),
        playerName: player.name, role: player.role, text,
      });
      return;
    }

    // Comandos do ADM (dono do servidor):
    // {type:"admin", action:"kick", targetId:123}        expulsa um jogador
    // {type:"admin", action:"announce", text:"aviso"}    aviso pra sala toda
    // {type:"admin", action:"list"}                      lista quem ta online
    if (msg.type === 'admin') {
      if (player.role !== 'adm') {
        send(ws, { type: 'error', code: 'sem_permissao', message: 'Só o ADM pode usar esse comando.' });
        return;
      }
      const now = Date.now();
      if (now - player.lastAdminAt < ADMIN_MIN_INTERVAL_MS) return;
      player.lastAdminAt = now;
      const room = rooms.get(player.room);

      if (msg.action === 'list') {
        send(ws, { type: 'playerList', room: player.room, players: [...room.values()].map(publicPlayer) });
        return;
      }

      if (msg.action === 'announce') {
        const text = cleanText(msg.text, 200);
        if (!text) {
          send(ws, { type: 'error', code: 'aviso_vazio', message: 'Escreve o aviso primeiro.' });
          return;
        }
        broadcast(player.room, {
          type: 'announce', id: player.id, name: displayName(player), role: 'adm', text,
        });
        console.log(`[aviso ADM] ${displayName(player)} no ${player.room}: ${text}`);
        return;
      }

      if (msg.action === 'kick') {
        const target = room.get(Number(msg.targetId));
        if (!target) {
          send(ws, { type: 'error', code: 'jogador_nao_encontrado', message: 'Esse jogador não tá mais na sala.' });
          return;
        }
        if (target.id === player.id) {
          send(ws, { type: 'error', code: 'nao_pode_expulsar_voce', message: 'O ADM não se expulsa.' });
          return;
        }
        if (target.role === 'adm') {
          send(ws, { type: 'error', code: 'nao_pode_expulsar_adm', message: 'Não dá pra expulsar outro ADM.' });
          return;
        }
        const reason = cleanText(msg.reason, 100) || 'Você foi expulso pelo ADM.';
        target.removed = true;
        room.delete(target.id);
        dropRoomIfEmpty(player.room);
        send(target.ws, { type: 'kicked', reason, by: displayName(player) });
        broadcast(player.room, { type: 'playerLeave', id: target.id, reason: 'expulso' });
        target.ws.close(4001, 'Expulso pelo ADM');
        console.log(`[expulsa] ${displayName(player)} expulsou ${target.name} do ${player.room}`);
        return;
      }

      send(ws, { type: 'error', code: 'comando_desconhecido', message: 'Comando de ADM desconhecido.' });
      return;
    }

    // Microfone (voz WebRTC): o servidor so REPASSA a sinalizacao
    // (quem ta de mic ligado, oferta/resposta, candidatos) — a voz
    // vai direto de celular pra celular, nao passa por aqui.
    // {type:"voice", to:<id ou 0 pra sala>, data:{k:"mic"|"offer"|...}}
    // k:"hora" e o ADM mudando a hora do dia pra sala toda: so ADM.
    if (msg.type === 'voice') {
      const now = Date.now();
      if (now - player.lastVoiceAt < VOICE_MIN_INTERVAL_MS) return;
      player.lastVoiceAt = now;
      const data = msg.data;
      if (!data || typeof data !== 'object' || !VOICE_KINDS.includes(data.k)) return;
      if (JSON.stringify(data).length > 12000) return;
      if (data.k === 'hora' && player.role !== 'adm') return; // so o dono muda a hora
      const room = rooms.get(player.room);
      const to = Number(msg.to) || 0;
      if (to) {
        const target = room.get(to);
        if (target && target.id !== player.id) send(target.ws, { type: 'voice', id: player.id, data });
      } else {
        broadcast(player.room, { type: 'voice', id: player.id, data }, player.id);
      }
      return;
    }

    if (msg.type === 'ping') send(ws, { type: 'pong' });
  });

  ws.on('close', () => {
    if (!player) return;
    if (!player.removed) {
      const room = rooms.get(player.room);
      if (room) {
        room.delete(player.id);
        broadcast(player.room, { type: 'playerLeave', id: player.id });
        console.log(`[sai] ${displayName(player)} do ${player.room} - ${room.size} online`);
        dropRoomIfEmpty(player.room);
      }
    }
    player = null;
  });
});

// Heartbeat: derruba conexao morta
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_MS);
wss.on('close', () => clearInterval(heartbeat));

httpServer.listen(PORT, () => {
  console.log(`Cidade Zumbi RP - servidor online na porta ${PORT} (servidor1 e servidor2)`);
});
