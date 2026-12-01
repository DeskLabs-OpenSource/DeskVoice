---
impact: nothing_changes
section: fixed
title: A conta da Anthropic sem crédito aparece como falta de crédito, e não como resposta inesperada
---

Quando a conta da Anthropic fica sem saldo, a API responde com um erro de pedido inválido, e só o texto da resposta diz que falta crédito. O DeskVoice lia apenas o tipo do erro e mostrava "resposta inesperada", na linha do tempo da ligação e no teste da chave. Agora essa resposta aparece como falta de crédito, com a orientação de adicionar crédito no site do provedor. Do texto do provedor, só essa frase é procurada, e ele continua sem ser guardado. Crédito: @melgarafael.
