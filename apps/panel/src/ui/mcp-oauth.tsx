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

/** A confirmação ou a falha da volta do OAuth. O motivo de fora nunca aparece: só a frase do dicionário. */
export function McpOAuthReturnNotice({ back, servers }: { back: McpOAuthReturn; servers: McpServer[] }) {
  const t = useDict(ptBR, en, es);
  if (back.connected) {
    const label = servers.find((server) => server.slug === back.slug)?.label;
    return <Notice tone="ok">{label === undefined ? t.oauthBackConnectedUnknown : fill(t.oauthBackConnected, { label })}</Notice>;
  }
  return <Notice tone="fail">{Object.hasOwn(t.oauthBack, back.reason) ? t.oauthBack[back.reason as keyof typeof t.oauthBack] : t.oauthBackUnknown}</Notice>;
}
