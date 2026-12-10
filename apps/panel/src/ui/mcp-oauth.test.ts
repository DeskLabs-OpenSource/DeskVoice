import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../i18n/en/mcp";
import es from "../i18n/es/mcp";
import { LocaleProvider } from "../i18n/provider";
import ptBR from "../i18n/pt-BR/mcp";
import { McpOAuthConnect, McpOAuthReturnNotice, oauthState, readOAuthReturn, type McpOAuthReturn } from "./mcp-oauth";
import type { McpServer } from "./types";

const LOCALES = [["pt-BR", ptBR], ["en", en], ["es", es]] as const;

const base: McpServer = {
  slug: "erp",
  label: "ERP da loja",
  url: "https://mcp.example.com/mcp",
  headerName: "Authorization",
  secret: { configured: false },
  timeoutSeconds: 10,
  fetchedAt: "2026-12-10T12:00:00.000Z",
  tools: [],
  agents: [],
};
const oauth = { connected: true, expired: false, renewable: true, issuer: "https://auth.example.com", scopes: ["mcp:read"], canRegister: true };
const connected: McpServer = { ...base, oauth };
const renewable: McpServer = { ...base, oauth: { ...oauth, expired: true } };
const dead: McpServer = { ...base, oauth: { ...oauth, expired: true, renewable: false } };

const fill = (template: string, values: Record<string, string>): string => template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const connectHtml = (locale: "pt-BR" | "en" | "es", server: McpServer, support = false): string =>
  renderToStaticMarkup(createElement(LocaleProvider, { locale, children: createElement(McpOAuthConnect, { server, support, busy: false, onConnect: () => undefined }) }));
const backText = (locale: "pt-BR" | "en" | "es", back: McpOAuthReturn): string =>
  text(renderToStaticMarkup(createElement(LocaleProvider, { locale, children: createElement(McpOAuthReturnNotice, { back, servers: [connected] }) })));

describe("o botão do OAuth em cada estado", () => {
  it("sem conexão: Conectar com OAuth, sem aviso de vencido", () => {
    expect(oauthState(undefined)).toEqual({ button: "connect", expired: false });
    for (const [locale, t] of LOCALES) {
      const html = text(connectHtml(locale, base));
      expect(html).toContain(t.oauthConnect);
      expect(html).not.toContain(t.oauthReconnect);
      expect(html).not.toContain(t.oauthExpired);
    }
  });

  it("conectado: Reconectar, com o emissor e as permissões", () => {
    expect(oauthState(oauth)).toEqual({ button: "reconnect", expired: false });
    for (const [locale, t] of LOCALES) {
      const html = text(connectHtml(locale, connected));
      expect(html).toContain(t.oauthReconnect);
      expect(html).toContain(fill(t.oauthConnected, { issuer: "https://auth.example.com" }));
      expect(html).toContain(fill(t.oauthScopes, { scopes: "mcp:read" }));
      expect(html).not.toContain(t.oauthExpired);
    }
  });

  it("vencido com renovação: continua conectado, a renovação acontece no uso", () => {
    expect(oauthState(renewable.oauth)).toEqual({ button: "reconnect", expired: false });
    expect(text(connectHtml("pt-BR", renewable))).not.toContain(ptBR.oauthExpired);
  });

  it("vencido sem renovação: diz que venceu e oferece reconectar", () => {
    expect(oauthState(dead.oauth)).toEqual({ button: "reconnect", expired: true });
    for (const [locale, t] of LOCALES) {
      const html = text(connectHtml(locale, dead));
      expect(html).toContain(t.oauthExpired);
      expect(html).toContain(t.oauthReconnect);
      expect(html).not.toContain(fill(t.oauthConnected, { issuer: "https://auth.example.com" }));
    }
  });

  it("sessão de suporte: o botão fica desativado e a tela diz por quê", () => {
    for (const [locale, t] of LOCALES) {
      const html = connectHtml(locale, base, true);
      expect(html).toMatch(/<button[^>]* disabled=""/);
      expect(text(html)).toContain(t.oauthSupport);
      expect(connectHtml(locale, base)).not.toMatch(/<button[^>]* disabled=""/);
      expect(text(connectHtml(locale, base))).not.toContain(t.oauthSupport);
    }
  });
});

