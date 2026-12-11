---
impact: new_capability
section: added
title: O DeskVoice como servidor MCP de leitura, com a tela dos tokens
---

O DeskVoice passa a atender MCP no sentido inverso: um sistema de fora, com token da organização, chama em `/mcp`, no endereço público da instalação, três ferramentas de leitura — `listar_ligacoes`, `ler_ligacao` e `listar_agentes` — por JSON-RPC 2.0, com o resultado preso à organização dona do token (isolamento na mesma transação das rotas do painel, não em filtro escrito à mão). Em Configurações → Integrações, a seção "O DeskVoice como servidor MCP" mostra esse endereço e o cabeçalho com o token, e deixa quem administra a organização criar, ver e revogar os tokens. O token aparece uma vez só, na criação, com o botão de copiar, e fica guardado só como hash; revogar pede confirmação com o nome do token, e o revogado continua na lista, marcado. A sessão de suporte vê criar e revogar desativados. Enquanto a organização estiver suspensa, o token dela é recusado com `organization_suspended`, e volta a valer na reativação. Cada leitura atendida fica no Registro da privacidade, com a ferramenta usada; o Registro mostra as 20 leituras mais recentes, sem que elas tirem da tela as exportações e os apagamentos. A escrita fica para uma fatia seguinte. Nada a configurar em instalações existentes. Crédito: @webtecnica.
