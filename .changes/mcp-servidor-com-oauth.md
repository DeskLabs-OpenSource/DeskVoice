---
impact: new_capability
section: added
title: Servidores MCP com autorização OAuth
---

Servidor MCP que só aceita OAuth agora pode ser cadastrado: o painel descobre os metadados do serviço e do servidor de autorização, registra o cliente quando o servidor oferece registro dinâmico e devolve a URL de autorização para o navegador do operador; o código volta pelo callback, é trocado por token com PKCE (S256) e o token fica guardado cifrado na linha do servidor, que passa a levá-lo no cabeçalho das chamadas e a renová-lo pelo token de renovação quando vencer. Quem já usa segredo digitado não muda nada: o OAuth é opcional por servidor. Crédito: @webtecnica.
