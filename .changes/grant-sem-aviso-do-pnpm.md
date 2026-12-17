---
impact: nothing_changes
section: fixed
title: O comando que dá a administração da instalação mostra só a mensagem dele
---

Quando `bash install/grant-installation-admin.sh` não dá a marca (por exemplo, quando a conta não existe ou já administra a instalação), o terminal não mostra mais, antes da mensagem do comando, o cabeçalho e o aviso de erro do pnpm (`ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL`), que traziam o e-mail escrito com uma barra antes do `@`. As mensagens e o que o comando faz não mudam, a não ser num erro inesperado, cuja mensagem passa a dizer o código de saída. Quem já instalou não precisa fazer nada. Crédito: @melgarafael.
