---
impact: nothing_changes
section: fixed
title: Texto que o banco não guarda é limpo antes de gravar
---

Dois caracteres que o banco de dados não guarda (o caractere nulo e a metade solta de um par de emoji) agora são limpos antes de gravar a linha do tempo da ligação e antes de chegar às ferramentas do agente. O caractere nulo sai, e a metade solta vira o sinal de substituição (�). Todo o resto do texto passa como veio. Quem já instalou não precisa fazer nada. Crédito: @melgarafael.
