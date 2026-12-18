---
impact: nothing_changes
section: fixed
title: A linha da agenda do CRM na Saúde só manda colar o token quando o problema é o token
---

Até aqui, qualquer falha ao conferir a agenda do DeskcommCRM aparecia como "token não abre", inclusive configuração do conector malformada, e mandava colar o token de novo. Agora só o token que não decifra com a chave da instalação dá esse aviso. As outras falhas aparecem como "não deu para conferir agora", e o motivo fica no registro do painel. Crédito: @edgariamaguti.
