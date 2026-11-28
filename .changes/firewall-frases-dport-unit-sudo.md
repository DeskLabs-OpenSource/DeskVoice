---
impact: operator_action
section: fixed
title: A linha Firewall da checagem e o docker-user.sh show dizem o estado certo da regra antiga, da unit desligada e do Debian sem root
---

Na linha **Firewall** de `bash install/healthcheck.sh`, uma cadeia que só tinha a regra antiga com
`--dport` aparecia como "voltaram a aceitar de fora". Agora a linha diz que a regra é a antiga e que ela
barra a resposta de áudio (a voz chega só de um lado). Ela também avisa que o `docker-user.sh apply` só
troca a forma exata sem interface, e aponta o `docker-user.sh show`. A regra do kit ao lado de uma
antiga com `--dport`, como a que tem `-i eth0`, dava `ok`. Agora dá aviso, porque a regra antiga
continua cortando o áudio. Com a unit desligada ou apagada e a regra ainda na cadeia, a linha dizia que
as portas não eram fechadas. Agora diz que estão "fechadas agora, mas não voltam no boot" e dá o
comando que religa ou grava a unit. No Debian sem root, o `iptables` fica em `/usr/sbin`, fora do
PATH, e a linha dizia que ele não existia. Agora pede `sudo`. O `docker-user.sh show` passa a listar as
regras antigas com `--dport`, com ou sem interface, e avisa que elas cortam o áudio, sem trocar nem
apagar nenhuma. Completa as contribuições de @webtecnica no #653 e no #654. Crédito: @melgarafael e
@webtecnica.

## Requer atenção

Se depois de atualizar a linha **Firewall** de `bash install/healthcheck.sh` passar a dar aviso de
regra antiga com `--dport`, a voz das ligações pode estar chegando só de um lado. Rode
`bash install/docker-user.sh show` para ver a regra. A que não tem interface sai com o
`docker-user.sh apply` das suas portas. A que tem interface ou outro filtro (como `-i eth0`) sai à mão,
com `sudo iptables -D DOCKER-USER` seguido da regra como o `show` a mostra. O código de saída da
checagem continua 0.
