---
impact: nothing_changes
section: fixed
title: Texto que o banco não guarda é limpo também no JSON que já vai serializado
---

O caractere nulo e a metade solta de um par de emoji agora são limpos também nos valores que vão ao banco já serializados como JSON: a análise da ligação, a rodada do teste do agente, as configurações, os analistas, os testes do agente salvos no painel, a escolha de peças e de quem lê a ligação no agente, o filtro de fala, as chaves e listas dos cérebros, sintetizadores e servidores MCP, a fila de tarefas, os pedidos de aprovação, a saúde das linhas e a auditoria da organização. A análise de uma ligação cuja resposta do modelo trazia um desses caracteres passa a ser gravada uma vez, com uma cobrança, e o teste do agente passa a terminar. O caractere nulo sai, a metade solta vira o sinal de substituição (�), e todo o resto, inclusive o texto literal `\u0000`, passa como veio. Quem já instalou não precisa fazer nada. Crédito: @melgarafael.
