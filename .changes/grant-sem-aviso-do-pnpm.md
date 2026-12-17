---
impact: nothing_changes
section: fixed
title: O comando que dá a administração da instalação mostra só a mensagem dele
---

Quando `bash install/grant-installation-admin.sh` não dá a marca (a conta não existe, já administra a instalação ou falta confirmar a organização), o terminal não mostra mais, antes da mensagem do comando, o cabeçalho e o aviso de erro do pnpm (`ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL`), que traziam o e-mail escrito com uma barra antes do `@`. A mensagem e o que o comando faz não mudam. Quem já instalou não precisa fazer nada. Crédito: @melgarafael.
