# Ligar um servidor de ferramentas (MCP)

Um servidor MCP oferece ferramentas que o agente pode usar. A ferramenta **vem de fora**: quem a
escreve e a mantém é o dono do servidor, não o DeskVoice. O DeskVoice só deixa rodar o que você
marcou, e guarda um retrato do que o servidor oferecia quando você marcou.

**A ligação oferece ao agente as ferramentas marcadas nele.** Cada ligação lê os servidores da
própria organização ao abrir o atendimento de cada agente, e desmarcar uma ferramenta vale a partir
da ligação seguinte. Se essa leitura falhar, a ligação abre só com as outras ferramentas do agente,
e o erro fica no log. Ainda sem prova numa ligação real: não se mediu quanto tempo quem liga espera
enquanto o servidor responde, nem se cada motor aceita as ferramentas.

A seção fica em **Configurações → Integrações**, abaixo dos webhooks, e só quem administra a
organização a altera.

## 1. Cadastrar

Em **Servidores de ferramentas (MCP)**, clique em **Cadastrar servidor** e preencha:

- **Identificador:** de 1 a 16 letras minúsculas ou números. Vai no nome de cada ferramenta e não
  muda depois.
- **Nome:** como o servidor aparece na tela.
- **Endereço:** o endereço do servidor. **Cadastre o endereço final.** Se o
  servidor pedir outro endereço, a tela mostra qual é: cadastre esse. Endereço de rede privada é
  recusado.
- **Cabeçalho do segredo** e **Segredo:** só se o servidor pede uma chave. O cabeçalho padrão é
  `Authorization`. O segredo fica guardado cifrado e não volta à tela: ela mostra só "Segredo
  configurado". Trocar o endereço apaga o segredo guardado, e você digita de novo.
- **Prazo (s):** quanto tempo o DeskVoice espera o servidor responder. O padrão é 10 s, e vai de
  1 a 30 s. Servidor lento pode precisar de um prazo maior.

## 2. Buscar

Clique em **Buscar ferramentas**. O DeskVoice pergunta ao servidor o que ele oferece e mostra a
lista em **Ferramentas do servidor**.

- Ferramenta cujos campos o DeskVoice não entende aparece, mas não pode ser liberada.
- Se o servidor oferece mais ferramentas do que o DeskVoice guarda, a tela avisa quantas ficaram
  de fora.
- **Buscar de novo** compara com o retrato anterior: cada ferramenta aparece como nova, como
  "mudou: confira e marque de novo" ou como "sumiu do servidor". **Ferramenta que muda no servidor
  volta desmarcada**, porque o que você aprovou não é mais o que ela é.

## 3. Marcar

Para cada ferramenta:

- **Liberar para os agentes:** sem esta marca, nenhum agente a vê.
- **Escreve (muda algo fora do DeskVoice):** marque se a ferramenta grava, envia ou apaga alguma
  coisa. O servidor pode dizer que a ferramenta só lê, mas isso é só uma dica: quem decide é você.

Clique em **Salvar servidor**. Depois, na tela de cada agente, as ferramentas liberadas aparecem
como caixas, agrupadas por servidor ("Do servidor …") e **desmarcadas**: marque as que esse agente
pode usar.

## 4. Aprovação

Cada ferramenta tem também a caixa **Pedir aprovação de uma pessoa antes de cada uso**,
desmarcada de fábrica. Com ela marcada:

- antes de cada uso, a ferramenta espera a decisão de alguém da equipe, em **Aprovações**;
- o pedido mostra, em **Aprovações** e na faixa do topo da tela, todos os dados que vão ser enviados
  ao servidor. Eles não vão no aviso do WhatsApp nem na linha do tempo da ligação, e saem do pedido
  quando o prazo acaba;
- dados com mais de 4.000 caracteres não viram pedido: a ferramenta não roda, e o agente é orientado a
  resumir;
- a aprovação vale para aquela ferramenta, com aqueles dados, uma vez, por até um minuto depois da
  resposta;
- quem liga espera na linha por até 2 minutos;
- sem resposta, vale o que está em **Configurações → Regras das ligações → Pedido de aprovação sem
  resposta**. De fábrica é **negar**. Com "Aprovar por omissão", a ferramenta roda sem ninguém ter
  aprovado.

## 5. Conectar com OAuth

Use quando o servidor pede login OAuth em vez de uma chave fixa. Cada servidor da lista tem o botão
**Conectar com OAuth**. Ao clicar, o navegador vai para a página de autorização do servidor; depois
de autorizar, ele volta para **Configurações → Integrações** com a confirmação "O servidor … foi
conectado por OAuth". Se algo falhar, a tela diz o que aconteceu e nada é conectado.

