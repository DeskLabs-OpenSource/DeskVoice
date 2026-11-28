---
impact: nothing_changes
section: fixed
title: A linha Firewall da checagem e o docker-user.sh show dizem o estado certo da regra antiga, da unit desligada e do Debian sem root
---

Quatro frases que chegavam erradas ao operador:

- **Regra antiga com `--dport`.** Com a unit ligada e só a regra de antes do #426 na cadeia, a
  checagem dizia que as portas "voltaram a aceitar de fora". Elas estavam fechadas, mas pela regra
  antiga, que barra também a resposta de áudio (a voz chega só de um lado). Agora a linha diz isso e
  manda o `bash install/docker-user.sh apply`, que troca a regra pela nova.
- **Unit desligada ou apagada, com a regra ainda na cadeia.** A linha dizia que as portas não eram
  fechadas. Agora ela diz que estão "fechadas agora, mas não voltam no boot", e dá o comando que
  religa a unit (`sudo systemctl enable --now deskvoice-docker-user.service`) ou que a grava de novo.
  Com o arquivo da unit no lugar e a cadeia vazia, a linha é falha e manda religá-la.
- **Debian sem root.** O `iptables` fica em `/usr/sbin`, fora do PATH de quem não é administrador, e a
  linha dizia que não havia iptables na máquina. Agora ela pede `sudo bash install/healthcheck.sh`.
- **`docker-user.sh show`.** Ele não listava as regras antigas com `--dport`, inclusive a com
  interface (`-i eth0`), que continuam cortando o áudio. Agora ele as lista e avisa: a regra sem
  interface sai pelo `apply`, e a com interface sai à mão. O `show` só mostra e não troca nem apaga
  nenhuma regra.

Nada a configurar. Completa as contribuições de @webtecnica no #653 (a troca da regra com `--dport`) e
no #654 (a linha Firewall). Crédito: @melgarafael.
