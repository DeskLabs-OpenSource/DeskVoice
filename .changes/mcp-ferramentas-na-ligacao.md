---
impact: operator_action
section: changed
title: As ferramentas MCP marcadas no agente passam a ser oferecidas nas ligações
---

Até aqui, as ferramentas dos servidores MCP marcadas na tela do agente ficavam só gravadas, e nenhuma ligação mudava por isso. A partir desta versão, cada ligação lê os servidores MCP da própria organização ao abrir o atendimento de cada agente, e oferece ao agente as ferramentas marcadas nele, junto das que ele já tinha; o teste do agente monta as mesmas ferramentas. O agente pode então chamar o servidor de fora durante a ligação, inclusive as ferramentas que escrevem fora do DeskVoice, com a aprovação de uma pessoa quando a caixa dela está marcada. Desmarcar uma ferramenta vale a partir da ligação seguinte. Se a leitura dos servidores falhar, a ligação abre só com as outras ferramentas do agente, e o erro fica no log. Aguardando prova real: nenhuma ligação usou uma ferramenta MCP, e não se mediu quanto tempo quem liga espera enquanto o servidor responde nem se cada motor aceita as ferramentas convertidas. Crédito: @melgarafael.

## Requer atenção

Reveja as ferramentas marcadas antes de atualizar. Quem marcou ferramentas MCP num agente desde a 0.54.0 marcou com a promessa de que nenhuma ligação mudava. Ao atualizar, esses agentes passam a chamar esses servidores nas ligações. Na tela de cada agente, desmarque as que ele não deve usar, e em Configurações → Integrações confira quais servidores estão cadastrados e quais ferramentas estão liberadas e marcadas como "escrevem fora".
