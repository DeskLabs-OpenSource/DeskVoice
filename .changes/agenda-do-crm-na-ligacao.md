---
impact: new_capability
section: added
title: O agente marca na agenda do DeskcommCRM durante a ligação
---

Com o conector do DeskcommCRM configurado com o endereço do CRM (Configurações → WhatsApp → Avançado), as ferramentas de agenda (`agenda_horarios_livres`, `agenda_marcar` e `agenda_remarcar`) aparecem na aba Ferramentas do agente. Marcadas, o agente consulta os horários livres, marca e remarca na agenda do CRM durante a ligação, sempre depois de ler o dia e a hora e ouvir o sim de quem ligou. A agenda é de cada organização: a ligação usa o endereço e o token do CRM da própria organização, e a de uma nunca fala com o CRM de outra. Se a configuração não abrir, a ligação segue sem as ferramentas de agenda e o erro vai ao log. Sem o endereço do CRM, nada muda, e as ferramentas continuam fora da aba. Crédito: @edgariamaguti.
