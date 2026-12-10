import { decryptSecret, encryptSecret, type OrgQuery } from "@deskvoice/core";
import { z } from "zod";
import { MCP_OAUTH_MAX_SCOPES, tokenExpired } from "./oauth";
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
  /** `true` quando o token guardado já venceu: a tela oferece reconectar antes de a ligação descobrir. */
  oauthExpired?: boolean;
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

/** Os servidores MCP cadastrados na organização da transação. Lista gravada fora da forma é erro alto. */
export async function loadMcpServers(q: OrgQuery, secretKey: Buffer): Promise<RegisteredMcpServer[]> {
  const value = await readSetting(q, MCP_SERVERS_KEY);
  if (value === null) return [];
  const parsed = storedServers.safeParse(value);
  if (!parsed.success) throw new Error(`Setting ${MCP_SERVERS_KEY} is malformed: expected [{ slug, label, url, headerName?, secret?, oauth?, timeoutSeconds?, fetchedAt, tools }] with unique slugs`);
  return parsed.data.map(({ oauth, ...server }) => {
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
      ...(read !== undefined && { oauthExpired: tokenExpired(read) }),
    };
  });
}
