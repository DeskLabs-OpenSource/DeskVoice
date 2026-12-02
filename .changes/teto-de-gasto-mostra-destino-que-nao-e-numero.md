---
impact: nothing_changes
section: fixed
title: O aviso do teto de gasto mostra o destino que não é número
---

Na linha com vários números, a ligação recusada pelo teto de gasto do mês que chega com um destino que não é número (um texto como `abc`, no lugar do número discado) gerava um aviso no painel com "um número que este tronco não informou". Agora o aviso mostra o destino como veio, entre aspas e com até 80 caracteres, como o aviso da recusa comum já mostra desde a 0.58.2. A ligação em que o tronco não informou o destino segue com a frase de sempre, e na linha com um número só o aviso segue com o número da linha. Nada a configurar. Crédito: @melgarafael.
