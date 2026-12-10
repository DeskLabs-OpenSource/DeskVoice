---
impact: new_capability
section: added
title: Servidores MCP que pedem login OAuth se conectam pela tela de integrações
---

Agora dá para conectar servidores MCP que pedem login OAuth, pela tela de integrações: em
Configurações → Integrações, cada servidor cadastrado tem o botão Conectar com OAuth, que leva à
autorização do servidor e volta com a confirmação ou com o motivo da falha. O acesso fica guardado
cifrado e é renovado sozinho quando vence, se o servidor permitir; quando não dá para renovar, a tela
avisa e oferece reconectar. O servidor precisa estar cadastrado antes, e o cadastro ainda busca as
ferramentas sem login. Nada a configurar em instalações existentes. Crédito: @webtecnica.
