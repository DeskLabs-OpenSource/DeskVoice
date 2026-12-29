# 0025: A escrita na agenda do CRM leva contexto, guarda o recibo e resolve o incerto por consulta

- **Estado:** proposta em 2026-12-29.
- **Data:** 2026-12-29
- **Quem decidiu:** desenho da integração entre os dois produtos; aguarda o aceite do dono do projeto.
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
5. **A ausência do recibo só vira recusa com duas condições:** o CRM declara `absence_is_proof: true` e já
   tinha respondido, com `X-Request-Id`, a toda tentativa da escrita. A ausência prova o instante da consulta. Uma escrita que
   ficou sem resposta pode estar a caminho e gravar depois dele. Nesse caso, a repetição mantém a chave.
6. **A consulta tem 2 s, e a escrita os deixa guardados só com um CRM que já falou o protocolo.** A consulta
   é uma sessão MCP (três pedidos) e uma leitura por chave. Uma marcação usa de três a seis sessões dentro
   dos 10 s da operação, o que dá de 1,7 a 3,3 s para cada: 2 s é a parte de uma. O número é proposta, a
   confirmar com a latência medida. Com pouco prazo, a escrita guarda no máximo a metade do que resta. Com
   um CRM antigo, ou na primeira escrita depois de o processo subir, ela fica com o prazo inteiro, como
   antes: cortá-la cedo sem ter a quem perguntar só criaria incerteza.

## Alternativas descartadas

| Alternativa | Por que não |
|---|---|
| Guardar 2 s em toda escrita | Num CRM antigo, uma marcação que responderia em 9 s passaria a ser incerta |
| Pedir o manifesto do CRM no começo da ligação | Uma sessão MCP a mais em toda ligação, para saber o que a primeira resposta já conta |
| Repetir a escrita com a mesma chave no lugar da consulta | Um CRM anterior à 1.128.0 ignora a chave na remarcação, e a consulta não tem efeito em nenhum |
| Mandar `expires_at` para a ausência provar mais | Um relógio adiantado no CRM recusaria toda marcação. Reabre quando houver medida da diferença de relógio |
| Uma tabela para o id da instalação | Migration e passo de boot para um valor que a chave da instalação já determina |

## O que falta

- A chave e o corpo de uma escrita incerta vivem na memória do processo. Se ele cair no meio da ligação, a
  ligação cai junto, e a chave se perde: o requisito `ACTIONS-CALLER-08` do protocolo não é cumprido.
- As leituras, a criação do contato pela REST, a mensagem e a nota não levam contexto.
- Nada disto rodou contra um DeskcommCRM real. Os testes usam o CRM simulado.
