# 0025: A escrita na agenda do CRM leva contexto, guarda o recibo e resolve o incerto por consulta

- **Estado:** aceita em 2026-12-29, com uma condição: a escrita incerta precisa sobreviver à queda do processo
  e ser retomada sozinha, por consulta. O item 11 a cumpre.
- **Data:** 2026-12-29
- **Quem decidiu:** desenho da integração entre os dois produtos; aceite do dono do projeto.
- **Atualiza:** [`0022`](0022-conector-com-o-deskcomm-pelo-mcp.md)

## Contexto

Quando a resposta de uma marcação se perde, o DeskVoice não sabia dizer se o compromisso existe. Na
remarcação, ele lia a agenda; na marcação, a equipe conferia à mão. E nada ligava os dois lados: o
`tool_result` não gravava nem a chave, nem o id do compromisso, nem o `X-Request-Id` do CRM.

O DeskLabs Protocol 0.1 (experimental) define o que falta sobre o MCP que os dois já falam: um contexto no
pedido, um recibo na resposta e uma consulta do recibo pela chave.

## Decisão

1. **O contexto vai em `params._meta`, e só nas escritas.** Correlação = id da ligação, `hop` 0, o agente
   que está na linha e a mesma chave do cabeçalho `Idempotency-Key`. Em `_meta` porque o CRM anterior ao
   protocolo o ignora, e recusaria um argumento novo.
2. **O id da instalação é calculado da chave da instalação** (`installationIdOf`, um HMAC em forma de
   UUIDv8). Não pede tabela, migration nem passo de quem opera, e sobrevive a atualização e a restauração
   com a configuração. Duas cópias da mesma instalação têm o mesmo id, e trocar a chave troca o id.
3. **O rastro vai ao `tool_result`, no sucesso e na falha** (`trace`): chave, `X-Request-Id`, compromisso,
   recibo e quem provou o desfecho. O operador o vê na linha do tempo; o modelo não. Do recibo só entram
   identificadores e estados, conferidos com Zod, e nunca texto do CRM. No apagamento a pedido do titular
   ele sai, porque pelo compromisso se chega à pessoa no CRM.
4. **Escrita incerta pergunta antes de concluir.** `desklabs_get_receipt` com a chave: `applied` é sucesso;
   `not_applied` num estado terminal é recusa. Todo o resto (`unknown`, recibo de outra operação, resposta
   fora da forma, ferramenta que não existe, erro) segue pelo caminho da 0022, e nunca vira negativa.
   **O recibo vale mais que o corpo da resposta:** um corpo de sucesso com recibo que não diz `applied` não é
   sucesso, e o cliente consulta. **A repetição só é reenviada se houver base para crer que o CRM honra a
   chave.** Com um CRM que já falou o protocolo, quem diz é o manifesto dele, pedido só na repetição; se ele
   não declara `honored: true` para a ferramenta, o cliente consulta o recibo e não reenvia. Sem manifesto que
   se leia, vale o que se sabe das versões, como antes: a marcação já honrava a chave na 1.127.0, e a
   remarcação honra desde a 1.128.0.
5. **A ausência do recibo só vira recusa com duas condições:** o CRM declara `absence_is_proof: true` e já
   tinha respondido, com `X-Request-Id` ou recibo, a toda tentativa da escrita. A ausência prova o instante da consulta. Uma escrita que
   ficou sem resposta pode estar a caminho e gravar depois dele. Nesse caso, a repetição mantém a chave.
   A mesma regra vale para a **recusa de uma repetição**: com uma tentativa anterior sem resposta, o recibo
   `not_applied` que vem na recusa não basta, e o cliente consulta o recibo guardado. Sem ele, a fala é "a
   equipe confere", mesmo que o horário seja de outra pessoa: custa uma conferência, e o erro contrário
   deixaria a pessoa com dois compromissos.
   O mesmo vale para o CRM que recusa **antes de haver recibo** e manda só o erro do protocolo com
   `not_applied` (papel sem alcance, limite de chamadas, pedido inválido): é recusa, sem consulta, salvo com
   uma tentativa anterior sem resposta. Um recibo na mesma resposta vale mais que o erro.