**O servidor que pede login já na lista de ferramentas.** Cadastre-o sem segredo. Se ele responde
à busca com 401 e o cabeçalho `WWW-Authenticate: Bearer`, a tela diz que ele pede login OAuth antes
de mostrar as ferramentas, e ele pode ser salvo assim, sem ferramentas. Depois de salvo, clique em
**Conectar com OAuth** na lista. Na volta, a confirmação pede o passo seguinte: clique em **Editar** e
em **Buscar de novo**, que agora busca com o acesso do OAuth, marque as ferramentas e salve. Com um
segredo digitado, o mesmo 401 continua sendo recusa: o segredo foi recusado. Um 401 sem o desafio
`Bearer` também continua sendo recusa.

O que o servidor precisa oferecer, tudo por **https**:

- **Metadado do recurso protegido** (RFC 9728), no caminho bem conhecido do próprio endereço
  (`/.well-known/oauth-protected-resource/...`) ou indicado na resposta 401 do servidor, sempre no
  mesmo endereço de origem. O metadado tem de descrever o endereço cadastrado.
- **Metadado do servidor de autorização** (RFC 8414 ou OpenID Connect), com o mesmo emissor que o
  servidor MCP indicou.
- **Registro dinâmico de cliente** (RFC 7591) na primeira conexão. O DeskVoice se registra sozinho,
  como cliente sem segredo e com PKCE, e reaproveita o registro ao reconectar no mesmo servidor de
  autorização. O endereço de volta é o endereço público do painel seguido de
  `/api/v1/mcp-oauth/callback`.

Regras da conexão:

- A autorização tem de ser concluída em até 10 minutos, entrando no painel com a mesma conta que
  clicou em conectar.
- Conectado, o servidor usa o acesso do OAuth no lugar do segredo, e a tela mostra "Conectado por
  OAuth em …", com as permissões pedidas quando houver. Digitar um segredo no cadastro troca a
  conexão pelo segredo. Trocar o endereço do servidor também tira a conexão.
- Com a conexão feita, o botão vira **Reconectar**: ele refaz a autorização e troca o acesso guardado.
- A sessão de suporte da instalação vê o botão desativado: a conexão continuaria valendo depois que
  ela terminasse.
- Descadastrar o servidor apaga o acesso guardado junto.

**Quando o acesso vence.** O acesso tem validade definida pelo servidor de autorização. Se ele
mandou um código de renovação, o DeskVoice renova o acesso sozinho na hora de usar, na ligação, em
**Buscar de novo** e ao salvar a edição do servidor, e guarda o novo cifrado. Sem código de
renovação, a tela avisa que a conexão venceu e não pode ser renovada, e as ferramentas do servidor
falham até você clicar em **Reconectar**. Se a renovação for recusada, **Buscar de novo** e **Salvar servidor** dizem que é
preciso reconectar.

## Limites

- **Resposta:** a resposta de uma ferramenta acima de 16 KiB é recusada. Prefira ferramentas que
  devolvem pouco texto.
- **Prazo:** o servidor que não responde dentro do prazo do cadastro (padrão de 10 s, teto de 30 s)
  é tratado como falha.

## Descadastrar

**Descadastrar** pede para digitar o identificador do servidor. Ao confirmar, as ferramentas dele
saem de todo agente que as usa, e o segredo é apagado.

## O DeskVoice como servidor MCP

O caminho inverso: um sistema de fora, como um assistente de IA ou um ERP, lê as ligações e os
agentes da organização pelo protocolo MCP. O acesso é só de leitura.

1. Em **Configurações → Integrações**, na seção **O DeskVoice como servidor MCP**, digite um nome
   para o token (quem vai usar) e clique em **Criar token**.
2. Copie o token na hora: ele aparece uma vez só. Quem perder o token cria outro e revoga este.
3. No sistema de fora, cadastre o **Endereço** que a seção mostra (o endereço público da instalação
   mais `/mcp`) e o cabeçalho `Authorization: Bearer <token>`.

O sistema de fora encontra três ferramentas:

- `listar_ligacoes`: as ligações da organização;
- `ler_ligacao`: uma ligação, pelo identificador;
- `listar_agentes`: os agentes da organização.

Cada token lê só a organização em que foi criado. A lista mostra quando cada token foi criado e
usado pela última vez. **Revogar** pede confirmação com o nome do token; o sistema que o usa perde
o acesso na hora, e o token fica na lista, marcado como revogado. A sessão de suporte da
instalação vê **Criar token** e **Revogar** desativados.

## O sentido contrário: o DeskVoice como servidor

Em **Configurações → Integrações**, "O DeskVoice como servidor MCP" cria os tokens com que um sistema
de fora lê as ligações e os agentes. Cada ferramenta exige um escopo, e o token só vê e só chama as
ferramentas do escopo que ele tem:

| Escopo | Ferramentas |
|---|---|
| `read` | `listar_ligacoes`, `ler_ligacao`, `listar_agentes` |
| `write` | nenhuma, por enquanto |

- **Tokens já criados** têm todos o escopo `read`, e continuam funcionando sem mudança.
- Um escopo não inclui o outro. Se um dia houver ferramenta que escreve, os tokens já criados não a
  alcançam: será preciso criar um token novo para ela.
- Sem o escopo, a ferramenta não aparece em `tools/list`, e chamá-la devolve o erro `-32003`
  (`insufficient_scope`).
