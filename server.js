// Servidor online da Cidade Zumbi RP + SG Vida Louca
// Cidade Zumbi: "servidor1" e "servidor2" (dois mapas).
// SG Vida Louca: sala com codigo "sg-XXXXXX" (criada na hora, some vazia)
// e conta so por e-mail, sem senha (POST /sg/account/login e /save).
// O codigo da sala so aparece pra quem entrou nela (welcome); nunca e
// mandado pra sala toda nem pra lista publica.
// Leve, sem banco de dados: quem entra aparece pros outros da mesma sala.
// ADM: quem entrar com a chave certa vira ADM. A chave vem SOMENTE da
// variavel de ambiente ADMIN_KEY (configurada no painel do Render).
// Sem ADMIN_KEY configurada, ninguem vira ADM. A chave nunca fica no codigo.
// Rodar: npm install && npm start   (porta pela variavel PORT, padrao 8080)

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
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

// ---------------------------------------------------------------------
// SG Vida Louca: conta so por e-mail, SEM senha (escolha do Fernando).
// POST /sg/account/login  {email, save?, baseRevision?}
// POST /sg/account/save   {email, save, baseRevision?, force?}
//
// ATENCAO (limite plaino): sem senha, quem souber o e-mail de alguem
// consegue entrar na conta dela e trocar o save. E o preco de nao ter
// senha; nao guardar nada sensivel aqui.
//
// O e-mail nunca e gravado em texto puro: a chave da conta no arquivo
// e o sha256 do e-mail normalizado (minusculo, sem espacos nas pontas).
// Arquivo: variavel SG_ACCOUNT_DATA_FILE, padrao ./sg-accounts.json ao
// lado do server.js. Sem volume persistente na hospedagem, o arquivo
// some quando o servico reinicia/republica (ver README).
// ---------------------------------------------------------------------
const SG_ACCOUNT_DATA_FILE = process.env.SG_ACCOUNT_DATA_FILE
  ? path.resolve(process.env.SG_ACCOUNT_DATA_FILE)
  : path.join(__dirname, 'sg-accounts.json');
const SG_ACCOUNT_MAX_BODY_BYTES = 16384;
const SG_ACCOUNT_MAX_ACCOUNTS = 10000;
const SG_ACCOUNT_RATE_PER_MIN = (() => {
  const n = Number(process.env.SG_ACCOUNT_RATE_PER_MIN);
  return Number.isInteger(n) && n > 0 ? n : 120; // por IP; por conta, metade
})();

