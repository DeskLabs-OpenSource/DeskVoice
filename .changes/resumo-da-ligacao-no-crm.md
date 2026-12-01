---
impact: new_capability
section: added
title: O resumo de cada ligação pode ir como nota interna para o DeskcommCRM
---

Em Configurações → WhatsApp, no bloco do CRM do conector, a opção "Mandar o resumo da ligação para o CRM" grava, depois de cada ligação com resumo, uma nota interna na conversa de quem ligou, no DeskcommCRM. A nota leva a direção, a hora, a duração e o resumo, com o cabeçalho no idioma do agente. A transcrição e a gravação não saem. A opção nasce desligada e só liga com o conector `deskcomm` apontando para o endereço do CRM. A nota cai na conversa do canal escolhido no conector, ou do que a regra do CRM escolher: sem canal de mensagem no CRM, ela não tem onde cair. Cada ligação mostra na linha do tempo se a nota foi gravada, e o motivo quando não foi. Uma falha passageira do CRM tem nova tentativa; quando o CRM recebe a nota e não responde, ela não é repetida, para não duplicar. O que sai para o CRM não é apagado lá quando alguém pede o apagamento aqui. Nada muda para quem já instalou. Crédito: @edgariamaguti.
