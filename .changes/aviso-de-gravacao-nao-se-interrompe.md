---
impact: nothing_changes
section: fixed
title: No OpenAI Realtime, o aviso de gravação toca até o fim mesmo com quem ligou falando por cima
---

Quando a pessoa falava durante o aviso de gravação, por exemplo um "oi" logo ao atender, o motor OpenAI Realtime cortava o aviso como corta qualquer fala do agente, e ela ouvia só o começo da frase. Em ligações reais pelo WhatsApp, o aviso parou em cerca de 1 segundo em duas de três ligações. Agora, com o motor OpenAI Realtime, o aviso não se interrompe: na abertura das ligações recebidas, junto da saudação que vem depois dele, e no início das ligações feitas pela central. O DeskVoice pede ao provedor que não corte essa fala e não descarta o áudio dela quando a pessoa fala por cima. O que a pessoa disse durante o aviso continua sendo ouvido e respondido depois dele. No Gemini Live e no pipeline nada muda. Quem já instalou não precisa fazer nada. Crédito: @melgarafael.
