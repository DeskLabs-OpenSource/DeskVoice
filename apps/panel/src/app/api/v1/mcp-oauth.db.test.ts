import { encryptSecret, storableJsonText, withOrg } from "@deskvoice/core";
import { MCP_SERVERS_KEY, loadMcpServers } from "@deskvoice/tools/mcp-servers";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { fakeOAuth, OAUTH_CLIENT_ID, OAUTH_RESOURCE, type FakeOAuth } from "../../../../../../packages/tools/test/oauth-server";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { GET as callback } from "./mcp-oauth/callback/route";
import { POST as start } from "./mcp-servers/[slug]/oauth/start/route";

/**
 * O fluxo OAuth dos servidores MCP pelas rotas do painel. O servidor de autorização é o falso de
 * `packages/tools/test/oauth-server.ts`, ligado ao `fetch` do painel: a descoberta, o registro e a troca
 * passam pela `safeFetch` de verdade.
 */
const panel = startPanel();
afterAll(() => panel.close());

const AUTH = "https://painel.example.com/api/v1/mcp-oauth/callback";
let oauth: FakeOAuth;
const serve = (fake: FakeOAuth): void => {
  oauth = fake;
  panel.voice.respond = (url, init) => fake.fetch(url, init);
};
beforeEach(() => serve(fakeOAuth({ expectCode: "codigo-1", issueRefresh: true, expiresIn: 3600 })));

const settingsOf = (org: string) => withOrg(panel.app, org, (q) => q.one<{ value: unknown }>("select value from settings where key = $1", [MCP_SERVERS_KEY]));
const serversOf = (org: string) => withOrg(panel.app, org, (q) => loadMcpServers(q, panel.deps.secretKey));

async function scene(label: string, secret?: string, url = OAUTH_RESOURCE) {
  const org = await createOrganization(panel.app, `OAuth ${label}`);
  const admin = await createUser(panel.app, org, "admin");
  const operator = await createUser(panel.app, org, "operator");
  await withOrg(panel.app, org, (q) =>
    q.exec(
      `insert into settings (organization_id, key, value, secret, updated_at) values ($1, $2, $3, true, now())
       on conflict (organization_id, key) do update set value = excluded.value, secret = excluded.secret, updated_at = excluded.updated_at`,
      [org, MCP_SERVERS_KEY, storableJsonText([{ slug: "erp", label: "ERP da loja", url, ...(secret !== undefined && { secret: encryptSecret(secret, panel.deps.secretKey) }), fetchedAt: panel.clock.at.toISOString(), tools: [] }])],
    ),
  );
  return { org, admin, operator };
}

async function started(admin: { cookie: string }) {
  const result = await call(start, { method: "POST", cookie: admin.cookie, params: { slug: "erp" }, body: {} });
  expect(result.ok).toBe(true);
  const target = new URL((result.data as { authorizeUrl: string }).authorizeUrl);
  return { target, state: target.searchParams.get("state") ?? "" };
}

describe("começar o fluxo", () => {
  it("devolve a URL de autorização com PKCE, recurso e estado que aponta a organização", async () => {
    const { org, admin } = await scene("início");
    const { target, state } = await started(admin);
    expect(`${target.origin}${target.pathname}`).toBe("https://auth.example.com/authorize");
    expect(Object.fromEntries(target.searchParams)).toMatchObject({
      response_type: "code",
      client_id: OAUTH_CLIENT_ID,
      code_challenge_method: "S256",
      resource: OAUTH_RESOURCE,
      redirect_uri: `${panel.deps.publicUrl}/api/v1/mcp-oauth/callback`,
    });
    expect(target.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state.endsWith(`.${org}`)).toBe(true);
    // O verificador fica guardado cifrado: nem no pendente ele aparece em claro.
    const pending = (await withOrg(panel.app, org, (q) => q.one<{ value: unknown }>("select value from settings where key = $1", ["mcp.oauthPending"])))?.value;
    expect(JSON.stringify(pending)).not.toContain(target.searchParams.get("code_challenge"));
    expect(JSON.stringify(pending)).not.toContain('"verifier":"[A-Za-z0-9_-]{43}"');
  });

  it("operador não começa o fluxo", async () => {
    const { operator } = await scene("papel");
    const result = await call(start, { method: "POST", cookie: operator.cookie, params: { slug: "erp" }, body: {} });
    expect(result.status).toBe(403);
  });

  it("servidor que não publica autorização é recusa explicada, não erro de servidor", async () => {
    const { admin } = await scene("sem-metadado", undefined, "https://sem-metadado.example.com/mcp");
    serve(fakeOAuth());
    const result = await call(start, { method: "POST", cookie: admin.cookie, params: { slug: "erp" }, body: {} });
    expect(result.status).toBe(400);
    expect(result.code).toBe("oauth_unavailable");
  });
});

