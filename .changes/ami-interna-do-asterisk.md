---
impact: nothing_changes
section: changed
title: A atualização para esta versão reinicia a telefonia uma vez
---

O Asterisk passa a ter uma conexão interna de gerência, só de leitura, por onde o processo de voz
lê os avisos de segurança da telefonia. A porta dela não sai da rede interna da instalação e usa a
mesma senha que já existe entre a voz e o Asterisk, então não há nada a configurar. Como o Asterisk
ganha um arquivo de configuração novo, a atualização para esta versão o reinicia uma vez, e as
ligações em andamento nesse momento caem: atualize fora do horário de ligações. Crédito: @melgarafael.
