---
impact: new_capability
section: added
title: Servidor MCP de leitura
---

O DeskVoice passa a atender MCP no sentido inverso: em `POST /api/mcp`, um sistema de fora com token da organização descobre e chama três ferramentas de leitura — `listar_ligacoes`, `ler_ligacao` e `listar_agentes` — por JSON-RPC 2.0, com o resultado preso à organização dona do token (isolamento na mesma transação das rotas do painel, não em filtro escrito à mão). O token é criado por organização, guardado só como hash e revogável; enquanto a organização estiver suspensa, o token dela é recusado com `organization_suspended`, e volta a valer na reativação. Cada leitura atendida fica no Registro da privacidade, com a ferramenta usada; o Registro mostra as 20 leituras mais recentes, sem que elas tirem da tela as exportações e os apagamentos. A escrita e a tela de tokens ficam para as fatias seguintes. Crédito: @webtecnica.
