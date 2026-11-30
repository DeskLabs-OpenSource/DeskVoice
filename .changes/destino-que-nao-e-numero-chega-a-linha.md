---
impact: nothing_changes
section: fixed
title: A ligação da sua linha que chega com um destino que não é número é atendida
---

Uma ligação para a sua linha que chegava com um destino que não é número era recusada em silêncio; agora, se a linha tem um número só, ela é atendida pelo agente desse número. Com vários números, ela é recusada e aparece um aviso no painel. É o caso da operadora que manda o usuário da conta, ou um texto como `abc`, no lugar do número discado: a ligação chega com o destino começando por letra, `*` ou `#`, e o aviso mostra o destino como veio. A atualização recarrega o dialplan do Asterisk sem reiniciá-lo, e nada muda para a ligação que chega com o número. Crédito: @melgarafael.
