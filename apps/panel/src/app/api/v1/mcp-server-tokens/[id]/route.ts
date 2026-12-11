import { handle, notFound } from "../../../../../server/context";
import { revokeServerToken } from "../../../../../server/mcp-server-tokens";

/** Revogar é a única forma de tirar um token de circulação: a linha fica, o acesso não. */
export const DELETE = handle({ configure: true, support: false }, async ({ q, params }) => {
  const id = params.id;
  if (id === undefined) throw notFound();
  const revoked = await revokeServerToken(q, id);
  if (!revoked) throw notFound();
  return { revoked: true };
});
