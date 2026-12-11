---
impact: nothing_changes
section: fixed
title: O agente do pipeline deixa de pedir para repetir enquanto prepara a resposta
---

Quando a guarda contra o silêncio fechava a vez de quem ligou e a resposta demorava, por exemplo enquanto o agente consultava uma ferramenta, o agente do pipeline dizia "Desculpe, a linha está com bastante barulho. Pode repetir, por favor?" e respondia logo em seguida. Numa ligação real pelo WhatsApp, o pedido saiu 4 segundos depois de a vez ser fechada, no momento em que o agente chamava duas ferramentas, e a resposta veio 4 segundos depois dele. Agora, com o motor pipeline, a guarda vê que o pedido ao cérebro ainda corre e espera mais 4 segundos em vez de pedir, como já fazia com o motor OpenAI Realtime. Se a resposta não tocar nesse tempo, o pedido sai como antes. No Gemini Live nada muda. Quem já instalou não precisa fazer nada. Crédito: @melgarafael.
