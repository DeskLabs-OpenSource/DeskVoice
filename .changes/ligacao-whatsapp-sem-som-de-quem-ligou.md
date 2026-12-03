---
impact: new_capability
section: added
title: A ligação pelo WhatsApp que passa 10 segundos conectada sem nenhum som de quem ligou fica registrada
---

O processo de voz conta o áudio de quem ligou do jeito que ele chega do WaCalls, antes do silêncio que o próprio processo entrega à conversa nas pausas. Quando a ligação atendida pelo agente fica 10 segundos ou mais conectada sem nenhuma amostra diferente de zero, ela grava o evento `caller_audio_missing`, com o número de mensagens e de amostras recebidas e o tempo conectada, e o registro do processo ganha um aviso. A linha do tempo da ligação mostra uma frase com quanto tempo ela ficou conectada e que nenhum som de quem ligou chegou. Assim, o áudio de quem liga que para de chegar deixa rastro sem `-debug`. Quem ligou e ficou calado esse tempo todo também gera o evento, porque o WhatsApp manda silêncio exato quando ninguém fala; por isso ele é um aviso, e não uma falha. A fala de indisponível não grava o evento. Crédito: @melgarafael.
