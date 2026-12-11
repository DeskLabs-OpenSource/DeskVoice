import { decryptSecret, encryptSecret, storableJsonText, type OrgQuery } from "@deskvoice/core";
import { z } from "zod";
import { MCP_OAUTH_MAX_SCOPES, McpOAuthError, refreshAccessToken, tokenExpired, type OAuthNet } from "./oauth";
import { WEBHOOK_MAX_TIMEOUT_SECONDS, WEBHOOK_MIN_TIMEOUT_SECONDS } from "../connectors/webhook-timeout";
import { readSetting } from "../settings";

/**
 * Os servidores MCP que o operador cadastrou, por organização. Fica em `settings`, como
 * `webhooks.allowed`, mas fora do mapa genérico de configuração: só as rotas próprias o gravam, e
 * o PUT genérico responde 404 para esta chave.
 */
export const MCP_SERVERS_KEY = "mcp.servers";

/** O cabeçalho que leva o segredo, quando o servidor não diz outro. */
export const MCP_DEFAULT_HEADER = "Authorization";

/** Cabeçalhos que o cliente monta e que o segredo não pode tomar. */
const RESERVED_HEADER = /^(host|content-.*|mcp-.*)$/i;

const storedTool = z.object({
  name: z.string().min(1),
  description: z.string().max(1000),
  inputSchema: z.record(z.string(), z.unknown()),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  allowed: z.boolean(),
  writes: z.boolean(),
  needsApproval: z.boolean(),
  supported: z.boolean(),
});

const storedOAuth = z.object({
  issuer: z.url({ protocol: /^https?$/ }),
  authorizationEndpoint: z.url({ protocol: /^https?$/ }),
  tokenEndpoint: z.url({ protocol: /^https?$/ }),
  registrationEndpoint: z.url({ protocol: /^https?$/ }).optional(),
  clientId: z.string().min(1).max(500),
  /** O recurso que o token vale (RFC 8707), como o servidor o declarou. */
  resource: z.url({ protocol: /^https?$/ }),
  scopes: z.array(z.string().max(200)).max(MCP_OAUTH_MAX_SCOPES),
  /** Cifrado com `encryptSecret`: `{ accessToken, refreshToken?, expiresAt?, scope? }`. */
  tokens: z.string().min(1).optional(),
});

const storedServer = z
  .object({
    slug: z.string().regex(/^[a-z0-9]{1,16}$/),
    label: z.string().min(1).max(60),
    url: z.url({ protocol: /^https?$/ }),
    headerName: z
      .string()
      .regex(/^[A-Za-z0-9-]{1,64}$/)
      .refine((name) => !RESERVED_HEADER.test(name))
      .optional(),
    /** Cifrado com `encryptSecret`. */
    secret: z.string().min(1).optional(),
    /** Presente quando o servidor é autenticado por OAuth: o token vira o cabeçalho no uso. */
    oauth: storedOAuth.optional(),
    timeoutSeconds: z.number().int().min(WEBHOOK_MIN_TIMEOUT_SECONDS).max(WEBHOOK_MAX_TIMEOUT_SECONDS).optional(),
    fetchedAt: z.iso.datetime({ offset: true }),
    tools: z.array(storedTool),
  })
  // Ferramenta fora do subconjunto nunca fica marcada, nem gravada por fora da tela.
  .refine((server) => server.tools.every((tool) => tool.supported || !tool.allowed));

const storedServers = z.array(storedServer).refine((servers) => new Set(servers.map((server) => server.slug)).size === servers.length);

export type McpToolSnapshot = z.infer<typeof storedTool>;

/** O que a renovação e a tela precisam do token, já decifrado. */
export interface McpOAuthTokens {
  accessToken: string;
  refreshToken?: string;
  /** ISO com fuso; ausente = o servidor não disse quando vence. */
  expiresAt?: string;
  scope?: string;
}

export interface RegisteredOAuth extends Omit<z.infer<typeof storedOAuth>, "tokens"> {
  tokens?: McpOAuthTokens;
}

export interface RegisteredMcpServer extends Omit<z.infer<typeof storedServer>, "secret" | "oauth"> {
  /** Já decifrado: o valor do cabeçalho `headerName`. Com OAuth, é `Bearer <token>`. */
  secret?: string;
  oauth?: RegisteredOAuth;
}