describe("concluir o fluxo", () => {
  it("troca o código, grava o token cifrado e o servidor passa a usá-lo", async () => {
    const { org, admin } = await scene("conclusão", "segredo-antigo");
    const { state } = await started(admin);
    const response = await callback(new Request(`${AUTH}?code=codigo-1&state=${encodeURIComponent(state)}`));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("mcp=conectado");
    expect(response.headers.get("location")).toContain("servidor=erp");
    // A troca levou o verificador e o recurso, e o segredo antigo saiu da linha.
    const exchange = new URLSearchParams(oauth.requests.find((request) => request.url === "https://auth.example.com/token")?.body ?? "");
    expect(Object.fromEntries(exchange)).toMatchObject({ grant_type: "authorization_code", code: "codigo-1", resource: OAUTH_RESOURCE });
    expect(exchange.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{64}$/);
    // Na linha, nada de token em claro.
    const stored = JSON.stringify((await settingsOf(org))?.value);
    expect(stored).not.toContain("tok-de-acesso");
    expect(stored).not.toContain("segredo-antigo");
    const server = (await serversOf(org))[0];
    expect(server?.oauth?.tokens).toMatchObject({ accessToken: "tok-de-acesso", refreshToken: "tok-de-renovacao" });
    expect(server?.oauth?.issuer).toBe("https://auth.example.com");
    expect(server?.secret).toBe("Bearer tok-de-acesso");
    expect(server?.oauthExpired).toBe(false);
  });

  it("o mesmo estado não troca um segundo código", async () => {
    const { admin } = await scene("uso-único");
    const { state } = await started(admin);
    const first = await callback(new Request(`${AUTH}?code=codigo-1&state=${encodeURIComponent(state)}`));
    expect(first.headers.get("location")).toContain("mcp=conectado");
    const again = await callback(new Request(`${AUTH}?code=codigo-1&state=${encodeURIComponent(state)}`));
    expect(again.status).toBe(303);
    expect(again.headers.get("location")).toContain("motivo=invalid_state");
    expect(oauth.requests.filter((request) => request.url === "https://auth.example.com/token")).toHaveLength(1);
  });

  it("estado inventado não troca nada e não grava conexão", async () => {
    const { org, admin } = await scene("estado-falso");
    await started(admin);
    const response = await callback(new Request(`${AUTH}?code=codigo-1&state=${encodeURIComponent(`inventado.${org}`)}`));
    expect(response.headers.get("location")).toContain("motivo=invalid_state");
    expect((await serversOf(org))[0]?.oauth).toBeUndefined();
  });

  it("servidor de autorização recusando o código vira motivo na volta, sem vazar token", async () => {
    const { org, admin } = await scene("código-errado");
    const { state } = await started(admin);
    const response = await callback(new Request(`${AUTH}?code=outro-codigo&state=${encodeURIComponent(state)}`));
    expect(response.headers.get("location")).toContain("motivo=oauth_exchange_failed");
    expect(response.headers.get("location")).not.toContain("tok-");
    expect((await serversOf(org))[0]?.oauth).toBeUndefined();
  });

  it("o navegador voltando com erro não chama o servidor de autorização", async () => {
    const { admin } = await scene("recusado");
    await started(admin);
    const before = oauth.requests.length;
    const response = await callback(new Request(`${AUTH}?error=access_denied`));
    expect(response.headers.get("location")).toContain("mcp=erro");
    expect(response.headers.get("location")).toContain("motivo=access_denied");
    expect(oauth.requests.length).toBe(before);
  });
});
