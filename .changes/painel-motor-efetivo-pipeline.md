---
impact: nothing_changes
section: fixed
title: Chamadas pelo navegador e a simulação reconhecem o Pipeline do agente
---
A tela Falar com o agente e o Playground passam a considerar o Pipeline gravado, mesmo se o motor direto anterior era simulado: antes, esse agente aparecia como simulado e não ligava. A lista de agentes mostra o motor efetivo, e o botão Simular uma chamada só usa um agente que é de fato simulado; um agente com Pipeline não é mais escolhido para a simulação. Não há nada a configurar: basta atualizar. Crédito: @tandicell.
