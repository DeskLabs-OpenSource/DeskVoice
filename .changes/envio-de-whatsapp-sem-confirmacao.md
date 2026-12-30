---
impact: nothing_changes
section: fixed
title: O envio de WhatsApp sem confirmação vai para uma pessoa conferir
---

Quando o serviço de WhatsApp ou o CRM não confirma se uma mensagem saiu, o sistema deixou de tratar isso como falha ou como sucesso. Na ligação, o agente diz que não dá para confirmar agora e que a equipe vai conferir, e uma pendência aparece em até dois minutos em Pendências, com a ligação de origem. O aviso por WhatsApp sem confirmação não é mais repetido sozinho: ele deixa um aviso no painel, e a mensagem para quem teve a ligação interrompida abre uma pendência. A conferência continua valendo se o servidor reiniciar no meio do envio. Com o DeskcommCRM ligado, o sistema lê o estado que o CRM grava na mensagem, e a que ficou na fila ou falhou lá não aparece mais como enviada. Quando o CRM barra a mensagem antes de enviar (canal excluído ou desativado, contato sem telefone, modo de teste), o envio conta como falha, sem pendência para conferir. Um erro do servidor de destino (HTTP 5xx) também conta como envio sem confirmação. Nada a configurar. Crédito: @melgarafael.
