---
impact: nothing_changes
section: fixed
title: A linha da Twilio consegue ligar para fora
---

Numa linha por IP com endereço de saída, a forma usada com a Twilio Elastic SIP Trunking, a ligação de saída era recusada na hora: o DeskVoice discava o número sem o `+`, e a Twilio responde a esse formato com o erro 32101. A ligação ficava como falha, e a causa registrada era "Interworking, unspecified". Agora a linha com endereço de saída disca o número com `+`. As outras linhas continuam discando sem ele, como antes, porque há operadoras que só aceitam os dígitos. Nada a fazer em instalações existentes. Crédito: @edgariamaguti.
