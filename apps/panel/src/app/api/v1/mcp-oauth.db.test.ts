import { encryptSecret, storableJsonText, withOrg } from "@deskvoice/core";
import { MCP_SERVERS_KEY, loadMcpServers } from "@deskvoice/tools/mcp-servers";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeMcp } from "../../../../../../packages/tools/test/mcp-server";
import { fakeOAuth, OAUTH_CLIENT_ID, OAUTH_RESOURCE, type FakeOAuth } from "../../../../../../packages/tools/test/oauth-server";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { oauthView } from "../../../server/mcp-servers";
import { GET as callback } from "./mcp-oauth/callback/route";
import { GET as list } from "./mcp-servers/route";
import { DELETE as remove, PUT as save } from "./mcp-servers/[slug]/route";
import { POST as start } from "./mcp-servers/[slug]/oauth/start/route";
import { POST as refresh } from "./mcp-servers/[slug]/refresh/route";
import { POST as discover } from "./mcp-servers/discover/route";

/**
 * O fluxo OAuth dos servidores MCP pelas rotas do painel. O servidor de autorização é o falso de
 * `packages/tools/test/oauth-server.ts`, ligado ao `fetch` do painel: a descoberta, o registro e a troca
 * passam pela `safeFetch` de verdade.
 */
const panel = startPanel();
const START = panel.clock.at;
afterAll(() => panel.close());

const AUTH = "https://painel.example.com/api/v1/mcp-oauth/callback";
let oauth: FakeOAuth;
const serve = (fake: FakeOAuth): void => {
  oauth = fake;
  panel.voice.respond = (url, init) => fake.fetch(url, init);
};
beforeEach(() => serve(fakeOAuth({ expectCode: "codigo-1", issueRefresh: true, expiresIn: 3600 })));

/** O navegador voltando do servidor de autorização, com o cookie da sessão do painel (SameSite=Lax o leva). */
const backTo = (state: string, cookie: string | undefined, code = "codigo-1") =>
  callback(new Request(`${AUTH}?code=${code}&state=${encodeURIComponent(state)}`, { headers: cookie === undefined ? {} : { cookie } }));
const tokenRequests = () => oauth.requests.filter((request) => request.url === "https://auth.example.com/token");
const pendingOf = (org: string) => withOrg(panel.app, org, (q) => q.one<{ value: unknown }>("select value from settings where key = $1", ["mcp.oauthPending"]));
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
    const pending = (await pendingOf(org))?.value;
    expect(JSON.stringify(pending)).not.toContain(target.searchParams.get("code_challenge"));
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

  it("metadado que descreve outro endereço volta com o código da recusa, para a tela ter a frase dela", async () => {
    const { admin } = await scene("outro-recurso");
    serve(fakeOAuth({ resourcePatch: { resource: "https://outro.example.com/mcp" } }));
    const result = await call(start, { method: "POST", cookie: admin.cookie, params: { slug: "erp" }, body: {} });
    expect([result.status, result.code]).toEqual([400, "resource_mismatch"]);
  });
});

