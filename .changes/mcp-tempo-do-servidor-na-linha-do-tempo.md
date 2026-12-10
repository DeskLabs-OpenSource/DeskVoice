---
impact: nothing_changes
section: changed
title: A linha do tempo mostra quanto o servidor de fora levou para responder
---

Quando uma ferramenta de servidor MCP responde durante a ligação, a linha do tempo da chamada passa
a mostrar quem respondeu e em quanto tempo, sem contar a espera da aprovação humana. Até aqui o
evento guardava só o tempo total da chamada, com essa espera dentro, e ele não aparecia em lugar
nenhum; o tempo só do servidor passa a ser medido nesta versão, então as ligações feitas antes da
atualização continuam sem essa linha. Nada a configurar em instalações existentes. Crédito: @webtecnica.
