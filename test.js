// Teste local: sobe o servidor, conecta clientes de teste e confere
// entrada, lista de jogadores, posicao, chat, salas separadas e o ADM
// (chave certa vira ADM, sem chave nao vira, expulsar, aviso e recusa
// pra jogador comum). A chave do teste e sorteada na hora, nunca fixa.
// Rodar: npm test

const { spawn } = require('child_process');
const crypto = require('crypto');
const WebSocket = require('ws');

let failures = 0;
function check(label, ok) {
  console.log(`${ok ? 'OK  ' : 'FALHOU'} ${label}`);
  if (!ok) failures++;
}
function connect(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}`);
    const inbox = [];
    const waiters = [];
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      inbox.push(msg);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].match(msg)) { waiters[i].resolve(msg); waiters.splice(i, 1); }
      }
    });
    ws.waitFor = (match, timeoutMs = 3000) => new Promise((res, rej) => {
      const found = inbox.find(match);
      if (found) return res(found);
      const timer = setTimeout(() => rej(new Error('timeout esperando mensagem')), timeoutMs);
      waiters.push({ match, resolve: (m) => { clearTimeout(timer); res(m); } });
    });
    ws.sendJson = (obj) => ws.send(JSON.stringify(obj));
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer(port, extraEnv) {
  const env = { ...process.env, PORT: String(port), ...extraEnv };
  if (!('ADMIN_KEY' in extraEnv)) delete env.ADMIN_KEY;
  const server = spawn('node', ['server.js'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve) => server.stdout.on('data', () => resolve(server)));
}

async function main() {
  const adminKey = crypto.randomUUID(); // chave so deste teste, sorteada
  const server = await startServer(18080, { ADMIN_KEY: adminKey });
  try {
    // Fernando entra no servidor 1 com a chave certa: vira ADM
    const a = await connect(18080);
    a.sendJson({ type: 'join', room: 'servidor1', name: 'Fernando', job: 'policia', color: '#2244ff', outfit: 'farda', adminKey });
    const welcomeA = await a.waitFor((m) => m.type === 'welcome');
    check('Fernando entra no servidor1 e recebe welcome', welcomeA.room === 'servidor1' && welcomeA.players.length === 0);
    check('Com a chave certa, Fernando e ADM', welcomeA.role === 'adm' && welcomeA.displayName === '[ADM] Fernando');

    // Outro jogador entra sem chave: jogador comum, e ve o selo do ADM
    const b = await connect(18080);
    b.sendJson({ type: 'join', room: 'servidor1', name: 'Ze', job: 'gangue', color: '#ff7a1a', outfit: 'laranja' });
    const welcomeB = await b.waitFor((m) => m.type === 'welcome');
    check('Sem chave, Ze e jogador comum', welcomeB.role === 'jogador' && welcomeB.displayName === 'Ze');
    check('Ze ve o Fernando como [ADM] na lista', welcomeB.players.length === 1
      && welcomeB.players[0].name === 'Fernando' && welcomeB.players[0].role === 'adm'
      && welcomeB.players[0].displayName === '[ADM] Fernando' && welcomeB.players[0].job === 'policia');
    const joinSeen = await a.waitFor((m) => m.type === 'playerJoin' && m.player.name === 'Ze');
    check('Fernando ve o Ze entrar como jogador', joinSeen.player.job === 'gangue' && joinSeen.player.role === 'jogador');

    // Posicao: Fernando anda, Ze recebe
    a.sendJson({ type: 'state', x: 10, y: 0, z: -5, rot: 1.57, anim: 'correndo' });
    const state = await b.waitFor((m) => m.type === 'playerState');
    check('Posicao/animacao chega no outro jogador', state.x === 10 && state.z === -5 && state.anim === 'correndo');

    // Chat do ADM chega com selo; chat comum chega normal
    a.sendJson({ type: 'chat', text: 'sou o dono da cidade' });
    const chatAdm = await b.waitFor((m) => m.type === 'chat' && m.text === 'sou o dono da cidade');
    check('Chat do ADM chega como [ADM] Fernando', chatAdm.name === '[ADM] Fernando' && chatAdm.role === 'adm');
    b.sendJson({ type: 'chat', text: 'oi Fernando' });
    const chatA = await a.waitFor((m) => m.type === 'chat' && m.text === 'oi Fernando');
    check('Chat comum chega no outro jogador', chatA.name === 'Ze' && chatA.role === 'jogador');

    // Jogador comum tentando expulsar o ADM: recusa
    b.sendJson({ type: 'admin', action: 'kick', targetId: welcomeA.id });
    const refusal = await b.waitFor((m) => m.type === 'error' && m.code === 'sem_permissao');
    check('Jogador comum nao consegue expulsar (recusa)', refusal.message.includes('ADM'));

    // ADM lista os jogadores da sala
    await sleep(350); // respeita o intervalo minimo entre comandos
    a.sendJson({ type: 'admin', action: 'list' });
    const list = await a.waitFor((m) => m.type === 'playerList');
    check('ADM lista os jogadores com papel', list.players.length === 2
      && list.players.some((p) => p.displayName === '[ADM] Fernando' && p.role === 'adm')
      && list.players.some((p) => p.name === 'Ze' && p.role === 'jogador'));

    // ADM manda aviso pra sala toda (os dois recebem)
    await sleep(350);
    a.sendJson({ type: 'admin', action: 'announce', text: 'Evento na praca em 5 minutos' });
    const announceB = await b.waitFor((m) => m.type === 'announce');
    const announceA = await a.waitFor((m) => m.type === 'announce');
    check('Aviso do ADM chega pra sala toda', announceB.text === 'Evento na praca em 5 minutos'
      && announceB.name === '[ADM] Fernando' && announceA.text === announceB.text);

    // Sala separada: Maria entra no servidor 2 com chave ERRADA: nao vira ADM
    const c = await connect(18080);
    c.sendJson({ type: 'join', room: 'servidor2', name: 'Maria', job: 'hospital', adminKey: crypto.randomUUID() });
    const welcomeC = await c.waitFor((m) => m.type === 'welcome');
    check('Servidor2 separado: Maria entra sozinha', welcomeC.room === 'servidor2' && welcomeC.players.length === 0);
    check('Chave errada nao vira ADM', welcomeC.role === 'jogador' && welcomeC.displayName === 'Maria');
    await sleep(450); // respeita o intervalo minimo do chat
    a.sendJson({ type: 'chat', text: 'so pro servidor1' });
    await sleep(600);
    let leaked = false;
    try { await c.waitFor((m) => m.type === 'chat', 300); leaked = true; } catch { /* esperado */ }
    check('Chat do servidor1 nao vaza pro servidor2', !leaked);

    // Fernando tambem e ADM no servidor 2 com a mesma chave
    const d = await connect(18080);
    d.sendJson({ type: 'join', room: 'servidor2', name: 'Fernando', job: 'civil', adminKey });
    const welcomeD = await d.waitFor((m) => m.type === 'welcome');
    check('ADM vale tambem no servidor2', welcomeD.role === 'adm' && welcomeD.displayName === '[ADM] Fernando'
      && welcomeD.players.length === 1 && welcomeD.players[0].name === 'Maria');
    const joinAdmSeen = await c.waitFor((m) => m.type === 'playerJoin' && m.player.role === 'adm');
    check('Maria ve o [ADM] Fernando entrar no servidor2', joinAdmSeen.player.displayName === '[ADM] Fernando');
    d.close();
    const leaveD = await c.waitFor((m) => m.type === 'playerLeave' && m.id === welcomeD.id);
    check('Saida do ADM e avisada', leaveD.id === welcomeD.id);

    // Microfone: sinalizacao de voz e repassada (mic ligado + oferta)
    check('Welcome avisa que o servidor repassa voz', welcomeA.voice === true);
    b.sendJson({ type: 'voice', to: 0, data: { k: 'mic', on: 1, to: 0 } });
    const micSeen = await a.waitFor((m) => m.type === 'voice' && m.data.k === 'mic');
    check('Presenca do microfone chega no outro jogador', micSeen.id === welcomeB.id && micSeen.data.on === 1);
    await sleep(60);
    b.sendJson({ type: 'voice', to: welcomeA.id, data: { k: 'offer', d: 'v=0 fake-sdp', to: welcomeA.id } });
    const offerSeen = await a.waitFor((m) => m.type === 'voice' && m.data.k === 'offer');
    check('Oferta de voz vai so pro jogador certo', offerSeen.id === welcomeB.id && offerSeen.data.d === 'v=0 fake-sdp');

    // Mudar a hora: jogador comum nao consegue, ADM consegue
    await sleep(60);
    b.sendJson({ type: 'voice', to: 0, data: { k: 'hora', h: 21, to: 0 } });
    await sleep(400);
    let horaVazou = false;
    try { await a.waitFor((m) => m.type === 'voice' && m.data.k === 'hora', 300); horaVazou = true; } catch { /* esperado */ }
    check('Jogador comum NAO muda a hora da cidade', !horaVazou);
    a.sendJson({ type: 'voice', to: 0, data: { k: 'hora', h: 21, to: 0 } });
    const horaSeen = await b.waitFor((m) => m.type === 'voice' && m.data.k === 'hora');
    check('ADM muda a hora pra sala toda', horaSeen.id === welcomeA.id && horaSeen.data.h === 21);

    // ADM expulsa o Ze do servidor 1
    await sleep(350);
    a.sendJson({ type: 'admin', action: 'kick', targetId: welcomeB.id, reason: 'Baguncou a cidade' });
    const kicked = await b.waitFor((m) => m.type === 'kicked');
    check('ADM expulsa jogador de teste', kicked.reason === 'Baguncou a cidade' && kicked.by === '[ADM] Fernando');
    const leaveB = await a.waitFor((m) => m.type === 'playerLeave' && m.id === welcomeB.id);
    check('Sala e avisada da expulsao', leaveB.reason === 'expulso');

    a.close(); c.close();
  } finally {
    server.kill();
  }

  // Sem ADMIN_KEY configurada, ninguem vira ADM (nem mandando chave)
  const server2 = await startServer(18081, {});
  try {
    const e = await connect(18081);
    e.sendJson({ type: 'join', room: 'servidor1', name: 'Fernando', job: 'civil', adminKey: crypto.randomUUID() });
    const welcomeE = await e.waitFor((m) => m.type === 'welcome');
    check('Sem ADMIN_KEY no servidor, ninguem vira ADM', welcomeE.role === 'jogador' && welcomeE.displayName === 'Fernando');
    e.sendJson({ type: 'admin', action: 'announce', text: 'tentando' });
    const refusal2 = await e.waitFor((m) => m.type === 'error' && m.code === 'sem_permissao');
    check('Sem ser ADM, aviso e recusado', refusal2.message.includes('ADM'));
    e.close();
  } finally {
    server2.kill();
  }

  console.log(failures === 0 ? '\nTODOS OS TESTES PASSARAM' : `\n${failures} TESTE(S) FALHARAM`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((err) => { console.error('Erro no teste:', err.message); process.exit(1); });