describe("concluir o fluxo", () => {
  it("troca o código, grava o token cifrado e o servidor passa a usá-lo", async () => {
    const { org, admin } = await scene("conclusão", "segredo-antigo");
    const { state } = await started(admin);
    const pending = JSON.stringify((await pendingOf(org))?.value);
    const response = await backTo(state, admin.cookie);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("mcp=conectado");
    expect(response.headers.get("location")).toContain("servidor=erp");
    // A troca levou o verificador e o recurso, e o segredo antigo saiu da linha.
    const exchange = new URLSearchParams(oauth.requests.find((request) => request.url === "https://auth.example.com/token")?.body ?? "");
    expect(Object.fromEntries(exchange)).toMatchObject({ grant_type: "authorization_code", code: "codigo-1", resource: OAUTH_RESOURCE });
    expect(exchange.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{64}$/);
    // O verificador ficou guardado cifrado: o pendente não o tinha em claro, e ele saiu da lista depois da volta.
    expect(pending).not.toContain(exchange.get("code_verifier"));
    expect(await pendingOf(org)).toBeNull();
    // Na linha, nada de token em claro.
    const stored = JSON.stringify((await settingsOf(org))?.value);
    expect(stored).not.toContain("tok-de-acesso");
    expect(stored).not.toContain("segredo-antigo");
    const server = (await serversOf(org))[0];
    expect(server?.oauth?.tokens).toMatchObject({ accessToken: "tok-de-acesso", refreshToken: "tok-de-renovacao" });
    expect(server?.oauth?.issuer).toBe("https://auth.example.com");
    expect(server?.secret).toBe("Bearer tok-de-acesso");
    // O vencimento conta pelo relógio da instalação, que é o mesmo que calculou o `expiresAt`.
    expect(server === undefined ? undefined : oauthView(server, panel.deps.clock.now())?.expired).toBe(false);
  });

  it("o mesmo estado não troca um segundo código", async () => {
    const { admin } = await scene("uso-único");
    const { state } = await started(admin);
    const first = await backTo(state, admin.cookie);
    expect(first.headers.get("location")).toContain("mcp=conectado");
    const again = await backTo(state, admin.cookie);
    expect(again.status).toBe(303);
    expect(again.headers.get("location")).toContain("motivo=invalid_state");
    expect(tokenRequests()).toHaveLength(1);
  });

  it("o estado vale uma vez mesmo quando a primeira troca falhou: o operador recomeça", async () => {
    const { org, admin } = await scene("falhou-uma-vez");
    const { state } = await started(admin);
    const failed = await backTo(state, admin.cookie, "outro-codigo");
    expect(failed.headers.get("location")).toContain("motivo=oauth_exchange_failed");
    const again = await backTo(state, admin.cookie);
    expect(again.headers.get("location")).toContain("motivo=invalid_state");
    expect(tokenRequests()).toHaveLength(1);
    expect((await serversOf(org))[0]?.oauth).toBeUndefined();
  });

  it("dois callbacks ao mesmo tempo com o mesmo estado fazem uma troca só", async () => {
    const { org, admin } = await scene("simultâneos");
    const { state } = await started(admin);
    const back = () => backTo(state, admin.cookie);
    const locations = (await Promise.all([back(), back()])).map((response) => response.headers.get("location") ?? "");
    expect(tokenRequests()).toHaveLength(1);
    expect(locations.filter((location) => location.includes("mcp=conectado"))).toHaveLength(1);
    expect(locations.filter((location) => location.includes("motivo=invalid_state"))).toHaveLength(1);
    expect((await serversOf(org))[0]?.oauth?.tokens?.accessToken).toBe("tok-de-acesso");
  });

  it("o endereço do servidor mudou durante a autorização: o token não é gravado", async () => {
    const { org, admin } = await scene("endereço-mudou");
    const { state } = await started(admin);
    await withOrg(panel.app, org, (q) =>
      q.exec(
        "update settings set value = $2 where key = $1",
        [MCP_SERVERS_KEY, storableJsonText([{ slug: "erp", label: "ERP da loja", url: "https://outro.example.com/mcp", fetchedAt: panel.clock.at.toISOString(), tools: [] }])],
      ),
    );
    const response = await backTo(state, admin.cookie);
    expect(response.headers.get("location")).toContain("motivo=mcp_server_changed");
    expect((await serversOf(org))[0]?.oauth).toBeUndefined();
  });

  it("estado inventado não troca nada e não grava conexão", async () => {
    const { org, admin } = await scene("estado-falso");
    await started(admin);
    const response = await backTo(`inventado.${org}`, admin.cookie);
    expect(response.headers.get("location")).toContain("motivo=invalid_state");
    expect((await serversOf(org))[0]?.oauth).toBeUndefined();
  });

  it("servidor de autorização recusando o código vira motivo na volta, sem vazar token", async () => {
    const { org, admin } = await scene("código-errado");
    const { state } = await started(admin);
    const response = await backTo(state, admin.cookie, "outro-codigo");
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

describe("depois de conectado", () => {
  it("salvar o servidor de novo mantém o OAuth e não grava o token como segredo; a lista não o devolve", async () => {
    const { org, admin } = await scene("salvar-de-novo", "segredo-antigo");
    const { state } = await started(admin);
    await backTo(state, admin.cookie);

    const mcp = fakeMcp({ pages: [[]] });
    panel.voice.respond = (url, init) => mcp.fetch(url, init);
    const saved = await call(save, { method: "PUT", cookie: admin.cookie, params: { slug: "erp" }, body: { label: "ERP renomeado", url: OAUTH_RESOURCE, tools: [] } });
    expect(saved.status).toBe(200);
    // A busca antes da gravação levou o token do OAuth no cabeçalho.
    expect(mcp.requests.length).toBeGreaterThan(0);
    expect(mcp.requests.every((request) => request.headers.authorization === "Bearer tok-de-acesso")).toBe(true);
    const row = ((await settingsOf(org))?.value as Array<Record<string, unknown>>)[0];
    expect(row).not.toHaveProperty("secret");
    expect(row).toHaveProperty("oauth");
    expect(JSON.stringify(row)).not.toContain("tok-de-acesso");
    expect((await serversOf(org))[0]?.oauth?.tokens?.accessToken).toBe("tok-de-acesso");

    const listed = await call(list, { cookie: admin.cookie });
    expect(listed.text).not.toContain("tok-");
    // A lista mostra a conexão, não o segredo: o cabeçalho montado com o token não conta como segredo configurado.
    expect((listed.data as Array<Record<string, unknown>>)[0]).toMatchObject({
      secret: { configured: false },
      oauth: { connected: true, expired: false, renewable: true, issuer: "https://auth.example.com", canRegister: true },
    });

    // Um segredo digitado troca o OAuth pelo cabeçalho do operador.
    panel.voice.respond = (url, init) => fakeMcp({ pages: [[]] }).fetch(url, init);
    await call(save, { method: "PUT", cookie: admin.cookie, params: { slug: "erp" }, body: { label: "ERP renomeado", url: OAUTH_RESOURCE, secret: "chave-nova", tools: [] } });
    const replaced = ((await settingsOf(org))?.value as Array<Record<string, unknown>>)[0];
    expect(replaced).not.toHaveProperty("oauth");
    expect(replaced).toHaveProperty("secret");
    expect((await serversOf(org))[0]?.secret).toBe("chave-nova");
  });
});

describe("o servidor que só aceita OAuth", () => {
  it("se cadastra sem ferramentas, conecta, e a busca de novo traz as ferramentas com o token", async () => {
    const org = await createOrganization(panel.app, "OAuth cadastro");
    const admin = await createUser(panel.app, org, "admin");
    // O servidor de autorização falso responde 401 com `WWW-Authenticate: Bearer resource_metadata=...` a todo pedido ao servidor MCP.
    const found = await call(discover, { method: "POST", cookie: admin.cookie, body: { url: OAUTH_RESOURCE, slug: "erp" } });
    expect(found.status).toBe(200);
    expect(found.data).toEqual({ tools: [], omitted: 0, incomplete: false, oauthRequired: true });
    const saved = await call(save, { method: "PUT", cookie: admin.cookie, params: { slug: "erp" }, body: { label: "ERP da loja", url: OAUTH_RESOURCE, tools: [], create: true } });
    expect(saved.status).toBe(200);
    expect((await serversOf(org))[0]).toMatchObject({ slug: "erp", url: OAUTH_RESOURCE, tools: [] });
    expect((await serversOf(org))[0]?.oauth).toBeUndefined();
    // Antes de conectar, a busca de novo também diz que falta o OAuth.
    const before = await call(refresh, { method: "POST", cookie: admin.cookie, params: { slug: "erp" } });
    expect([before.status, (before.data as { oauthRequired?: boolean }).oauthRequired]).toEqual([200, true]);

    const { state } = await started(admin);
    expect((await backTo(state, admin.cookie)).headers.get("location")).toContain("mcp=conectado");
    const mcp = fakeMcp();
    panel.voice.respond = (url, init) => (String(url).startsWith(OAUTH_RESOURCE) ? mcp.fetch(url, init) : oauth.fetch(url, init));
    const after = await call(refresh, { method: "POST", cookie: admin.cookie, params: { slug: "erp" } });
    expect(after.status).toBe(200);
    expect((after.data as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name)).toEqual(["consultar_pedido"]);
    expect(after.data).not.toHaveProperty("oauthRequired");
    expect(mcp.requests.length).toBeGreaterThan(0);
    expect(mcp.requests.every((request) => request.headers.authorization === "Bearer tok-de-acesso")).toBe(true);
  });

  it("o 401 sem desafio Bearer, e o 401 a quem mandou segredo, continuam recusa, e nada é gravado", async () => {
    const org = await createOrganization(panel.app, "OAuth recusa");
    const admin = await createUser(panel.app, org, "admin");
    const body = { label: "ERP", url: OAUTH_RESOURCE, tools: [], create: true };
    panel.voice.respond = async () => new Response("", { status: 401 });
    const plain = await call(discover, { method: "POST", cookie: admin.cookie, body: { url: OAUTH_RESOURCE, slug: "erp" } });
    expect([plain.status, plain.code]).toEqual([502, "mcp_http_error"]);
    const savedPlain = await call(save, { method: "PUT", cookie: admin.cookie, params: { slug: "erp" }, body });
    expect([savedPlain.status, savedPlain.code]).toEqual([502, "mcp_http_error"]);

    serve(fakeOAuth());
    const withSecret = await call(discover, { method: "POST", cookie: admin.cookie, body: { url: OAUTH_RESOURCE, slug: "erp", secret: "chave-errada" } });
    expect([withSecret.status, withSecret.code]).toEqual([502, "mcp_http_error"]);
    const savedSecret = await call(save, { method: "PUT", cookie: admin.cookie, params: { slug: "erp" }, body: { ...body, secret: "chave-errada" } });
    expect([savedSecret.status, savedSecret.code]).toEqual([502, "mcp_http_error"]);
    expect(await settingsOf(org)).toBeNull();
  });
});

describe("a volta fica presa a quem começou", () => {
  it("sem sessão, com a sessão de outra pessoa ou de outra organização: recusa sem troca e sem consumir; quem começou conclui", async () => {
    const { org, admin, operator } = await scene("quem-começou");
    const other = await scene("outra-organização");
    const { state } = await started(admin);
    const pending = JSON.stringify((await pendingOf(org))?.value);

    expect((await backTo(state, undefined)).headers.get("location")).toContain("motivo=unauthenticated");
    expect((await backTo(state, operator.cookie)).headers.get("location")).toContain("motivo=session_mismatch");
    expect((await backTo(state, other.admin.cookie)).headers.get("location")).toContain("motivo=session_mismatch");
    expect(tokenRequests()).toHaveLength(0);
    expect(JSON.stringify((await pendingOf(org))?.value)).toBe(pending);
    expect((await serversOf(org))[0]?.oauth).toBeUndefined();

    expect((await backTo(state, admin.cookie)).headers.get("location")).toContain("mcp=conectado");
    expect(tokenRequests()).toHaveLength(1);
  });
});

describe("o token fica preso ao servidor do início", () => {
  it("servidor apagado durante a autorização: recusa e não grava", async () => {
    const { org, admin } = await scene("apagado");
    const { state } = await started(admin);
    await withOrg(panel.app, org, (q) => q.exec("delete from settings where key = $1", [MCP_SERVERS_KEY]));
    const response = await backTo(state, admin.cookie);
    expect(response.headers.get("location")).toContain("motivo=mcp_server_changed");
    expect(await settingsOf(org)).toBeNull();
  });

  it("salvar ou apagar o servidor descarta os pendentes dele", async () => {
    const { org, admin } = await scene("descarta");
    const first = await started(admin);
    panel.voice.respond = (url, init) => fakeMcp({ pages: [[]] }).fetch(url, init);
    expect((await call(save, { method: "PUT", cookie: admin.cookie, params: { slug: "erp" }, body: { label: "ERP", url: OAUTH_RESOURCE, tools: [] } })).status).toBe(200);
    expect(await pendingOf(org)).toBeNull();
    expect((await backTo(first.state, admin.cookie)).headers.get("location")).toContain("motivo=invalid_state");
    expect(tokenRequests()).toHaveLength(0);

    serve(fakeOAuth({ expectCode: "codigo-1" }));
    const second = await started(admin);
    expect((await call(remove, { method: "DELETE", cookie: admin.cookie, params: { slug: "erp" }, body: { confirm: "erp" } })).status).toBe(200);
    expect(await pendingOf(org)).toBeNull();
    expect((await backTo(second.state, admin.cookie)).headers.get("location")).toContain("motivo=invalid_state");
    expect(tokenRequests()).toHaveLength(0);
  });
});

describe("buscar de novo pelo painel renova o token vencido", () => {
  /** O servidor MCP falso atende no endereço dele; o resto vai ao servidor de autorização falso. */
  const both = (fake: FakeOAuth, mcp: ReturnType<typeof fakeMcp>): void => {
    oauth = fake;
    panel.voice.respond = (url, init) => (String(url).startsWith(OAUTH_RESOURCE) ? mcp.fetch(url, init) : fake.fetch(url, init));
  };
  const connectedScene = async (label: string, options: Parameters<typeof fakeOAuth>[0]) => {
    const found = await scene(label);
    serve(fakeOAuth(options));
    const { state } = await started(found.admin);
    expect((await backTo(state, found.admin.cookie)).headers.get("location")).toContain("mcp=conectado");
    return found;
  };
  afterEach(() => void (panel.clock.at = START));

  it("vencido com refresh_token: renova antes da busca, grava o novo cifrado e a busca leva o token novo", async () => {
    const { org, admin } = await connectedScene("renova", { expectCode: "codigo-1", issueRefresh: true, expiresIn: 3600 });
    panel.clock.at = new Date(START.getTime() + 2 * 3600_000);
    const mcp = fakeMcp({ pages: [[]] });
    both(fakeOAuth({ issueRefresh: true, expiresIn: 3600 }), mcp);

    const result = await call(refresh, { method: "POST", cookie: admin.cookie, params: { slug: "erp" } });
    expect(result.status).toBe(200);
    expect(new URLSearchParams(tokenRequests()[0]?.body ?? "").get("grant_type")).toBe("refresh_token");
    expect(mcp.requests.length).toBeGreaterThan(0);
    expect(mcp.requests.every((request) => request.headers.authorization === "Bearer tok-renovado")).toBe(true);
    expect((await serversOf(org))[0]?.oauth?.tokens?.accessToken).toBe("tok-renovado");
    expect(JSON.stringify((await settingsOf(org))?.value)).not.toContain("tok-renovado");
  });

  it("dentro da validade: nenhum pedido de renovação", async () => {
    const { admin } = await connectedScene("valido", { expectCode: "codigo-1", issueRefresh: true, expiresIn: 3600 });
    const mcp = fakeMcp({ pages: [[]] });
    both(fakeOAuth({ issueRefresh: true, expiresIn: 3600 }), mcp);
    expect((await call(refresh, { method: "POST", cookie: admin.cookie, params: { slug: "erp" } })).status).toBe(200);
    expect(tokenRequests()).toHaveLength(0);
    expect(mcp.requests.every((request) => request.headers.authorization === "Bearer tok-de-acesso")).toBe(true);
  });

  it("salvar a edição com o token vencido renova antes da busca e grava com o token novo", async () => {
    const { org, admin } = await connectedScene("salvar-renova", { expectCode: "codigo-1", issueRefresh: true, expiresIn: 3600 });
    panel.clock.at = new Date(START.getTime() + 2 * 3600_000);
    const mcp = fakeMcp({ pages: [[]] });
    both(fakeOAuth({ issueRefresh: true, expiresIn: 3600 }), mcp);

    const saved = await call(save, { method: "PUT", cookie: admin.cookie, params: { slug: "erp" }, body: { label: "ERP renomeado", url: OAUTH_RESOURCE, tools: [] } });
    expect(saved.status).toBe(200);
    expect(new URLSearchParams(tokenRequests()[0]?.body ?? "").get("grant_type")).toBe("refresh_token");
    expect(mcp.requests.length).toBeGreaterThan(0);
    expect(mcp.requests.every((request) => request.headers.authorization === "Bearer tok-renovado")).toBe(true);
    const [server] = await serversOf(org);
    expect([server?.label, server?.oauth?.tokens?.accessToken]).toEqual(["ERP renomeado", "tok-renovado"]);
    expect(JSON.stringify((await settingsOf(org))?.value)).not.toContain("tok-renovado");
  });

  it("salvar com o token vencido sem renovação possível pede para reconectar, sem chamar o servidor MCP e sem gravar", async () => {
    const { org, admin } = await connectedScene("salvar-sem-renovar", { expectCode: "codigo-1", expiresIn: 3600 });
    panel.clock.at = new Date(START.getTime() + 2 * 3600_000);
    const mcp = fakeMcp({ pages: [[]] });
    both(fakeOAuth({ refreshFails: true }), mcp);
    const saved = await call(save, { method: "PUT", cookie: admin.cookie, params: { slug: "erp" }, body: { label: "ERP renomeado", url: OAUTH_RESOURCE, tools: [] } });
    expect([saved.status, saved.code]).toEqual([409, "mcp_oauth_reconnect"]);
    expect(saved.text).not.toContain("tok-");
    expect(mcp.requests).toHaveLength(0);
    expect((await serversOf(org))[0]?.label).toBe("ERP da loja");
  });

  it("vencido sem renovação possível: pede para reconectar, sem chamar o servidor MCP e sem token na resposta", async () => {
    for (const [label, options] of [
      ["sem-refresh", { expectCode: "codigo-1", expiresIn: 3600 }],
      ["refresh-recusado", { expectCode: "codigo-1", issueRefresh: true, expiresIn: 3600 }],
    ] as const) {
      const { admin } = await connectedScene(label, options);
      panel.clock.at = new Date(START.getTime() + 2 * 3600_000);
      const mcp = fakeMcp({ pages: [[]] });
      both(fakeOAuth({ refreshFails: true }), mcp);
      const result = await call(refresh, { method: "POST", cookie: admin.cookie, params: { slug: "erp" } });
      expect([result.status, result.code]).toEqual([409, "mcp_oauth_reconnect"]);
      expect(result.text).not.toContain("tok-");
      expect(mcp.requests).toHaveLength(0);
      panel.clock.at = START;
    }
  });
});