describe("a volta do OAuth", () => {
  it("lê a confirmação e o erro, e tira da barra só os parâmetros dela", () => {
    expect(readOAuthReturn("https://painel.example.com/settings/integrations?mcp=conectado&servidor=erp")).toEqual({ back: { connected: true, slug: "erp" }, cleaned: "/settings/integrations" });
    expect(readOAuthReturn("https://painel.example.com/settings/integrations?x=1&mcp=erro&motivo=access_denied#a")).toEqual({
      back: { connected: false, reason: "access_denied" },
      cleaned: "/settings/integrations?x=1#a",
    });
    expect(readOAuthReturn("https://painel.example.com/settings/integrations")).toBeNull();
    expect(readOAuthReturn("https://painel.example.com/settings/integrations?mcp=outro&motivo=x")).toBeNull();
  });

  it("a confirmação nomeia o servidor da lista; slug desconhecido não vira texto na tela", () => {
    for (const [locale, t] of LOCALES) {
      expect(backText(locale, { connected: true, slug: "erp" })).toContain(fill(t.oauthBackConnected, { label: "ERP da loja" }));
      const spoofed = backText(locale, { connected: true, slug: "<b>golpe</b>" });
      expect(spoofed).toContain(t.oauthBackConnectedUnknown);
      expect(spoofed).not.toContain("golpe");
    }
  });

  it("cada motivo conhecido tem a própria frase, nos três idiomas", () => {
    for (const [locale, t] of LOCALES) {
      for (const [code, phrase] of Object.entries(t.oauthBack)) {
        const shown = backText(locale, { connected: false, reason: code });
        expect(shown).toContain(phrase);
        expect(shown).not.toContain(t.oauthBackUnknown);
        expect(shown).not.toContain(code);
      }
    }
  });

  it("os motivos que as rotas e o cliente devolvem estão todos no dicionário", () => {
    // A volta (`mcp-oauth/callback`), `requireSession`, `finishOAuth`, `saveOAuth` e o `error` do servidor de autorização (RFC 6749, 4.1.2.1).
    const emitted = [
      "pedido_incompleto",
      "unauthenticated",
      "organization_suspended",
      "invalid_state",
      "session_mismatch",
      "oauth_exchange_failed",
      "mcp_server_changed",
      "access_denied",
      "invalid_request",
      "unauthorized_client",
      "unsupported_response_type",
      "invalid_scope",
      "server_error",
      "temporarily_unavailable",
    ];
    expect(Object.keys(ptBR.oauthBack).sort()).toEqual([...emitted].sort());
  });

  it("motivo desconhecido cai na frase genérica, e o texto de fora nunca aparece cru", () => {
    for (const [locale, t] of LOCALES) {
      for (const reason of ["erro", "Clique em evil.example para continuar", "<script>x</script>", "toString", "__proto__", ""]) {
        const shown = backText(locale, { connected: false, reason });
        expect(shown).toContain(t.oauthBackUnknown);
        if (reason !== "") expect(shown).not.toContain(reason);
      }
    }
  });
});

describe("os três dicionários", () => {
  it("têm as mesmas chaves do OAuth, sem frase vazia", () => {
    const keys = (dict: typeof ptBR) => Object.keys(dict).filter((key) => key.startsWith("oauth") || key === "secretOAuth").sort();
    expect(keys(en)).toEqual(keys(ptBR));
    expect(keys(es)).toEqual(keys(ptBR));
    expect(Object.keys(en.oauthBack).sort()).toEqual(Object.keys(ptBR.oauthBack).sort());
    expect(Object.keys(es.oauthBack).sort()).toEqual(Object.keys(ptBR.oauthBack).sort());
    for (const dict of [ptBR, en, es]) for (const phrase of Object.values(dict.oauthBack)) expect(phrase.trim()).not.toBe("");
  });
});
