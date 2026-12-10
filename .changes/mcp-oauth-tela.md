---
impact: new_capability
section: added
title: Servidores MCP que pedem login OAuth se conectam pela tela de integrações
---

Agora dá para conectar servidores MCP que pedem login OAuth, pela tela de integrações: em
Configurações → Integrações, cada servidor cadastrado tem o botão Conectar com OAuth, que leva à
autorização do servidor e volta com a confirmação ou com o motivo da falha. O servidor precisa
oferecer por https os metadados de autorização e o registro dinâmico de cliente, pelo qual o
DeskVoice se registra sozinho; o guia de servidores de ferramentas (MCP) lista o que é pedido. O
endereço de volta fica no endereço público do painel, e numa instalação sem domínio, com o painel em
http, o servidor de autorização pode recusá-lo. O acesso fica guardado cifrado e é renovado sozinho
quando vence, se o servidor permitir; quando não dá para renovar, a tela avisa e oferece reconectar.
O servidor que pede login já na lista de ferramentas se cadastra sem ferramentas e é conectado em
seguida, e Buscar de novo traz as ferramentas com o acesso do OAuth. Nada a configurar em
instalações existentes. Aguardando prova real: o fluxo foi testado com um servidor de autorização
simulado, e nenhum navegador real nem servidor de autorização real passou por ele. Crédito: @webtecnica.
