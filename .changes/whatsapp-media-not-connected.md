---
impact: nothing_changes
section: fixed
title: A ligação atendida pelo WhatsApp em que o áudio nunca conectou fica registrada e não apaga mais o aviso da Saúde
---

Quando o agente atende uma ligação pelo WhatsApp e o áudio nunca chega a conectar, o processo de voz grava o evento `media_not_connected`, com o número de mensagens e de amostras recebidas, e o registro do processo ganha um aviso. A linha do tempo da ligação mostra uma frase dizendo que ela foi atendida, mas que o áudio nunca conectou. Antes, essa ligação ficava igual a uma ligação com som e, se durasse 20 segundos ou mais, apagava o aviso "sem som de quem ligou" da linha "Ligação pelo WhatsApp" da Saúde; agora ela não acende nem apaga esse aviso, de qualquer duração. A fala de indisponível e a ligação que não chegou a ser atendida não gravam o evento. Quem já instalou não precisa fazer nada. Crédito: @melgarafael.
