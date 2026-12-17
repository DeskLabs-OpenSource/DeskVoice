---
impact: nothing_changes
section: changed
title: Dar a administração da instalação mostra de quem é a conta e pede o nome da organização dela
---

Antes de dar a uma conta a marca de quem administra a instalação, o `install/grant-installation-admin.sh` e a tela "Pôr na lista" (Administrar a instalação → Administração) mostram a conta: quando ela foi criada, de qual organização veio e de quais organizações participa, com o papel e a data de entrada. A marca só sai depois que você digita o nome da organização em que a pessoa trabalha, sem diferença de maiúsculas, e ele confere com a organização de onde a conta veio; o nome de outra organização da conta não vale, e aí nada muda e a resposta diz de onde a conta veio. No script, o nome vem pelo `--org` (`bash install/grant-installation-admin.sh voce@empresa.com.br --org "Nome da organização"`) ou pela pergunta no terminal; sem terminal e sem `--org`, o script mostra a conta e para, dizendo como passar o `--org`. Na tela, o cartão da conta tem um campo para o nome, e o botão de confirmar só liga com ele preenchido. Quando a organização em que a conta foi criada não existe mais, ou a conta saiu dela, a marca não pode ser dada a ela. A auditoria da instalação passa a registrar, na marca dada, a organização de onde a conta veio. Quem já administra a instalação continua como está. Crédito: @melgarafael.
