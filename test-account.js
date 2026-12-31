// Teste local da conta do SG Vida Louca (so e-mail, sem senha):
// cliente A cria/salva, cliente B (outro aparelho) entra com o mesmo
// e-mail e restaura, B salva, A com revisao velha recebe conflito sem
// apagar o save novo, A forca de proposito, e-mail invalido e recusado
// e o save sobrevive a reiniciar o servidor (arquivo temporario).
// Rodar: node test-account.js   (ou npm test, que roda tudo)

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

let failures = 0;
function check(label, ok) {
  console.log(`${ok ? 'OK  ' : 'FALHOU'} ${label}`);
  if (!ok) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer(port, dataFile, extraEnv = {}) {
  const env = { ...process.env, PORT: String(port), SG_ACCOUNT_DATA_FILE: dataFile, ...extraEnv };
  delete env.ADMIN_KEY;
  const server = spawn('node', ['server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr.on('data', (d) => process.stderr.write(`[servidor] ${d}`));
  // Espera responder de verdade (o log de contas carregadas sai antes
  // do servidor comecar a escutar, entao stdout nao basta).
  const deadline = Date.now() + 5000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`servidor caiu (${server.exitCode})`);
    try {
      const res = await fetch(`http://localhost:${port}/`);
      if (res.ok) return server;
    } catch { /* ainda subindo */ }
    if (Date.now() > deadline) throw new Error('servidor nao subiu');
    await sleep(50);
  }
}
async function stopServer(server) {
  if (!server || server.exitCode !== null) return;
  server.kill();
  await Promise.race([
    new Promise((r) => server.on('exit', r)),
    sleep(3000).then(() => server.kill('SIGKILL')),
  ]);
}
async function post(port, pathname, body) {
  const res = await fetch(`http://localhost:${port}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* resposta sem JSON */ }
  return { status: res.status, json };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-conta-teste-'));
  const dataFile = path.join(tmpDir, 'contas.json');
  const email = 'fernando.teste@exemplo.com';
  const saveA = {
    name: 'Fernando', money: 500, missionIndex: 2, missionStage: 1,
    outfit: [1, 2, 3, 4], inventory: { lanche: 2, agua: 1, remedio: 0 },
    energy: 80, ownedCars: [3, 7], garageCarVariant: 7, ownedCarHealth: 90,
    campoInventado: 'nao entra',
  };
  const saveB = { ...saveA, money: 900, missionIndex: 3 };
  delete saveB.campoInventado;
  const saveForcado = { ...saveA, money: 50, name: 'Fernando A' };
  delete saveForcado.campoInventado;

  let server = await startServer(18082, dataFile);
  try {
    // Status continua vivo e avisa a conta por e-mail
    const statusRes = await fetch('http://localhost:18082/');
    const status = await statusRes.json();
    check('Status HTTP continua respondendo', statusRes.status === 200 && status.sgContaEmail === true);

    // Cliente A: primeiro login (e-mail com maiuscula e espaco) cria a
    // conta na revisao 1 ja com o save dele
    const aLogin = await post(18082, '/sg/account/login', {
      email: '  Fernando.Teste@EXEMPLO.com ', save: saveA,
    });
    check('A cria conta no login (revisao 1, isNew)',
      aLogin.status === 200 && aLogin.json.ok === true && aLogin.json.isNew === true
      && aLogin.json.revision === 1 && aLogin.json.conflict === false);
    check('Save de A volta limpo (sem campo inventado)',
      aLogin.json.save.money === 500 && aLogin.json.save.name === 'Fernando'
      && !('campoInventado' in aLogin.json.save)
      && JSON.stringify(aLogin.json.save.outfit) === '[1,2,3,4]'
      && aLogin.json.save.inventory.lanche === 2
      && JSON.stringify(aLogin.json.save.ownedCars) === '[3,7]');

    // Cliente B (outro aparelho): mesmo e-mail, sem save, restaura tudo
    const bLogin = await post(18082, '/sg/account/login', { email });
    check('B entra com o mesmo e-mail e restaura o save de A',
      bLogin.status === 200 && bLogin.json.isNew === false && bLogin.json.revision === 1
      && bLogin.json.save.money === 500 && bLogin.json.save.missionIndex === 2);

    // B joga e salva com a revisao certa: vira revisao 2
    const bSave = await post(18082, '/sg/account/save', {
      email, save: saveB, baseRevision: 1,
    });
    check('B salva com a revisao certa (revisao 2)',
      bSave.status === 200 && bSave.json.ok === true && bSave.json.revision === 2
      && bSave.json.save.money === 900);

    // A volta com revisao velha e save diferente no login: conflito,
    // recebe o save do servidor e NAO apaga o progresso de B
    const aStaleLogin = await post(18082, '/sg/account/login', {
      email, save: saveA, baseRevision: 1,
    });
    check('A com revisao velha recebe conflito no login',
      aStaleLogin.status === 200 && aStaleLogin.json.conflict === true
      && aStaleLogin.json.revision === 2 && aStaleLogin.json.save.money === 900);
    const depoisConflito = await post(18082, '/sg/account/login', { email });
    check('Conflito nao sobrescreveu o save do servidor',
      depoisConflito.json.revision === 2 && depoisConflito.json.save.money === 900);

    // A tenta salvar por cima sem force: recusado com conflito (409)
    const aStaleSave = await post(18082, '/sg/account/save', {
      email, save: saveForcado, baseRevision: 1,
    });
    check('Salvar com revisao velha sem force e recusado (409)',
      aStaleSave.status === 409 && aStaleSave.json.ok === false
      && aStaleSave.json.conflict === true && aStaleSave.json.save.money === 900);

    // A escolhe de proposito ficar com o save deste aparelho: force
    const aForce = await post(18082, '/sg/account/save', {
      email, save: saveForcado, baseRevision: 1, force: true,
    });
    check('A forca de proposito e o save dele fica (revisao 3)',
      aForce.status === 200 && aForce.json.ok === true && aForce.json.revision === 3
      && aForce.json.save.money === 50 && aForce.json.save.name === 'Fernando A');

    // Login com save igual ao do servidor nao e conflito, mesmo velho
    const igual = await post(18082, '/sg/account/login', {
      email, save: saveForcado, baseRevision: 1,
    });
    check('Save igual ao do servidor nao vira conflito',
      igual.status === 200 && igual.json.conflict === false && igual.json.revision === 3);

    // Login com revisao certa e save novo atualiza (revisao 4)
    const aLoginUpdate = await post(18082, '/sg/account/login', {
      email, save: { ...saveForcado, money: 60 }, baseRevision: 3,
    });
    check('Login com revisao certa e save novo atualiza (revisao 4)',
      aLoginUpdate.status === 200 && aLoginUpdate.json.conflict === false
      && aLoginUpdate.json.revision === 4 && aLoginUpdate.json.save.money === 60);

    // E-mail invalido: recusado no login e no save
    for (const bad of ['', 'sem-arroba', 'a@b', 'a b@exemplo.com', '@exemplo.com', 'a@@exemplo.com', 123]) {
      const r = await post(18082, '/sg/account/login', { email: bad });
      check(`E-mail invalido recusado: ${JSON.stringify(bad)}`,
        r.status === 400 && r.json.ok === false && r.json.error === 'invalid_email');
    }
    const badSave = await post(18082, '/sg/account/save', { email: 'x', save: saveA });
    check('Save com e-mail invalido recusado',
      badSave.status === 400 && badSave.json.error === 'invalid_email');

    // Corpo quebrado / grande demais / save invalido
    const broken = await post(18082, '/sg/account/login', '{quebrado');
    check('JSON quebrado recusado', broken.status === 400 && broken.json.error === 'invalid_json');
    const huge = await post(18082, '/sg/account/login', {
      email, save: { name: 'x'.repeat(20000) },
    });
    check('Corpo grande demais recusado (413)', huge.status === 413);
    const noSave = await post(18082, '/sg/account/save', { email });
    check('Save sem o campo save recusado',
      noSave.status === 400 && noSave.json.error === 'invalid_save');

    // Conta nova sem save nasce com o padrao, revisao 1
    const nova = await post(18082, '/sg/account/login', { email: 'outra@exemplo.com' });
    check('Conta nova sem save nasce com padrao (revisao 1)',
      nova.status === 200 && nova.json.isNew === true && nova.json.revision === 1
      && nova.json.save.money === 0 && nova.json.save.energy === 100
      && JSON.stringify(nova.json.save.outfit) === '[0,0,0,0]');

    // Save torto e limpo: ninguem vira [ADM] pelo nome, numero fora da
    // faixa e cortado, outfit fica com 4 e carro repetido sai
    const torto = await post(18082, '/sg/account/login', {
      email: 'torto@exemplo.com',
      save: {
        name: '[ADM] Ze', money: -50, missionIndex: 999999,
        outfit: [1, 2, 3, 4, 5, 6], inventory: { lanche: -1, agua: 999999 },
        energy: 'muita', ownedCars: [3, 3, 7], ownedCarHealth: { 3: 50 },
      },
    });
    check('Save torto e sanitizado',
      torto.status === 200 && torto.json.save.name === 'Ze'
      && torto.json.save.money === 0 && torto.json.save.missionIndex === 10000
      && JSON.stringify(torto.json.save.outfit) === '[1,2,3,4]'
      && torto.json.save.inventory.lanche === 0
      && torto.json.save.inventory.agua === 9999
      && torto.json.save.energy === 100
      && JSON.stringify(torto.json.save.ownedCars) === '[3,7]'
      && torto.json.save.ownedCarHealth['3'] === 50);

    // No arquivo nao vai e-mail em texto puro, so o sha256 dele
    const fileText = fs.readFileSync(dataFile, 'utf8');
    const hash = crypto.createHash('sha256').update(email).digest('hex');
    check('Arquivo guarda sha256 do e-mail, nao o e-mail puro',
      fileText.includes(hash) && !fileText.toLowerCase().includes(email));
  } finally {
    await stopServer(server);
    server = null;
  }

  // Reinicia o servidor com o mesmo arquivo: a conta continua la
  server = await startServer(18083, dataFile);
  try {
    const restored = await post(18083, '/sg/account/login', { email });
    check('Depois de reiniciar, login restaura revisao 4 e o save',
      restored.status === 200 && restored.json.isNew === false
      && restored.json.revision === 4 && restored.json.save.money === 60
      && restored.json.save.name === 'Fernando A');
  } finally {
    await stopServer(server);
    server = null;
  }

  // Limite de pedidos: com teto baixo no teste, o 3o login seguido na
  // mesma conta (limite por conta = metade do teto) recebe 429
  server = await startServer(18084, dataFile, { SG_ACCOUNT_RATE_PER_MIN: '4' });
  try {
    const r1 = await post(18084, '/sg/account/login', { email });
    const r2 = await post(18084, '/sg/account/login', { email });
    const r3 = await post(18084, '/sg/account/login', { email });
    check('Pedido demais seguido recebe 429',
      r1.status === 200 && r2.status === 200
      && r3.status === 429 && r3.json.error === 'rate_limited');
  } finally {
    await stopServer(server);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(failures === 0 ? '\nTODOS OS TESTES DE CONTA PASSARAM' : `\n${failures} TESTE(S) DE CONTA FALHARAM`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((err) => { console.error('Erro no teste de conta:', err.message); process.exit(1); });
