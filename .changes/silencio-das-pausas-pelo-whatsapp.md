---
impact: nothing_changes
section: fixed
title: Nas ligações pelo WhatsApp, o silêncio das pausas de quem ligou chega inteiro à conversa
---

Nas pausas de quem ligou, o celular para de mandar áudio, e o DeskVoice manda silêncio à conversa no lugar. Antes, esse silêncio só começava depois de 100 ms sem áudio e ficava um pouco mais curto que a pausa. A cada pausa, o áudio que a conversa recebia ficava mais atrás da hora: numa ligação real de pouco mais de um minuto, pela contagem das pausas na gravação, pelo menos 3 segundos atrás. Isso é a causa provável de parte do crescimento, ao longo da ligação, da espera pelo fim da fala que a linha do tempo do motor pipeline mostra, e o detector de fim de fala recebia o silêncio mais tarde. Agora o silêncio cobre a pausa inteira, e o áudio da conversa acompanha a hora. Nas ligações pelo telefone e pelo navegador, nada muda. Quem já instalou não precisa fazer nada. Crédito: @melgarafael.
