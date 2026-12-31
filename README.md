# Servidor online — Cidade Zumbi RP

Servidor leve em Node que liga os jogadores de verdade: dois servidores
(salas `servidor1` e `servidor2`, um pra cada mapa), entrada com nome,
posição do boneco, roupa/cor, trabalho escolhido (polícia, gangue,
hospital etc.), chat e lista de quem tá online. O Fernando, dono do
jogo, entra como **ADM** com uma chave secreta só dele (ver abaixo) e
aparece pra todo mundo como `[ADM] Fernando`.

Nada aqui foi publicado. A conta de hospedagem é do Fernando, com o
login dele — senha nunca vai no chat.

## Rodar no computador (teste local)

Precisa do Node instalado (versão 18 ou mais nova).

```
npm install
npm start
```

O servidor sobe na porta 8080 (ou na porta da variável `PORT`).
Abrindo `http://localhost:8080` no navegador, aparece quantos jogadores
tem em cada servidor.

Pra testar sozinho, sem o jogo:

```
npm test
```

Isso sobe o servidor, conecta clientes de teste, troca posição e chat
entre eles, confere que os dois servidores ficam separados e testa o
ADM: chave certa vira ADM, sem chave (ou com chave errada) não vira,
ADM expulsa e manda aviso, jogador comum tentando recebe recusa.
Depois roda o `test-account.js`, da conta do SG Vida Louca por e-mail
(só ela: `npm run test:account`).

## Hospedar grátis no Render (primeira opção)

1. Fernando cria/entrar na conta dele em render.com (login dele, na
   tela segura — sem passar senha pra ninguém).
2. No Render: **New → Web Service** e conectar a pasta deste servidor
   (pelo GitHub ou enviando os arquivos, do jeito que o Render pedir).
3. Configuração: runtime **Node**, plano **Free**,
   build `npm install`, start `npm start`.
   O arquivo `render.yaml` já traz isso pronto.
4. O Render entrega um endereço tipo
   `https://cidade-zumbi-servidor.onrender.com`.
   O jogo conecta no mesmo endereço trocando `https` por `wss`:
   `wss://cidade-zumbi-servidor.onrender.com`.
5. Com esse endereço na mão, a gente liga o botão de servidor no jogo.

## O ADM (dono do servidor) e a chave secreta

Quando o Fernando entrar no jogo online com a chave de ADM, ele vira o
dono reconhecido nos dois servidores: o nome dele aparece como
**`[ADM] Fernando`** na lista de jogadores e no chat, e só ele pode:

- **Expulsar** um jogador da sala;
- **Mandar aviso** pra sala toda de uma vez;
- **Listar** quem tá online na sala.

Jogador comum que tentar usar comando de ADM recebe recusa. Ninguém
finge ser ADM escrevendo `[ADM]` no nome — o selo só vem da chave.

### Como o Fernando cria a chave (sem mandar no chat)

A chave **não fica escrita no código** e **nunca vai no chat**. Ela fica
guardada só no painel do Render, numa configuração chamada `ADMIN_KEY`:

1. No painel do Render, abrir o serviço `cidade-zumbi-servidor`.
2. Abrir a aba **Environment** (ambiente).
3. Clicar em **Add Environment Variable** (adicionar variável).
4. Em **Key** (nome), escrever exatamente: `ADMIN_KEY`
5. Em **Value** (valor), o Fernando inventa uma senha forte só dele
   (uma frase longa que só ele sabe) e digita direto lá. **Não mandar
   esse valor no chat, não passar pra ninguém.**
6. Salvar. O Render reinicia o servidor já com a chave valendo.

Depois disso, quando o jogo tiver o campo de chave de ADM na entrada, o
Fernando digita a mesma chave lá e entra como `[ADM] Fernando`. Quem
não sabe a chave entra como jogador comum. Se um dia a chave vazar, é
só trocar o valor no painel do Render que a antiga para de valer.

Enquanto a `ADMIN_KEY` não for criada no Render, **ninguém vira ADM** —
nem o Fernando. É a proteção funcionando.

### Limites do plano grátis (papo reto)

- **Dorme sem uso:** se ninguém entrar por um tempo, o servidor
  "dorme". O primeiro jogador que entrar espera ele acordar
  (pode demorar quase um minuto). Depois fica rápido.