const storedTokens = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).optional(),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
  scope: z.string().optional(),
});

/** Lê os tokens cifrados da linha. Contrato quebrado é erro alto, como a lista fora da forma. */
function readTokens(encrypted: string, secretKey: Buffer): McpOAuthTokens {
  const parsed = storedTokens.safeParse(JSON.parse(decryptSecret(encrypted, secretKey)));
  if (!parsed.success) throw new Error(`Setting ${MCP_SERVERS_KEY} has malformed OAuth tokens: expected { accessToken, refreshToken?, expiresAt?, scope? }`);
  return parsed.data;
}

/** Os tokens prontos para gravar: quem cifra é esta função, para a linha do servidor nunca guardá-los em claro. */
export function encryptOAuthTokens(tokens: McpOAuthTokens, secretKey: Buffer): string {
  return encryptSecret(JSON.stringify(tokens), secretKey);
}

/** A lista como está gravada, ainda cifrada. Lista gravada fora da forma é erro alto. */
async function readStored(q: OrgQuery): Promise<z.infer<typeof storedServers>> {
  const value = await readSetting(q, MCP_SERVERS_KEY);
  if (value === null) return [];
  const parsed = storedServers.safeParse(value);
  if (!parsed.success) throw new Error(`Setting ${MCP_SERVERS_KEY} is malformed: expected [{ slug, label, url, headerName?, secret?, oauth?, timeoutSeconds?, fetchedAt, tools }] with unique slugs`);
  return parsed.data;
}

/** Os servidores MCP cadastrados na organização da transação. Lista gravada fora da forma é erro alto. */
export async function loadMcpServers(q: OrgQuery, secretKey: Buffer): Promise<RegisteredMcpServer[]> {
  return (await readStored(q)).map(({ oauth, ...server }) => {
    const secret = server.secret === undefined ? undefined : decryptSecret(server.secret, secretKey);
    if (oauth === undefined) return { ...server, secret };
    const { tokens, ...metadata } = oauth;
    const read = tokens === undefined ? undefined : readTokens(tokens, secretKey);
    // O token vira o cabeçalho que o cliente já monta, com valor literal: `Bearer <token>`.
    const bearer = read === undefined ? undefined : `Bearer ${read.accessToken}`;
    return {
      ...server,
      secret: bearer ?? secret,
      headerName: bearer === undefined ? server.headerName : MCP_DEFAULT_HEADER,
      oauth: { ...metadata, ...(read !== undefined && { tokens: read }) },
    };
  });
}

/**
 * Serializa as gravações dos servidores MCP de uma organização até o fim da transação: a tela e a
 * renovação do token passam por ela. Um `FOR UPDATE` na leitura não bastaria: antes do primeiro servidor
 * a linha de `settings` não existe, e duas criações leriam a lista vazia e a segunda sobrescreveria a
 * primeira. A trava vale também sem linha.
 */
