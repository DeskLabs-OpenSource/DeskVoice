---
impact: nothing_changes
section: fixed
title: Correções de segurança nas bibliotecas da ligação pelo WhatsApp e das ferramentas do agente
---

A biblioteca que leva o áudio da ligação pelo WhatsApp entre o serviço de voz e o serviço de ligação do WhatsApp passou da 0.28.0 para a 0.29.3. Desde a 0.29.2, na conexão criptografada do áudio (DTLS 1.2), ela confere que o outro lado tem a chave do próprio certificado e que a negociação não foi alterada no caminho; antes, confiava só na impressão do certificado. A biblioteca com que as ferramentas do agente chamam endereços externos recebeu as correções de segurança do fornecedor, e o WhatsApp de mensagens passa para a versão 2026.11.1. Nada a configurar. Quem instalou o serviço de WhatsApp pela tela baixa na atualização a imagem nova dele, que ocupa cerca de 3 GB em disco: confira o espaço livre antes. Aguardando prova real: nenhuma ligação real pelo WhatsApp passou ainda pela versão nova da biblioteca do áudio. Crédito: @dependabot.