- Tem limite de horas grátis por mês; pra teste e começo, aguenta.
- Sem banco de dados: fechou o servidor, some quem tava online
  (normal — jogador entra de novo). A conta do SG Vida Louca por
  e-mail salva num arquivo (ver a seção dela no fim) — sem volume
  persistente na hospedagem, esse arquivo some ao republicar.

## Formato das mensagens (pro jogo usar)

Tudo é JSON pelo WebSocket. Cliente → servidor:

| Mensagem | O que faz |
|---|---|
| `{type:"join", room:"servidor1", name:"Fernando", job:"policia", color:"#2244ff", outfit:"farda"}` | Entra no servidor 1 ou 2 (`servidor1`/`servidor2`) com nome, trabalho e roupa/cor do boneco |
| `{type:"join", ..., adminKey:"chave-secreta"}` | Só o dono: entrando com a chave certa, vira ADM (`role:"adm"`, nome `[ADM] Fernando`) |
| `{type:"state", x, y, z, rot, anim}` | Posição, rotação e animação do boneco (mandar umas 10–20x por segundo) |
| `{type:"look", color, outfit, job}` | Trocou roupa/cor ou trabalho |
| `{type:"chat", text:"oi"}` | Fala no chat da sala |
| `{type:"admin", action:"kick", targetId:123, reason:"..."}` | ADM expulsa um jogador da sala |
| `{type:"admin", action:"announce", text:"aviso"}` | ADM manda aviso pra sala toda |
| `{type:"admin", action:"list"}` | ADM pede a lista de quem tá online na sala |
| `{type:"ping"}` | Confere se a conexão tá viva |

Servidor → cliente:

| Mensagem | O que significa |
|---|---|
| `{type:"welcome", id, room, role, displayName, players:[...]}` | Entrou: teu número, teu papel (`adm` ou `jogador`), teu nome com selo e quem já tá na sala |
| `{type:"playerJoin", player:{...}}` | Alguém entrou na tua sala (jogador traz `role` e `displayName`) |
| `{type:"playerState", id, x, y, z, rot, anim}` | Outro jogador se mexeu |
| `{type:"playerLook", id, color, outfit, job}` | Outro jogador trocou roupa/trabalho |
| `{type:"chat", id, name, playerName, role, text}` | Alguém falou no chat (`name` já vem com `[ADM]` se for o dono) |
| `{type:"announce", id, name, role:"adm", text}` | Aviso do ADM pra sala toda |
| `{type:"playerList", room, players:[...]}` | Resposta do comando de listar (só pro ADM) |
| `{type:"kicked", reason, by}` | Você foi expulso pelo ADM |
| `{type:"playerLeave", id, reason?}` | Alguém saiu (`reason:"expulso"` quando foi expulso) |
| `{type:"error", code, message}` | Ex.: servidor cheio, ou `sem_permissao` pra quem não é ADM |
| `{type:"pong"}` | Resposta do ping |

Trabalhos aceitos: `civil`, `policia`, `exercito`, `hospital`,
`bombeiro`, `gangue`, `lixeiro`, `onibus`, `lenhador`, `minerador`,
`fazenda`. Limite: 30 jogadores por servidor.

## O que falta pra produção (depois do teste)

- Ligar o jogo neste servidor (botão Servidor 1 / Servidor 2, criar
  personagem, ver os outros bonecos andando na cidade, campo da chave
  de ADM na entrada e botões de expulsar/aviso pro Fernando).
- Publicar a conta do SG Vida Louca por e-mail (sem senha, escolha do
  Fernando) só com aprovação dele, com volume persistente — ver a
  seção dela no fim. Conta com senha não é o plano dele.
- Regras no servidor (quem pode prender quem, salário, dono do morro)
  pra ninguém trapacear mexendo no jogo.
- Se muita gente jogar, sair do plano grátis pra não dormir nem lotar.

## SG Vida Louca: sala com código (2026-12-28, ainda não publicado)
Além de `servidor1`/`servidor2`, o servidor aceita sala `sg-XXXXXX`
(4 a 8 letras/números maiúsculos), criada na hora e apagada quando
esvazia (máx. 200 salas, 30 jogadores por sala). É a sala com código
do SG Vida Louca: um cria, passa o código pro amigo, os dois se veem
andando. O código só aparece pra quem entrou na sala. **Ainda não foi
publicado no Railway** — lá segue o código antigo até o Fernando
aprovar atualizar.