6. **A consulta tem 2 s, e a escrita os deixa guardados só com um CRM que já falou o protocolo.** A consulta
   é uma sessão MCP (três pedidos) e uma leitura por chave. Uma marcação usa de três a seis sessões dentro
   dos 10 s da operação, o que dá de 1,7 a 3,3 s para cada: 2 s é a parte de uma. O número é proposta, a
   confirmar com a latência medida. Com pouco prazo, a escrita guarda no máximo a metade do que resta. Com
   um CRM antigo, ou na primeira escrita depois de o processo subir, ela fica com o prazo inteiro, como
   antes: cortá-la cedo sem ter a quem perguntar só criaria incerteza.
7. **`idempotency_conflict` é incerto, e o desfecho que vem com ele, no recibo ou no erro, é ignorado.** Cada
   operação tem a própria chave e repete o mesmo corpo: se o CRM diz que a chave já foi usada, foi por uma
   entrega anterior, que pode ter gravado.
8. **O que falha antes da escrita não desfaz a dúvida da escrita anterior.** Se a leitura do tipo ou do
   contato falha e a mesma ferramenta já tem uma marcação incerta para aquele horário, na mesma ligação, o
   resultado é incerto, com a chave dela no rastro.
9. **A marcação do dia e da hora ditos, provada só pelo recibo, é dita como "a equipe ainda confirma".** O
    recibo informa se falta aprovação (`approval`), e não se a agenda externa já tinha sido lida, que é o outro
    motivo dessa fala. Consulta de outro horário, de outro atendimento ou de outro profissional, na mesma
    ligação, não supre o que o recibo não diz. A mesma regra vale para a resposta do CRM: só
    `agenda_externa_nunca_lida: false`, da própria operação, permite dizer que está marcado, e o campo ausente
    é "não sei". A pessoa pode ouvir que falta confirmar um horário já confirmado; o contrário seria uma
    promessa sem base. **A remarcação provada só pelo recibo segue a mesma regra:** ela mantém a situação do
    compromisso, que pode estar à espera da equipe, e o recibo dela não diz a situação. Nas outras duas, o que
    vale está na 0022, e um `approval` do recibo que ainda não foi aprovado também é "a equipe ainda confirma".
10. **A falha técnica diz o motivo ao operador** (`reason` no `tool_result`): credencial recusada, limite de
    chamadas, erro do outro sistema, prazo ou rede. É uma lista fechada, sem nada do que o CRM escreveu.
11. **Toda escrita é gravada antes de sair, e uma rotina retoma sozinha a que ficou sem desfecho.** É o
    requisito `ACTIONS-CALLER-08` do protocolo.
    - **Antes do envio**, `agenda_writes` recebe a chave, a organização, a ligação, o agente, a ferramenta, o
      endereço do CRM e os argumentos do pedido, cifrados com a chave da instalação. Se essa gravação falha, o
      pedido não sai, e o agente diz que não foi marcado.
    - **A tarefa que retoma entra na fila antes da linha**, marcada para um minuto depois. O processo que morre
      em qualquer ponto não deixa operação sem quem a retome.
    - **Na partida, a operação em aberto que ficou sem tarefa volta à fila.** É o que acontece depois de voltar a uma
      versão anterior a esta e atualizar de novo: a anterior não conhece a rotina e desiste da tarefa. Enquanto ela
      estiver no ar, as dúvidas em aberto ficam paradas; a que passar de 24 horas vai para a equipe como expirada.
    - **`settle_agenda_write` só pergunta pelo recibo; nunca envia a escrita de novo.** Pergunta 1, 5, 15 e 60
      minutos depois do envio. Com prova, ou quando não há mais a quem perguntar, grava `agenda_write_settled`
      na linha do tempo e abre uma pendência para a equipe, porque ninguém disse o desfecho à pessoa. Aqui a
      ausência do recibo nunca é prova, mesmo que o CRM a declare: não se sabe se o pedido chegou.
    - **Vai direto para a equipe, sem mais consulta,** a operação de um CRM sem o protocolo, a de um conector que
      hoje aponta para outro CRM, a de uma organização suspensa e a que passou 24 horas sem consulta, que é o
      tempo que o CRM guarda o recibo. A pendência diz o que foi pedido e por que não há desfecho.
    - **Dois consumidores não resolvem a mesma operação duas vezes:** a vez é reivindicada na linha, e a próxima
      já fica na fila na mesma transação. A tarefa que um processo morto deixou `running` volta à fila 10 minutos
      depois de reivindicada (`tasks.claimed_at`), sem esperar outra partida. Isso vale para toda rotina, até o
      limite de três tentativas; depois dele, a tarefa fica `failed`.
    - **A rotina sabe que a vez anterior foi interrompida** (`ClaimedTask.interrupted`), e a que escreve noutro
      sistema sem chave de repetição não escreve de novo: a nota no CRM (`deliver_crm_note`) fica como incerta.
    - **Cada operação é uma linha, achada só pela chave.** Uma ligação nova que peça o mesmo abre outra. A
      repetição na mesma ligação continua sendo a mesma operação, e recomeça a contagem.
    - **A linha sai quando o desfecho está registrado.** Sem prova, ela fica como incerta, sem os argumentos, até o
      prazo de guarda da transcrição. O apagamento a pedido do titular a tira em qualquer estado.

