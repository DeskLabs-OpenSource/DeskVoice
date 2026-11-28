---
impact: new_capability
section: added
title: A checagem de saúde diz se as portas publicadas continuam fechadas — e reclama quando a regra some
---

A cadeia `DOCKER-USER` nasce vazia a cada boot, e quem repõe a regra que fecha as portas publicadas
é a unit `deskvoice-docker-user.service`. Se essa unit some ou é desabilitada, o reboot devolve as
portas abertas e nada avisava: a instalação seguia dizendo "no ar". Agora `bash install/healthcheck.sh`
tem a linha **Firewall**: ela é `ok` quando a regra do kit está na cadeia (e diz que a unit a repõe no
boot), é `aviso` com o comando que fecha quando a instalação nunca fechou as portas, e é **falha** —
código 2, sem derrubar a atualização — quando a unit está ligada e a regra não está lá. Nada a
configurar. Crédito: @webtecnica.
