---
impact: nothing_changes
section: fixed
title: A guarda contra o silêncio não corta mais quem fala mais de 8 s seguidos (OpenAI Realtime)
---

Nas ligações pelo OpenAI Realtime, quem falava mais de 8 s sem pausa era interrompido: a guarda contra o silêncio dava a fala por encerrada no meio, e o agente respondia por cima. Agora a guarda espera a detecção de fala do provedor ver o fim da fala. Se o agente não responde em 2,5 s depois desse fim, ela age como antes. A fala curta continua com o prazo de 8 s. Com ruído contínuo, quando o provedor nunca vê o fim da fala, a guarda passa a agir aos 20 s, e não mais aos 8 s, e a ligação continua sem ficar muda para sempre. A fala de mais de 20 s sem pausa ainda é fechada. O Gemini Live e o motor por etapas não mudam. Nada a configurar. Crédito: @melgarafael.