## Alternativas descartadas

| Alternativa | Por que não |
|---|---|
| Guardar 2 s em toda escrita | Num CRM antigo, uma marcação que responderia em 9 s passaria a ser incerta |
| Pedir o manifesto do CRM no começo da ligação | Uma sessão MCP a mais em toda ligação, para saber o que a primeira resposta já conta |
| Repetir a escrita com a mesma chave no lugar da consulta | Um CRM anterior à 1.128.0 ignora a chave na remarcação, e a consulta não tem efeito em nenhum |
| Mandar `expires_at` para a ausência provar mais | Um relógio adiantado no CRM recusaria toda marcação. Reabre quando houver medida da diferença de relógio |
| Reenviar a escrita com a mesma chave na retomada | Um CRM sem a proteção da chave gravaria duas vezes, e ninguém está na linha para confirmar o horário |
| Retomar pela linha do tempo (`tool_called` sem `tool_result`) | O evento sai antes de a operação existir, sem a chave, e a gravação do texto dele não é cifrada |
| Uma tabela para o id da instalação | Migration e passo de boot para um valor que a chave da instalação já determina |

## O que falta

- **A repetição de uma remarcação num CRM anterior à 1.128.0 não tem a proteção da chave.** O cliente não sabe a
  versão de um CRM sem o protocolo. Lá, repetir para o horário em que o compromisso já está não muda nada
  (lido no código da 1.127.0); se a equipe o moveu entre as duas tentativas, a repetição o move de volta.
- A retomada (item 11) está provada com Postgres e com um CRM simulado por HTTP: a morte do processo da ligação
  antes e depois do envio e a do processo de rotinas no meio da consulta foram feitas matando processos de
  verdade. Com o código real do CRM, ela ainda não foi exercitada.
- Os horários das consultas (1, 5, 15 e 60 minutos) são proposta. A pendência não some se, depois dela, a mesma
  ligação repetir o pedido e conseguir: a linha do tempo mostra as duas coisas.
- A criação do contato, a mensagem e a nota não passam por esta gravação. O aviso por WhatsApp
  (`deliver_notification`) não olha `interrupted`: a proteção dele é a reserva gravada antes do envio, da mudança do
  envio sem confirmação, e as duas precisam sair na mesma versão.
- O limite de chamadas que o CRM responde dentro do MCP a uma leitura vem sem código, só com texto: a linha
  do tempo fica sem o motivo. No HTTP 429 e no recibo da escrita, ele aparece.
- As leituras, a criação do contato pela REST, a mensagem e a nota não levam contexto.
- Os testes do repositório usam o CRM simulado. A conversa com o código real do CRM, por HTTP e com Postgres,
  foi exercitada uma vez, à parte, em 29/12/2026, antes dos itens 7 a 10. Nenhuma ligação com voz a exercitou.
