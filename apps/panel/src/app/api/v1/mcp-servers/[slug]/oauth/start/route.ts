import { z } from "zod";
import { handle } from "../../../../../../../server/context";
import { startOAuth } from "../../../../../../../server/mcp-oauth";

/**
 * Começa a autorização OAuth do servidor MCP: descobre os metadados, registra o cliente quando o servidor
 * oferece registro dinâmico e devolve a URL para onde o navegador do operador vai. Quem liga não passa por
 * aqui: o fluxo é da tela, com o operador no navegador. A sessão de suporte não chama: o pedido leva a um
 * destino de fora.
 */
const body = z.object({
  scopes: z
    .array(z.string().trim().min(1).max(200))
    .max(20)
    .optional(),
});

export const POST = handle({ support: false, configure: true, body }, ({ q, deps, params, body }) =>
  startOAuth(q, deps, { slug: params.slug ?? "", ...(body.scopes !== undefined && { scopes: body.scopes }) }),
);
