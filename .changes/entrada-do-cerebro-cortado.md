---
impact: nothing_changes
section: fixed
title: Com o cérebro Anthropic, a resposta cortada pelo desligar cobra a entrada que o provedor informou
---

Com o motor pipeline e o cérebro Anthropic, quando quem ligou desligava ou falava por cima com a resposta do cérebro já começando, o custo da entrada daquele pedido era estimado em um token por byte do que foi enviado. Em pt-BR, isso ficou em 2,3 a 2,5 vezes o real nas duas ligações medidas. Agora, se o provedor já informou quanto de entrada o pedido usou, que ele manda logo no começo da resposta, o custo da entrada é esse, e só a saída fica estimada. A linha do custo segue marcada como estimada. O pedido cortado antes desse começo segue estimado como antes, e foi o caso da ligação medida em que o pedido cortado pesou 2/3 do custo: lá nada muda. Quem já instalou não precisa fazer nada. Crédito: @melgarafael.
