# Chamada em conferência: o agente põe uma segunda pessoa na mesma linha

- **Estado:** proposta de desenho. Nada aqui foi construído; nenhum pedido da seção 9 foi decidido.
- **Data:** 2026-12-28
- **Quem propõe:** @webtecnica, em 28/12/2026, na issue #864.
- **Base medida:** `origin/main` em `01f9ae0b` (28/12/2026). O que é **novo** está marcado. O
  comparativo da seção 3 foi lido em 28/12/2026: **[L]** = lido na página citada, **[B]** = só o
  resumo da busca.
- **Frente do roadmap:** "Transferência assistida, em que o agente apresenta o caso antes de passar
  a ligação" ([`ROADMAP.md`](../../ROADMAP.md), tamanho M) — esta é a peça que falta para ela
  existir.

## 1. Problema

O DeskVoice atende a ligação de um para um. Quando a IA não resolve, ela tem **duas** saídas:
continuar com quem ligou ou transferir (`transfer_to_human`) e **sair da linha**. Falta a terceira:
chamar outra pessoa e ficar na mesma linha, apresentando o caso para as duas.

A cena, em uma frase: quem ligou precisa ouvir a pessoa que resolve; hoje a IA transfere e some, e
quem ligou repete a história. O que se pede é a **chamada em conferência** — três pessoas na linha:
quem ligou, a pessoa chamada e o agente.

O que **já existe** serve sem mudança (medido em `origin/main` `01f9ae0b`):

- O contrato `CallTransport` (`apps/voice/src/transport.ts`): a conversa (`call-session.ts`) roda
  sobre qualquer coisa que entregue e receba PCM16 mono 8 kHz em quadros de 20 ms — 320 bytes por
  quadro (`FRAME_BYTES`).
- O servidor AudioSocket (`apps/voice/src/audiosocket.ts`): uma conexão TCP por perna, `UUID` no
  primeiro quadro; a cadência de saída é do processo (20 ms, `setNoDelay`).
- A ligação de saída já sabe originar: `startOutboundCall` (`apps/voice/src/outbound.ts`) chama
  `ari.originate` com contexto `deskvoice-audio`, `AUDIOSOCKET_UUID` e `channelId`, depois de
  `checkOutboundAllowed` (`apps/voice/src/outbound-policy.ts`; regra 14 do `AGENTS.md`).
- Destino já configurado: `agents.transfer_to_e164` (um número por agente,
  `db/migrations/20261110T230000_foundation.sql:101`), lido por `transfer_to_human`.
- Aviso e gravação: `DEFAULT_RECORDING_NOTICE` (`apps/voice/src/session-config.ts`), gravação
  estéreo PCM16 8 kHz (`apps/voice/src/recording.ts`), `CALL_RECORDING_SETTING`, a ferramenta
  `stop_recording`.
- Fala já gravada para avisos fixos: `apps/voice/src/recorded-speech.ts` e
  `apps/voice/assets/…`, gerados por `scripts/<nome>/gerar.sh` (Piper fora do produto, três
  línguas).

O que **não** existe: `git grep -il` em `origin/main` (apps, packages, deploy, install, db) dá
**0 arquivos** para `confbridge`, `meetme` e `conference`. O dialplan
(`deploy/asterisk/extensions.conf`) tem exatamente três contextos — `[from-trunk]`,
`[deskvoice-audio]` e `[deskvoice-transfer]` — e o último é
`Dial(PJSIP/${DESKVOICE_TRANSFER_TO}@${DESKVOICE_TRUNK},45)`.

## 2. Por que não basta o que já existe

