---
impact: nothing_changes
section: fixed
title: A linha do tempo diz quando quem ligou desligou com o aviso de gravação tocando
---

Com o motor OpenAI Realtime, quando quem ligou desliga antes do fim da fala que começa pelo aviso de gravação, a linha do tempo da ligação passa a mostrar, logo antes do fim da ligação, depois de quantos segundos dessa fala a pessoa desligou, contados pelo DeskVoice desde o começo da fala. O que tocou no aparelho dela pode ser um pouco menos. Antes, a linha do tempo mostrava só o "Aviso de gravação", com o texto, mesmo quando a pessoa desligava no meio dele. Na ligação recebida, essa fala é o aviso junto da saudação, então o tempo conta desde o começo do aviso, e a pessoa pode ter desligado já na saudação. No Gemini Live e no pipeline, a linha do tempo segue como antes. Quem já instalou não precisa fazer nada. Crédito: @melgarafael.
