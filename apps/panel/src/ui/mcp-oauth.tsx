"use client";

import { fill } from "../i18n/locales";
import en from "../i18n/en/mcp";
import es from "../i18n/es/mcp";
import ptBR from "../i18n/pt-BR/mcp";
import { useDict } from "../i18n/provider";
import { Button, Notice } from "./kit";
import type { McpServer } from "./types";

/** Os parâmetros com que a volta do OAuth (`GET /api/v1/mcp-oauth/callback`) chega à tela de integrações. */
const RETURN_KEYS = ["mcp", "servidor", "motivo"] as const;

/** O que a volta do OAuth deixou na barra de endereço. `reason` é texto de fora: só serve de chave de dicionário. */
export type McpOAuthReturn = { connected: true; slug: string } | { connected: false; reason: string };

/** Lê a volta do OAuth e devolve o endereço sem os parâmetros dela, para a barra não guardá-los. */
export function readOAuthReturn(href: string): { back: McpOAuthReturn; cleaned: string } | null {
  const url = new URL(href);
  const kind = url.searchParams.get("mcp");
  if (kind !== "conectado" && kind !== "erro") return null;
  const back: McpOAuthReturn = kind === "conectado" ? { connected: true, slug: url.searchParams.get("servidor") ?? "" } : { connected: false, reason: url.searchParams.get("motivo") ?? "" };
  for (const key of RETURN_KEYS) url.searchParams.delete(key);
  return { back, cleaned: `${url.pathname}${url.search}${url.hash}` };
}

/** O botão e o aviso do OAuth de um servidor. Venceu sem `refresh_token`: só reconectando. */
export function oauthState(oauth: McpServer["oauth"]): { button: "connect" | "reconnect"; expired: boolean } {
  return { button: oauth?.connected === true ? "reconnect" : "connect", expired: oauth?.connected === true && oauth.expired && !oauth.renewable };
}

/** A conexão OAuth de um servidor da lista: o estado e o botão de conectar. A sessão de suporte vê o botão desativado, com o porquê. */
export function McpOAuthConnect({ server, support, busy, onConnect }: { server: McpServer; support: boolean; busy: boolean; onConnect: () => void }) {
  const t = useDict(ptBR, en, es);
  const { button, expired } = oauthState(server.oauth);
  const oauth = server.oauth;
  return (
    <div className="grid gap-2" data-testid={`mcp-oauth-${server.slug}`}>
      {oauth?.connected && !expired ? (
        <p className="text-[0.87rem] text-muted">
          {fill(t.oauthConnected, { issuer: oauth.issuer ?? "" })}
          {oauth.scopes.length > 0 ? ` · ${fill(t.oauthScopes, { scopes: oauth.scopes.join(", ") })}` : null}
        </p>
      ) : null}
      {expired ? <Notice tone="warn">{t.oauthExpired}</Notice> : null}
      <div>
        <Button variant="ghost" disabled={support} busy={busy} onClick={onConnect}>
          {button === "reconnect" ? t.oauthReconnect : t.oauthConnect}
        </Button>
      </div>
      {support ? <p className="text-[0.87rem] text-muted">{t.oauthSupport}</p> : null}
    </div>
  );
}

/** A busca sem ferramentas: o servidor não oferece nenhuma, ou pede login OAuth antes de listar. */
export function McpNoTools({ oauthRequired }: { oauthRequired: boolean }) {
  const t = useDict(ptBR, en, es);
  return oauthRequired ? <Notice tone="warn">{t.oauthRequired}</Notice> : <p className="text-muted">{t.toolsNone}</p>;
}

/**
 * A confirmação ou a falha da volta do OAuth. O motivo de fora nunca aparece: só a frase do dicionário. A
 * confirmação só vale se a lista mostra o servidor conectado; antes de a lista chegar, nada aparece. O servidor
 * conectado sem ferramentas no retrato ganha o passo seguinte: buscar de novo.
 */
export function McpOAuthReturnNotice({ back, servers }: { back: McpOAuthReturn; servers: McpServer[] | undefined }) {
  const t = useDict(ptBR, en, es);
  if (back.connected) {
    if (servers === undefined) return null;
    const server = servers.find((item) => item.slug === back.slug);
    if (server?.oauth?.connected !== true) return <Notice tone="warn">{t.oauthBackUnconfirmed}</Notice>;
    return (
      <Notice tone="ok">
        {fill(t.oauthBackConnected, { label: server.label })}
        {server.tools.length === 0 ? ` ${t.oauthBackLookTools}` : null}
      </Notice>
    );
  }
  return <Notice tone="fail">{Object.hasOwn(t.oauthBack, back.reason) ? t.oauthBack[back.reason as keyof typeof t.oauthBack] : t.oauthBackUnknown}</Notice>;
}
