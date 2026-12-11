import { ApiError, handle, notFound } from "../../../../../../server/context";
import { TRUNK_COLUMNS, trunkInboundFilter } from "../../../../../../server/shapes";

/**
 * O filtro de entrada vale para toda linha (R14, contrato 11), e não tem mais botão. A rota fica
 * para o cliente antigo: pedir para desligar é recusado com 409 `filter_always_on`, e pedir para
 * ligar responde a linha como está, sem gravar nada. A linha de outra organização não aparece na
 * consulta (a mesma checagem das outras gravações da linha) e dá 404.
 */
export const PATCH = handle({ body: trunkInboundFilter, configure: true }, async ({ q, params, body }) => {
  const current = await q.one(`select ${TRUNK_COLUMNS} from trunks where id = $1`, [params.id]);
  if (!current) throw notFound();
  if (!body.enabled) {
    throw new ApiError(409, "filter_always_on", "The inbound filter is always on: the server accepts this line's calls only from its list. To receive from a new provider address, add it to Extra addresses.");
  }
  return current;
});
