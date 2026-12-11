---
impact: nothing_changes
section: fixed
title: A linha do tempo diz quando quem ligou desligou com o aviso de gravação tocando
---

Com o motor OpenAI Realtime, quando quem ligou desliga antes do fim da fala que começa pelo aviso de gravação, a linha do tempo da ligação passa a mostrar quantos segundos dela tocaram, logo antes do fim da ligação. Antes, a linha do tempo mostrava só o "Aviso de gravação", com o texto, mesmo quando a pessoa desligava no meio dele. Na ligação recebida, essa fala é o aviso junto da saudação, então o tempo mostrado é o da fala inteira, e não só do aviso. No Gemini Live e no pipeline, a linha do tempo segue como antes. Quem já instalou não precisa fazer nada. Crédito: @melgarafael.
