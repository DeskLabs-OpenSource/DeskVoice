---
impact: nothing_changes
section: fixed
title: A linha Firewall da checagem e o docker-user.sh show dizem o estado certo da regra antiga, da unit desligada e do Debian sem root
---

Na linha **Firewall** de `bash install/healthcheck.sh`, uma cadeia que só tinha a regra antiga com
`--dport` aparecia como "voltaram a aceitar de fora". Agora a linha diz que a regra é a antiga, que ela
barra a resposta de áudio (a voz chega só de um lado), e manda o `docker-user.sh apply`, que a troca.
Com a unit desligada ou apagada e a regra ainda na cadeia, a linha dizia que as portas não eram
fechadas. Agora diz que estão "fechadas agora, mas não voltam no boot" e dá o comando que religa ou
grava a unit. No Debian sem root, o `iptables` fica em `/usr/sbin` e não estava no PATH: a linha
dizia que ele não existia, e agora pede `sudo`. O `docker-user.sh show` também passa a listar as
regras antigas com `--dport`, com ou sem interface, e avisa que elas cortam o áudio, sem trocar nem
apagar nenhuma. Nada a configurar. Completa as contribuições de @webtecnica no #653 e no #654.
Crédito: @melgarafael.
