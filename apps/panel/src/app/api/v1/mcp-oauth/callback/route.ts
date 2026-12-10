import { ApiError, serverDeps } from "../../../../../server/context";
import { finishOAuth } from "../../../../../server/mcp-oauth";

/**
 * O retorno do navegador no fluxo OAuth do servidor MCP. É rota pública por natureza — quem chega aqui é o
 * navegador do operador voltando do servidor de autorização, sem cookie de sessão —, e a proteção é o
 * `state` de uso único: sem uma entrada pendente correspondente, nenhum código é trocado.
 *
 * Deu certo: volta para a tela de integrações com o servidor conectado. Deu errado: volta com o motivo, e a
 * tela oferece começar de novo. A resposta nunca leva token, código ou verificador para a URL.
 */
export async function GET(request: Request): Promise<Response> {
  const deps = serverDeps();
  const url = new URL(request.url);
  const back = (query: string): Response =>
    new Response(null, {
      status: 303,
      headers: { location: `${deps.publicUrl}/settings/integrations?${query}` },
    });
  const refused = url.searchParams.get("error");
  if (refused !== null) return back(`mcp=erro&motivo=${encodeURIComponent(refused.slice(0, 60))}`);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (code === null || state === null) return back("mcp=erro&motivo=pedido_incompleto");
  try {
    const { slug } = await finishOAuth(deps, { code, state });
    return back(`mcp=conectado&servidor=${encodeURIComponent(slug)}`);
  } catch (error) {
    const reason = error instanceof ApiError ? error.code : "erro";
    return back(`mcp=erro&motivo=${encodeURIComponent(reason.slice(0, 60))}`);
  }
}
