import { z } from "zod";
import { handle, notFound } from "../../../../../../../server/context";
import { prepareOAuth, startOAuth, type PreparedOAuth } from "../../../../../../../server/mcp-oauth";
import { MCP_SLUG } from "../../../../../../../server/mcp-servers";

/**
 * Começa a autorização OAuth do servidor MCP: descobre os metadados, registra o cliente quando o servidor
 * oferece registro dinâmico e devolve a URL para onde o navegador do operador vai. A descoberta e o registro
 * rodam antes da transação; a transação só grava o pendente. Quem liga não passa por aqui: o fluxo é da
 * tela, com o operador no navegador. A sessão de suporte não chama: o pedido leva a um destino de fora.
 */
const body = z.object({
  scopes: z
    .array(z.string().trim().min(1).max(200))
    .max(20)
    .optional(),
});

const prepared = new WeakMap<object, PreparedOAuth>();
export const POST = handle(
  {
    support: false,
    configure: true,
    body,
    before: async ({ deps, session, params, body }) => {
      const slug = params.slug ?? "";
      if (!MCP_SLUG.test(slug)) throw notFound();
      prepared.set(params, await prepareOAuth(deps, session, { slug, ...(body.scopes !== undefined && { scopes: body.scopes }) }));
    },
  },
  async ({ q, deps, params }) => {
    const found = prepared.get(params);
    if (!found) throw new Error("the OAuth discovery did not run");
    return startOAuth(q, deps, found);
  },
);
