---
impact: nothing_changes
section: fixed
title: Texto que o banco não guarda é limpo em todo parâmetro de consulta
---

O caractere nulo e a metade solta de um par de emoji, que o banco de dados não guarda, agora são limpos em todo parâmetro de consulta, inclusive no objeto gravado em `jsonb`, e não só na linha do tempo da ligação e nos argumentos das ferramentas. Num texto vindo de fora (a resposta do modelo, a mensagem de erro de um serviço, um campo do painel), o caractere nulo sai, a metade solta vira o sinal de substituição (�), e todo o resto passa como veio. No login e nos convites (da tela Equipe e do primeiro dono), o e-mail com o caractere nulo é recusado como inválido, já que nenhuma conta tem esse caractere. Quem já instalou não precisa fazer nada. Crédito: @melgarafael.
