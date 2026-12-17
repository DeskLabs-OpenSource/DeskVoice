---
impact: new_capability
section: added
title: A tela Linha mostra de onde vieram as ligações que o filtro da linha recusou
---

Na linha por registro, a tela Linha telefônica ganha, logo abaixo das ligações recebidas, o bloco das ligações que a central recusou nos últimos 30 dias porque vieram de um endereço fora da lista: cada endereço com quantas ligações e a hora da última, marcado "fora da lista", ou "já está na lista" depois que você o inclui em Endereços extras. A tela não inclui nenhum endereço sozinho: se o endereço for da operadora, confirme com ela e inclua-o você. A Saúde, aberta pela tela, passa a avisar na linha "Linha telefônica" quando uma linha recusou, nas últimas 24 horas, uma ligação de um endereço fora da lista, com o nome da linha, o endereço e a hora; uma linha com problema continua aparecendo antes desse aviso, e ele some sozinho quando o endereço entra na lista ou 24 horas depois da última recusa. A Saúde sem sessão e o `install/healthcheck.sh` não mudam. A linha por IP não muda. Nada a configurar. Crédito: @melgarafael.
