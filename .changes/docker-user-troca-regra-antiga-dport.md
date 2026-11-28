---
impact: nothing_changes
section: fixed
title: A regra antiga do firewall que barrava o áudio de entrada é trocada na atualização
---

Em instalações que fecharam as portas do SIP/RTP à mão pela documentação anterior ao #426, a regra
gravada (`-p udp --dport 5060 -j DROP`, sem conntrack) continuava na cadeia ao lado da regra nova,
porque o kit só reconhecia o outro formato antigo. As duas convivendo anulam o `--ctdir ORIGINAL` da
regra nova: o primeiro pacote é descartado como deveria, mas os seguintes caem na antiga, que descarta
todo UDP de entrada — inclusive a resposta de áudio de uma ligação que o Asterisk abriu. Agora o kit
reconhece as duas formas antigas, troca pela nova e diz qual trocou, na hora e na simulação; a porta
que sai da lista leva a forma antiga junto. Nada a configurar. Crédito: @webtecnica.