export const lockMcpServers = (q: OrgQuery): Promise<number> =>
  q.exec("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`deskvoice:${MCP_SERVERS_KEY}:${q.organizationId}`]);

/** O token vencido não pôde ser renovado. A mensagem diz o motivo ao operador, nunca um token. */
export class McpTokenRenewalError extends Error {
  override name = "McpTokenRenewalError";
}

/** O que a renovação precisa para ler e gravar a linha: a chave da cifra e uma transação curta da organização. */
export interface McpTokenStore {
  secretKey: Buffer;
  transaction<T>(fn: (q: OrgQuery) => Promise<T>): Promise<T>;
}

/**
 * Grava o token renovado na linha do servidor, com a trava da lista. Só grava se o servidor ainda existe
 * com o mesmo endereço e se o token guardado ainda é o que foi lido antes da renovação: uma renovação
 * concorrente não regrava por cima de um token mais novo. Os outros servidores ficam como estão, cifrados.
 * Devolve se gravou.
 */
export async function saveRenewedTokens(
  q: OrgQuery,
  secretKey: Buffer,
  server: Pick<RegisteredMcpServer, "slug" | "url">,
  read: McpOAuthTokens,
  renewed: McpOAuthTokens,
  now: Date,
): Promise<boolean> {
  await lockMcpServers(q);
  const list = await readStored(q);
  const target = list.find((item) => item.slug === server.slug);
  const oauth = target?.oauth;
  if (target?.url !== server.url || oauth?.tokens === undefined || readTokens(oauth.tokens, secretKey).accessToken !== read.accessToken) return false;
  const next = list.map((item) => (item === target ? { ...item, oauth: { ...oauth, tokens: encryptOAuthTokens(renewed, secretKey) } } : item));
  await q.exec("update settings set value = $3, updated_at = $4 where organization_id = $1 and key = $2", [q.organizationId, MCP_SERVERS_KEY, storableJsonText(next), now]);
  return true;
}

const withTokens = (server: RegisteredMcpServer, oauth: RegisteredOAuth, tokens: McpOAuthTokens): RegisteredMcpServer => ({
  ...server,
  headerName: MCP_DEFAULT_HEADER,
  secret: `Bearer ${tokens.accessToken}`,
  oauth: { ...oauth, tokens },
});

/** O token guardado agora, se o servidor ainda existe com o mesmo endereço. Outra ligação pode tê-lo renovado. */
const storedTokensOf = (store: McpTokenStore, server: RegisteredMcpServer): Promise<McpOAuthTokens | undefined> =>
  store.transaction(async (q) => {
    const found = (await loadMcpServers(q, store.secretKey)).find((item) => item.slug === server.slug);
    return found?.url === server.url ? found.oauth?.tokens : undefined;
  });

const disconnected = (server: RegisteredMcpServer): McpTokenRenewalError =>
  new McpTokenRenewalError(`the OAuth connection of MCP server "${server.slug}" was removed or changed during the call; it was not renewed`);

/** O motivo da recusa, para o operador: do erro de OAuth a mensagem e o código, de outro só o nome. */
const reasonOf = (error: unknown): string =>
  error instanceof McpOAuthError ? `${error.message}${error.code === undefined ? "" : ` (${error.code})`}` : error instanceof Error ? error.name : "unknown error";

/**
 * O servidor com um token que vale em `now`. O vencido (ou que vence na margem do `tokenExpired`) é
 * renovado pelo `refresh_token`, e o novo é gravado cifrado (`saveRenewedTokens`). Nenhum pedido sai com
 * transação aberta: lê o guardado, renova fora de transação e grava numa transação curta. Sem
 * `refresh_token` novo, o antigo fica. A falha é `McpTokenRenewalError`, sem token na mensagem.
 */
export async function renewMcpTokens(server: RegisteredMcpServer, store: McpTokenStore, net: OAuthNet, now: Date): Promise<RegisteredMcpServer> {
  const oauth = server.oauth;
  if (oauth === undefined) return server;
  // Vale só a conexão que ainda está na linha: apagado, endereço mudado ou OAuth trocado por segredo durante
  // a ligação, a ferramenta para aqui, sem renovar o que o operador desligou.
  const read = await storedTokensOf(store, server);
  if (read === undefined) throw disconnected(server);
  if (!tokenExpired(read, now)) return withTokens(server, oauth, read);
  const refreshToken = read.refreshToken;
  if (refreshToken === undefined) throw new McpTokenRenewalError(`the OAuth token of MCP server "${server.slug}" expired and there is no refresh token; connect the server again`);
  let renewed: McpOAuthTokens;
  try {
    const metadata = { issuer: oauth.issuer, authorizationEndpoint: oauth.authorizationEndpoint, tokenEndpoint: oauth.tokenEndpoint, scopesSupported: oauth.scopes };
    renewed = { refreshToken, ...(await refreshAccessToken(metadata, { clientId: oauth.clientId, refreshToken, resource: oauth.resource }, net, now)) };
  } catch (error) {
    // Outra ligação renovou no meio, e o servidor de autorização já recusa o `refresh_token` que ela trocou.
    const after = await storedTokensOf(store, server);
    if (after !== undefined && after.accessToken !== read.accessToken && !tokenExpired(after, now)) return withTokens(server, oauth, after);
    throw new McpTokenRenewalError(`the OAuth token of MCP server "${server.slug}" expired and could not be renewed: ${reasonOf(error)}`);
  }
  const saved = await store.transaction((q) => saveRenewedTokens(q, store.secretKey, server, read, renewed, now));
  // Não gravou: outra ligação renovou antes (o token desta vale igual) ou a conexão saiu da linha no meio.
  if (!saved && (await storedTokensOf(store, server)) === undefined) throw disconnected(server);
  return withTokens(server, oauth, renewed);
}