function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254) return null;
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email)) return null;
  const [local, domain] = email.split('@');
  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  const labels = domain.split('.');
  if (labels.some((l) => !l || l.length > 63 || l.startsWith('-') || l.endsWith('-'))) return null;
  if (!/^[a-z]{2,}$/.test(labels[labels.length - 1])) return null;
  return email;
}
function accountKey(email) {
  return crypto.createHash('sha256').update(email, 'utf8').digest('hex');
}
function clampInt(value, fallback, min, max) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : fallback;
}
function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}
// Variante pode ser numero (indice) ou texto curto (nome do modelo).
function cleanVariant(value, fallback) {
  if (typeof value === 'string') return cleanText(value, 40) || fallback;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(-1, Math.min(9999, Math.floor(value)));
  }
  return fallback;
}
function cleanCarHealth(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.min(10000, value));
  }
  if (Array.isArray(value)) {
    return value.slice(0, 64).map((v) => clampNumber(v, 100, 0, 10000));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort().slice(0, 64)) {
      const cleanKey = cleanText(key, 40);
      if (!cleanKey || ['__proto__', 'constructor', 'prototype'].includes(cleanKey)) continue;
      out[cleanKey] = clampNumber(value[key], 100, 0, 10000);
    }
    return out;
  }
  return fallback;
}
const SG_DEFAULT_SAVE = {
  name: 'Jogador',
  money: 0,
  missionIndex: 0,
  missionStage: 0,
  outfit: [0, 0, 0, 0],
  inventory: { lanche: 0, agua: 0, remedio: 0 },
  energy: 100,
  ownedCars: [],
  garageCarVariant: 0,
  ownedCarHealth: 100,
};
function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}
// So os campos conhecidos entram; o resto e descartado. Campo que nao
// veio mantem o valor da base (save atual, ou o padrao em conta nova),
// pra um save parcial nao apagar o progresso sem querer.
function sanitizeSave(input, base) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const prev = base || SG_DEFAULT_SAVE;
  const outfitSrc = Array.isArray(src.outfit) ? src.outfit : [];
  const invSrc = src.inventory && typeof src.inventory === 'object' && !Array.isArray(src.inventory)
    ? src.inventory : {};
  const cars = [];
  if (Array.isArray(src.ownedCars)) {
    for (const car of src.ownedCars.slice(0, 64)) {
      const clean = cleanVariant(car, null);
      if (clean === null || cars.some((c) => c === clean)) continue;
      cars.push(clean);
    }
  }
  return {
    name: src.name !== undefined ? cleanName(src.name) : prev.name,
    money: src.money !== undefined ? clampInt(src.money, prev.money, 0, 999999999) : prev.money,
    missionIndex: src.missionIndex !== undefined
      ? clampInt(src.missionIndex, prev.missionIndex, 0, 10000) : prev.missionIndex,
    missionStage: src.missionStage !== undefined
      ? cleanVariant(src.missionStage, prev.missionStage) : prev.missionStage,
    outfit: [0, 1, 2, 3].map((i) => (outfitSrc[i] !== undefined
      ? cleanVariant(outfitSrc[i], prev.outfit[i]) : prev.outfit[i])),
    inventory: {
      lanche: invSrc.lanche !== undefined
        ? clampInt(invSrc.lanche, prev.inventory.lanche, 0, 9999) : prev.inventory.lanche,
      agua: invSrc.agua !== undefined
        ? clampInt(invSrc.agua, prev.inventory.agua, 0, 9999) : prev.inventory.agua,
      remedio: invSrc.remedio !== undefined
        ? clampInt(invSrc.remedio, prev.inventory.remedio, 0, 9999) : prev.inventory.remedio,
    },
    energy: src.energy !== undefined ? clampNumber(src.energy, prev.energy, 0, 10000) : prev.energy,
    ownedCars: Array.isArray(src.ownedCars) ? cars : cloneJson(prev.ownedCars),
    garageCarVariant: src.garageCarVariant !== undefined
      ? cleanVariant(src.garageCarVariant, prev.garageCarVariant) : prev.garageCarVariant,
    ownedCarHealth: src.ownedCarHealth !== undefined
      ? cleanCarHealth(src.ownedCarHealth, prev.ownedCarHealth) : cloneJson(prev.ownedCarHealth),
  };
}
function sameSave(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// Contas em memoria: sha256(email) -> {revision, save, createdAt, updatedAt}
const sgAccounts = new Map();
function loadSgAccounts() {
  let raw;
  try {
    raw = fs.readFileSync(SG_ACCOUNT_DATA_FILE, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error(`[sg conta] nao consegui ler o arquivo de contas: ${err.message}`);
    }
    return;
  }
  try {
    const data = JSON.parse(raw);
    const accounts = data && typeof data === 'object' ? data.accounts : null;
    if (!accounts || typeof accounts !== 'object' || Array.isArray(accounts)) {
      throw new Error('formato desconhecido');
    }
    for (const [key, entry] of Object.entries(accounts)) {
      if (!/^[0-9a-f]{64}$/.test(key) || !entry || typeof entry !== 'object') continue;
      if (!Number.isInteger(entry.revision) || entry.revision < 1) continue;
      if (!entry.save || typeof entry.save !== 'object' || Array.isArray(entry.save)) continue;
      sgAccounts.set(key, {
        revision: entry.revision,
        save: sanitizeSave(entry.save, SG_DEFAULT_SAVE),
        createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : null,
        updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : null,
      });
    }
    console.log(`[sg conta] ${sgAccounts.size} conta(s) carregada(s) do arquivo`);
  } catch (err) {
    // Arquivo estragado: guarda uma copia do lado e comeca vazio, em vez
    // de apagar o que tinha ou derrubar o servidor inteiro.
    const backup = `${SG_ACCOUNT_DATA_FILE}.corrupt-${Date.now()}`;
    try { fs.renameSync(SG_ACCOUNT_DATA_FILE, backup); } catch { /* segue vazio */ }
    console.error(`[sg conta] arquivo de contas estragado (${err.message}); copia em ${backup}`);
  }
}
loadSgAccounts();

// Escrita atomica: grava em arquivo temporario na mesma pasta, fsync e
// rename por cima. Se cair no meio, o arquivo bom continua inteiro.
function persistSgAccounts() {
  const dir = path.dirname(SG_ACCOUNT_DATA_FILE);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.sg-accounts-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`);
  const payload = JSON.stringify({ version: 1, accounts: Object.fromEntries(sgAccounts) });
  try {
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeSync(fd, payload);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, SG_ACCOUNT_DATA_FILE);
    try {
      const dirFd = fs.openSync(dir, 'r');
      try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
    } catch { /* fsync da pasta e melhor esforco */ }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* temporario pode nem existir */ }
    throw err;
  }
}
// Aplica a mudanca e so confirma se gravou no arquivo; se a gravacao
// falhar, volta atras na memoria pra nao prometer o que nao salvou.
function commitSgAccount(key, nextEntry) {
  const prev = sgAccounts.get(key);
  sgAccounts.set(key, nextEntry);
  try {
    persistSgAccounts();
  } catch (err) {
    if (prev) sgAccounts.set(key, prev); else sgAccounts.delete(key);
    throw err;
  }
}
function sgAccountPayload(entry, extra = {}) {
  return {
    ok: true, conflict: false, revision: entry.revision,
    save: cloneJson(entry.save), updatedAt: entry.updatedAt, ...extra,
  };
}
// Devolve {status, payload}. Apos ler o corpo, tudo aqui e sincrono:
// conferir revisao e gravar nao tem janela pra outro pedido entrar no
// meio (Node roda um pedaco de cada vez).
function processSgLogin(key, body) {
  const existing = sgAccounts.get(key);
  const hasSave = body.save !== undefined;
  if (!existing) {
    if (sgAccounts.size >= SG_ACCOUNT_MAX_ACCOUNTS) {
      return { status: 503, payload: { ok: false, error: 'account_limit', message: 'Muitas contas criadas, tenta de novo depois.' } };
    }
    const now = new Date().toISOString();
    const entry = {
      revision: 1,
      save: sanitizeSave(hasSave ? body.save : {}, SG_DEFAULT_SAVE),
      createdAt: now, updatedAt: now,
    };
    commitSgAccount(key, entry);
    return { status: 200, payload: sgAccountPayload(entry, { isNew: true }) };
  }
  if (!hasSave) {
    return { status: 200, payload: sgAccountPayload(existing, { isNew: false }) };
  }
  const candidate = sanitizeSave(body.save, existing.save);
  if (sameSave(candidate, existing.save)) {
    return { status: 200, payload: sgAccountPayload(existing, { isNew: false }) };
  }
  if (body.baseRevision === existing.revision) {
    const entry = {
      ...existing, revision: existing.revision + 1, save: candidate,
      updatedAt: new Date().toISOString(),
    };
    commitSgAccount(key, entry);
    return { status: 200, payload: sgAccountPayload(entry, { isNew: false }) };
  }
  // Revisao velha (ou sem revisao) e save diferente: nao sobrescreve.
  // Devolve o save do servidor pra pessoa escolher qual fica.
  return {
    status: 200,
    payload: sgAccountPayload(existing, {
      isNew: false, conflict: true, error: 'conflict',
      message: 'Esse e-mail ja tem um save mais novo no servidor.',
    }),
  };
}
function processSgSave(key, body) {
  const existing = sgAccounts.get(key);
  if (!existing) {
    if (sgAccounts.size >= SG_ACCOUNT_MAX_ACCOUNTS) {
      return { status: 503, payload: { ok: false, error: 'account_limit', message: 'Muitas contas criadas, tenta de novo depois.' } };
    }
    const now = new Date().toISOString();
    const entry = {
      revision: 1, save: sanitizeSave(body.save, SG_DEFAULT_SAVE),
      createdAt: now, updatedAt: now,
    };
    commitSgAccount(key, entry);
    return { status: 200, payload: sgAccountPayload(entry, { isNew: true }) };
  }
  const candidate = sanitizeSave(body.save, existing.save);
  if (sameSave(candidate, existing.save)) {
    return { status: 200, payload: sgAccountPayload(existing, { isNew: false }) };
  }
  // force:true so quando a pessoa escolheu de proposito ficar com o
  // save deste aparelho, sabendo que apaga o do servidor.
  if (body.force === true || body.baseRevision === existing.revision) {
    const entry = {
      ...existing, revision: existing.revision + 1, save: candidate,
      updatedAt: new Date().toISOString(),
    };
    commitSgAccount(key, entry);
    return { status: 200, payload: sgAccountPayload(entry, { isNew: false }) };
  }
  return {
    status: 409,
    payload: sgAccountPayload(existing, {
      ok: false, isNew: false, conflict: true, error: 'conflict',
      message: 'Esse e-mail ja tem um save mais novo no servidor.',
    }),
  };
}

// Limite basico de pedidos por minuto (por IP e por conta).
const sgRateBuckets = new Map();
function sgRateOk(bucketKey, limit) {
  const now = Date.now();
  const cutoff = now - 60000;
  let hits = sgRateBuckets.get(bucketKey) || [];
  hits = hits.filter((t) => t > cutoff);
  if (hits.length >= limit) {
    sgRateBuckets.set(bucketKey, hits);
    return false;
  }
  hits.push(now);
  sgRateBuckets.set(bucketKey, hits);
  if (sgRateBuckets.size > 5000) {
    for (const [k, v] of sgRateBuckets) {
      if (!v.length || v[v.length - 1] <= cutoff) sgRateBuckets.delete(k);
    }
  }
  return true;
}
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    ...(status === 429 ? { 'Retry-After': '60' } : {}),
  });
  res.end(body);
}
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (status, error, message) => {
      if (settled) return;
      settled = true;
      reject(Object.assign(new Error(message), { status, error }));
    };
    req.setTimeout(10000, () => { fail(408, 'timeout', 'Demorou demais pra mandar os dados.'); req.destroy(); });
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > SG_ACCOUNT_MAX_BODY_BYTES) {
        fail(413, 'body_too_large', 'Dados grandes demais.');
        req.resume(); // esvazia o resto sem guardar
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        fail(400, 'invalid_json', 'Dados nao vieram em JSON valido.');
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        fail(400, 'invalid_body', 'Dados invalidos.');
        return;
      }
      settled = true;
      resolve(parsed);
    });
    req.on('error', () => fail(400, 'invalid_body', 'Nao consegui ler os dados.'));
  });
}
async function handleSgAccount(req, res, kind) {
  const ip = req.socket.remoteAddress || 'sem-ip';
  if (!sgRateOk(`ip:${ip}`, SG_ACCOUNT_RATE_PER_MIN)) {
    sendJson(res, 429, { ok: false, error: 'rate_limited', message: 'Muitos pedidos seguidos, espera um pouco.' });
    req.resume();
    return;
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, err.status || 400, { ok: false, error: err.error || 'invalid_body', message: err.message });
    return;
  }
  const email = normalizeEmail(body.email);
  if (!email) {
    sendJson(res, 400, { ok: false, error: 'invalid_email', message: 'E-mail invalido, confere e tenta de novo.' });
    return;
  }
  const key = accountKey(email);
  if (!sgRateOk(`acct:${key}`, Math.max(1, Math.floor(SG_ACCOUNT_RATE_PER_MIN / 2)))) {
    sendJson(res, 429, { ok: false, error: 'rate_limited', message: 'Muitos pedidos seguidos, espera um pouco.' });
    return;
  }
  if (body.baseRevision !== undefined && body.baseRevision !== null
    && (!Number.isInteger(body.baseRevision) || body.baseRevision < 0)) {
    sendJson(res, 400, { ok: false, error: 'invalid_revision', message: 'Revisao do save invalida.' });
    return;
  }
  const saveInvalid = body.save !== undefined
    && (!body.save || typeof body.save !== 'object' || Array.isArray(body.save));
  if (saveInvalid || (kind === 'save' && body.save === undefined)) {
    sendJson(res, 400, { ok: false, error: 'invalid_save', message: 'Save invalido.' });
    return;
  }
  try {
    const result = kind === 'login' ? processSgLogin(key, body) : processSgSave(key, body);
    sendJson(res, result.status, result.payload);
  } catch (err) {
    console.error(`[sg conta] falha ao gravar conta: ${err.message}`);
    sendJson(res, 500, { ok: false, error: 'storage_error', message: 'Nao consegui salvar agora, tenta de novo.' });
  }
}

// HTTP: pagina de status (hospedagem usa pra saber que ta vivo) +
// conta do SG Vida Louca por e-mail.
const httpServer = http.createServer((req, res) => {
  let pathname = '/';
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { pathname = '/'; }

  if (pathname === '/sg/account/login' || pathname === '/sg/account/save') {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method_not_allowed', message: 'Usa POST aqui.' });
      return;
    }
    handleSgAccount(req, res, pathname.endsWith('/login') ? 'login' : 'save');
    return;
  }

  if (pathname !== '/') {
    sendJson(res, 404, { ok: false, error: 'not_found', message: 'Endereco nao encontrado.' });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, error: 'method_not_allowed', message: 'Usa GET aqui.' });
    return;
  }
  const status = {
    jogo: 'Cidade Zumbi RP',
    servidores: Object.fromEntries(
      ROOMS.map((r) => [r, { jogadores: rooms.get(r).size, limite: MAX_PLAYERS_PER_ROOM }])
    ),
    sgContaEmail: true, // SG Vida Louca: conta so por e-mail, sem senha
  };
  const body = JSON.stringify(status, null, 2);
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(req.method === 'HEAD' ? undefined : body);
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
