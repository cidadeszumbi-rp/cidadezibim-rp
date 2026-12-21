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
  (normal — jogador entra de novo). Dinheiro, nível e casa continuam
  salvos só na partida, igual hoje, até existir conta de jogador.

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
- Conta de jogador com senha de verdade (hoje entra só com nome) e
  salvar dinheiro/nível/casa no servidor.
- Regras no servidor (quem pode prender quem, salário, dono do morro)
  pra ninguém trapacear mexendo no jogo.
- Se muita gente jogar, sair do plano grátis pra não dormir nem lotar.