| Caminho de hoje | O que resolve | O que não resolve |
|---|---|---|
| `transfer_to_human` (`reason` + `summary`, avisa a equipe no painel e chama `telephony.transfer`) | entrega a ligação a uma pessoa; se ninguém atende, volta (`transfer_returned`) | o agente **sai**; quem ligou não ouve a apresentação do caso; não há três na linha |
| `transfer_to_agent` + `agent_handoff_targets` | outro agente assume o atendimento | idem: um para um |
| Ligação de saída (`startOutboundCall`) | liga para um número, com política de saída | é uma **chamada nova**; não acrescenta ninguém à que está acontecendo |
| URA por teclas (`ivr-session.ts`), caixa postal (`voicemail.ts`) | encaminha e grava recado | não junta gente |
| Canal de reuniões ([`2026-11-23-canal-de-reunioes.md`](2026-11-23-canal-de-reunioes.md)) | o agente em Meet/Teams/Zoom, por link | é reunião de vídeo por link; não é ligação telefônica |
| Ramais SIP (#222) | o telefone interno que falta | não existe ainda; e ramal por si só não é conferência |
| `notify_human` / `create_task` | avisa a equipe durante a chamada | o humano é avisado, mas não entra na linha |

## 3. Como o mercado resolve (lido em 28/12/2026)

| Produto | O que oferece | Custo | Fonte |
|---|---|---|---|
| Twilio Voice Conference | conferência programável; até 250 participantes; PIN de entrada, moderador, gravação, discagem automática [L] | US$ 0,0018 por participante/minuto + tarifa de voz [L] | <https://www.twilio.com/en-us/voice/conference> |
| Asterisk ConfBridge (o Asterisk do DeskVoice: 20.20.1; `app_confbridge.so` Running na instalação viva) | aplicação nativa de conferência (desde o Asterisk 10; substitui o MeetMe); perfis de sala, de usuário e de menu; gravação; taxa de mixagem [L] | incluso no Asterisk (GPLv2), sem cobrança por participante [L] | <https://docs.asterisk.org/Configuration/Applications/Conferencing-Applications/ConfBridge> |
| 3CX V20 (PABX) | "Add participants" com a chamada no ar; usuário interno, contato ou número externo [B] | licença do PABX [B] | <https://www.3cx.com/docs/ad-hoc-audio-conference> |
| Dialpad | three-way call numa chamada ativa; **se cai na caixa postal ou dá ocupado, desliga e volta à chamada inicial**; permite tirar o terceiro e continuar com o primeiro [B] | plano do produto [B] | <https://www.dialpad.com/features/three-way-call> |

Duas lições do mercado entram no desenho e não são detalhe:

1. **Se a pessoa chamada não atende, quem ligou não pode cair** — é o que o Dialpad promete no
   título do seu three-way call.
2. **A conferência nasce no meio da ligação** (ad-hoc), na mesma linha e no mesmo número; não é
   sala agendada — o *conference bridge* do Twilio é outro produto.

O que o DeskVoice não quer do mercado: preço por participante/minuto (contra a regra "Sem recurso
pago, sem telemetria" do `GOVERNANCE.md`) e sala com PIN, que é outra frente.

## 4. O desenho escolhido

**Uma perna a mais no AudioSocket da própria chamada, mixada pelo processo de voz.**

```
               AudioSocket (PCM16 8k, 20 ms)
quem ligou  ──────────────────────────────┐
                                           ▼
quem entra  ──────────────────────────────► apps/voice (mixer novo: conference.ts)
   (perna 2, mesma chamada)                  │  soma os quadros; entrega UM fluxo ao motor
                                             ▼
                                  call-session.ts → VoiceEngine → ferramentas
                                             │
                                  fala do agente ────────► as duas pernas
```

Em palavras:

1. O agente chama a ferramenta **`add_to_conference`** — que só existe no canal telefone
   (`CallTransport.conference?`, método **opcional**, como `sendDtmf?`: o canal que não tem
   telefonia não declara, e a ferramenta se recusa com uma frase clara).
2. O worker origina **uma** perna, pelo mesmo caminho de `startOutboundCall` (`ari.originate`,
   contexto `deskvoice-audio`, `AUDIOSOCKET_UUID` **novo**, não o `callId`), depois de
   `checkOutboundAllowed`. **Sem linha nova em `calls`**: a chamada continua a mesma; o UUID da
   perna fica num mapa em memória do processo (`uuid → callId`) e não vira chamada.
3. Enquanto a perna toca, **quem ligou continua com o agente** — a chamada não vai para silêncio
   nem para "aguarde".
4. Quando a pessoa atende, o worker toca o **aviso de entrada** (áudio fixo nas três línguas,
   como o da caixa postal, `recorded-speech.ts`) e só então os quadros dela entram no mix. O aviso
   diz que é uma chamada com assistente virtual e se está sendo gravada (seção 5).
5. A partir daí: o motor recebe `mix(quem ligou, quem entrou)` e a fala do agente sai para **as
   duas pernas**. Quem ligou ouve quem entrou; quem entrou ouve quem ligou.
6. Se ninguém atender (ocupado, caixa postal, recusa, 30 s de toque), o agente **retoma**: evento
   `conference_failed { reason }` e uma frase curta — a chamada não cai (lição do Dialpad).
7. Se quem entrou desligar, o worker tira a perna do mix, emite
   `conference_ended { reason: "participant_left" }` e a conversa volta a ser de dois (quem ligou +
   agente). Se quem ligou desligar, a perna é encerrada junto.

**Quem mixa, e por que aqui** — três caminhos foram considerados:

| Caminho | O que ganha | O que perde |
|---|---|---|
| **A. Mix no processo de voz — escolhido** | o agente **fica** na linha (é dele o valor); reusa o AudioSocket que já existe; uma perna nova é um socket novo; nenhuma dependência externa | código novo de mixagem (somar int16 com saturação, 2×320 bytes a cada 20 ms) e os cuidados de `clearAudio`/`playedMs` por perna |
| B. `ConfBridge` do Asterisk | menos código; mixagem madura; gravação por `record_conference` | **o agente não consegue participar** — o `AudioSocket` precisa do canal e o `ConfBridge` também; vira conferência entre pessoas, e o agente some: é outra funcionalidade, não esta |
| C. Bridge ARI + externalMedia | o caminho "de biblioteca" | **proibido pela lição medida no dialplan**: "uma bridge de mixing não devolve ao tronco o áudio injetado por um canal externalMedia, só silêncio" |

O desenho A mantém a regra do dialplan ("toda mídia por AudioSocket") e é a mesma forma da spec de
reuniões: *a conversa roda sobre qualquer coisa que entregue e receba PCM16 mono 8 kHz em quadros
de 20 ms*.

### 4.1 O que a IA faz com três na linha

Numa conversa de três, "responder a toda fala" é o defeito, não a função — mesma lição da spec de
reuniões, §4.1. Em conferência a regra é: **o agente fica em silêncio e só fala quando é chamado
pelo nome** (ex.: "Amanda, …"). A fatia 3 mede as duas formas que a spec de reuniões já nomeou — a
instrução "fique em silêncio" (barata, não garantida) e uma porta antes do motor que só abre a vez
quando a transcrição traz o nome (garantida, mais lenta) — e escolhe pela medida.

## 5. Aviso, gravação e privacidade

Quem entra **não pediu** para falar com uma IA e pode não saber que a ligação é gravada.

1. **Aviso falado para quem entra**, antes do mix: um WAV fixo (novo `aviso-da-conferencia`, nas
   três línguas, gerado por um `scripts/…/gerar.sh` no molde do `aviso-da-caixa-postal`) diz que é
   uma chamada com assistente virtual e se a conversa está gravada. Não depende de chave nem de
   provedor (decisão 0018, escolha 1A). A cerca `voice-samples-exist` cobra a amostra.
2. **A gravação continua** (padrão proposto): o `.wav` estéreo segue sendo escrito — um canal com
   quem ligou, o outro com a fala do agente somada à de quem entrou — e o aviso diz isso. Se a
   organização não grava (`CALL_RECORDING_SETTING`), nada muda.
3. **O número de quem entrou** aparece na linha do tempo como os demais telefones; não é texto
   livre.

## 6. Linha do tempo, eventos e configuração

| Peça | Onde entra |
|---|---|
| Setting novo `conference.enabled` (default `false`) | `apps/panel/src/server/settings.ts`; tela em Configurações → Ligações; três línguas (`apps/panel/src/i18n/<locale>/…`) — cerca `ui-text-lives-in-dictionaries` |
| Ferramenta `add_to_conference` | `packages/tools/src/tools/`; entra em `packages/tools/src/load.test.ts` e na lista de `apps/routines/src/cli/create-owner.db.test.ts` (são listas escritas à mão) |
| Capacidade no transporte | `CallTransport.conference?` (`apps/voice/src/transport.ts`) + `ToolContext.telephony` (`packages/tools/src/types.ts`) |
| Eventos | `conference_started { to }`, `conference_failed { reason }`, `conference_ended { reason }` em `CALL_EVENT_KINDS` (`packages/core/src/types.ts:27`) + frases nas três línguas em `apps/panel/src/i18n/<locale>/timeline.ts` |
| Motivo de fim novo (se houver) | cerca `call-end-reasons-have-a-sentence` cobra a frase |
| Recusa de política | `checkOutboundAllowed` antes de originar (cerca `outbound-requires-policy`, regra 14); a recusa fica no evento, não numa chamada nova |
| Número | `toE164` (cerca `phones-are-e164`) |

## 7. As fatias

| # | O que entrega | O que uma pessoa consegue fazer | Fracasso mesmo funcionando |
|---|---|---|---|
| 1 | **Prova do áudio** (sem tela e sem ferramenta): na bancada, uma segunda perna AudioSocket e o mix de dois PCM no worker; medir atraso e CPU | Rodar a bancada e ouvir os dois lados se falando, com o agente ouvindo os dois | O mix "passa" e come um quadro (byte errado) sem ninguém ouvir o áudio |
| 2 | Núcleo: setting, `add_to_conference`, `CallTransport.conference?`, perna originada no worker, aviso de entrada, eventos, i18n, 1 por ligação, política | Na ligação telefônica, pedir "chame a enfermagem" e ouvir o agente apresentar o caso às duas pessoas | Ninguém atende e a ligação cai; ou o agente fala por cima |
| 3 | Conversa em grupo (§4.1): "só fala quando chamado pelo nome", medida em bancada | Com três na linha, o agente só fala quando é chamado | Agente que interrompe a conversa entre as pessoas |
| 4 | Tela: configuração em Configurações → Ligações, frases na linha do tempo, e a gravação com o mix | Operador liga/desliga e vê no histórico quem entrou, quando e como saiu | Evento gravado sem frase legível no painel |

Cada fatia cabe numa revisão de uma sentada. A 1 não depende de decisão nenhuma da seção 9 — é
bancada.

## 8. Fora deste item

- Mais de um convidado por ligação.
- Sala de conferência agendada, com PIN ou número próprio (*conference bridge*).
- Discar por teclado (DTMF) dentro da conferência.
- Ramal (#222) como destino — o desenho aceita quando ele existir.
- Vídeo, compartilhamento de tela, transcrição separada por participante.
- "Conferência pela tela do painel" — depende do painel de supervisão ao vivo (ROADMAP).
- Gravar cada participante num arquivo próprio.

## 9. Pedidos de decisão

### Pedido 1. Decisão: quem pode ser chamado?

**Quem decide:** dono do projeto
**O que está parado esperando:** a fatia 2.

- **A. O destino que já existe (`agents.transfer_to_e164`).** O agente já tem um número de
  transferência; a conferência chama o mesmo. Custo: um só destino por agente.
- **B. Número dito por quem ligou.** Mais poder (chamar quem o cliente pedir). Custo: a IA passa a
  discar para número arbitrário — superfície de trote, de injeção de prompt ("chame este número") e
  de custo; exige `checkOutboundAllowed`, teto por ligação e provavelmente lista própria.
- **C. Ramal (#222).** Só depois de #222.

**Recomendação: A.** Não é "menos ambicioso": é o que faz a conferência caber na política de saída
que já existe e no modelo mental de quem configura ("a mesma pessoa para quem eu transfiro").

### Pedido 2. Decisão: o agente fica na linha ou sai depois de anunciar?

- **A. Fica** (só fala quando chamado pelo nome). Custo: a regra de silêncio (fatia 3) e o custo de
  motor durante a conversa, sob o teto do agente.
- **B. Sai.** Custo: vira transferência para duas pessoas; o ganho de produto é outro e a
  "transferência assistida" do ROADMAP continua sem existir.

**Recomendação: A.**

### Pedido 3. Decisão: quem mixa o áudio?

- **A. O processo de voz** (AudioSocket; seção 4). Custo: mixer novo e os cuidados de barge-in por
  perna.
- **B. `ConfBridge` do Asterisk.** Custo: simples de configurar, mas o agente **não participa**;
  seria conferência sem IA.

**Recomendação: A.**

### Pedido 4. Decisão: a gravação cobre a conferência?

- **A. Sim:** grava o mix (um canal com quem ligou; o outro com agente + convidado) e o aviso diz.
- **B. Não:** ao entrar o convidado a gravação para (a ferramenta `stop_recording` já existe) e o
  aviso diz que dali em diante não é gravado.

**Recomendação: A** — enquanto a organização grava, a gravação é a prova do que foi combinado com
as duas pessoas.

### Pedido 5. Decisão: quantos convidados na primeira entrega?

- **A. Um** (três na linha: quem ligou, convidado, agente). É o caso "chamada em conferência" mais
  comum.
- **B. Até N** (ex.: 2). Custo: mais áudio para mixar e mais casos de fila de fala.

**Recomendação: A.** O mixer já nasce com lista de pernas; crescer é decisão à parte, depois da
medida.

## 10. Não medido

- **Latência e qualidade** do áudio mixado no processo de voz: ninguém ouviu ainda. É a fatia 1.
- **CPU** do processo de voz com 2–3 pernas a 20 ms: não medido; o número sai da bancada.
- **Eco** (viva-voz do outro lado) — vale para qualquer conferência, não só esta.
- **Barge-in com duas entradas**: qual fala corta a do agente, e como `playedMs`/`clearAudio` se
  comportam com pernas diferentes — o código de hoje existe só para uma.
- Se `app_confbridge.so` está carregado numa instalação limpa: medido só na instalação viva
  (Running, Asterisk 20.20.1), não num `docker compose up` novo deste PR.
- O custo real do motor com três na linha: estimativa é o minuto atual; não medido.