## SG Vida Louca: conta só por e-mail, sem senha (ainda não publicado)

O Fernando escolheu conta **só com e-mail, sem senha**: a pessoa digita
o e-mail, entra, e o progresso volta em qualquer celular com o mesmo
e-mail. **Nada disso foi publicado** — só entra no ar quando o Fernando
aprovar atualizar o servidor, e a conta só funciona no jogo depois que
o jogo for ligado nesses endereços.

### Limite de segurança (papo reto)

Sem senha, **quem souber o e-mail de alguém consegue entrar na conta
dela e trocar o save**. Não tem como impedir isso sem senha ou código
de confirmação — foi a escolha pra ser simples. Por isso aqui só vai
progresso de jogo (nome, dinheiro do jogo, missão, roupa, itens,
carros), nunca nada sensível. O e-mail não fica gravado em texto puro:
o arquivo guarda só o `sha256` do e-mail (minúsculo, sem espaço nas
pontas), mas isso não é cofre — quem já sabe o e-mail entra do mesmo
jeito.

### Endereços (JSON, sempre POST)

`POST /sg/account/login` — entrar / criar conta:

```json
{"email": "pessoa@exemplo.com", "save": {...}, "baseRevision": 3}
```

- `save` e `baseRevision` são opcionais no login.
- E-mail novo: cria a conta na **revisão 1** (com o `save` mandado, ou
  com o save padrão) e responde `{"ok":true,"isNew":true,"conflict":false,"revision":1,"save":{...}}`.
- E-mail que já existe, sem `save`: devolve o save guardado e a revisão.
- Com `save` e `baseRevision` igual à revisão do servidor: atualiza e
  a revisão sobe 1.
- Com `save` diferente e revisão velha (ou sem revisão): **não
  sobrescreve**. Responde `conflict:true` com o save e a revisão do
  servidor, pro jogo perguntar qual save a pessoa quer manter.

`POST /sg/account/save` — salvar o progresso:

```json
{"email": "pessoa@exemplo.com", "save": {...}, "baseRevision": 3}
```

- Só salva se `baseRevision` for a revisão atual do servidor; salvando,
  a revisão sobe 1 e a resposta traz a revisão nova (o jogo guarda ela
  pro próximo save).
- Revisão velha: recusa com **409** e `conflict:true` + save do
  servidor, sem apagar nada.
- `force:true` salva por cima mesmo com revisão velha. Só mandar isso
  quando a pessoa escolheu de propósito ficar com o save deste
  aparelho, sabendo que apaga o do servidor.
- E-mail ainda sem conta: cria na revisão 1 com esse save.
- Save igual ao que já está no servidor não sobe revisão nem dá conflito.

O `save` só aceita estes campos (o resto é descartado, valores são
limitados a faixas sãs, campo que não veio mantém o valor guardado):
`name`, `money`, `missionIndex`, `missionStage`, `outfit` (4 itens),
`inventory` (`lanche`, `agua`, `remedio`), `energy`, `ownedCars`,
`garageCarVariant` e `ownedCarHealth`. E-mail inválido responde 400
`invalid_email`. Corpo máximo de 16 KB e limite básico de pedidos por
minuto por IP/conta (429 `rate_limited`) seguram abuso simples.

### Onde as contas ficam guardadas (cuidado ao publicar)

As contas ficam num arquivo JSON, escrito de forma atômica (temporário
+ rename, pra não estragar se cair no meio). O caminho vem da variável
de ambiente **`SG_ACCOUNT_DATA_FILE`**; sem ela, é `./sg-accounts.json`
ao lado do `server.js`.

**Na hospedagem (Railway/Render), o disco comum é apagado quando o
serviço reinicia ou republica.** Pra conta não sumir, antes de publicar
precisa de **volume persistente** montado no serviço e a variável
`SG_ACCOUNT_DATA_FILE` apontando pra dentro dele (ex.:
`/data/sg-accounts.json`). Sem volume, funciona até o próximo reinício
e depois todo mundo "perde" a conta — não publicar assim sem avisar o
Fernando e ele aprovar sabendo disso. O arquivo de contas nunca vai pro
GitHub (já está no `.gitignore`).
