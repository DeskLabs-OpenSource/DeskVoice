---
impact: nothing_changes
section: fixed
title: A lista de termos do agente não aparece mais como fala de quem ligou (transcrição da OpenAI)
---

Com ruído ou respiração na linha, o modelo de transcrição da OpenAI às vezes devolve a própria lista de termos do agente (o vocabulário) no lugar da fala de quem ligou. Esse texto aparecia como fala de quem ligou na transcrição, no resumo, na análise e na memória de quem ligou. No motor por etapas com a transcrição da OpenAI, o agente ainda respondia a uma fala que ninguém disse. Agora a transcrição que só repete o vocabulário é descartada, nos dois motores: ela não vira fala nem turno, e a ligação guarda só o registro do descarte, sem o texto. O custo dessa transcrição continua no extrato. Quem diz de verdade um ou dois termos do vocabulário, ou uma frase com eles, é ouvido como antes. A mensagem ao provedor não muda. Nada a configurar. Crédito: @melgarafael.
