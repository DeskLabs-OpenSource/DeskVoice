---
impact: nothing_changes
section: fixed
title: No OpenAI Realtime, o aviso de gravação toca até o fim mesmo com quem ligou falando por cima
---

Quando a pessoa falava durante o aviso de gravação, por exemplo um "oi" logo ao atender, o motor OpenAI Realtime cortava o aviso como corta qualquer fala do agente, e ela ouvia só o começo da frase. Em seis ligações reais pelo WhatsApp do mesmo dia, o aviso parou em cerca de 1 segundo em três. Agora, com o motor OpenAI Realtime, o aviso não se interrompe: na abertura das ligações recebidas, junto da saudação que vem depois dele, e no início das ligações feitas pela central. O DeskVoice pede ao provedor que não corte essa fala e não descarta o áudio dela quando a pessoa fala por cima. No Gemini Live e no pipeline, o aviso segue como antes. Quem já instalou não precisa fazer nada. Crédito: @melgarafael.
