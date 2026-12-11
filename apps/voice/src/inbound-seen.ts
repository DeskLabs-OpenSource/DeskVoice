import { inboundSeenOf, mergeInboundSeen, parseTrunkHost, storableJsonText, withOrg, type Clock, type Db } from "@deskvoice/core";
import type { AriClient } from "./ari";
import { messageOf, type Logger } from "./log";

/**
 * O endereço de onde o pacote da ligação veio, como o Asterisk o dá em `CHANNEL(pjsip,remote_addr)`
 * (`203.0.113.9:5060`, `[2001:db8::1]:5060`), na forma canônica de `parseTrunkHost`. É o mesmo
 * endereço que o filtro de entrada confere. Vazio, nome, bloco ou o que não se lê como endereço
 * devolve `null`.
 */
export function remoteAddressOf(value: string | null | undefined): string | null {
  if (!value || value.includes("/")) return null;
  const host = parseTrunkHost(value);
  if (host?.kind !== "address" || host.start !== host.end) return null;
  return host.match;
}

export const REMOTE_ADDR_VARIABLE = "CHANNEL(pjsip,remote_addr)";

/**
 * Grava de onde veio a ligação de uma linha por registro (B1, B2), para a tela Linha mostrar por
 * onde a operadora entrega. Nunca lança: o erro da ARI ou do banco vira um `warn` e a ligação segue
 * como seguiria sem isto. A linha é travada na mesma escrita, para duas ligações juntas não perderem
 * contagem.
 */
export async function recordInboundSeen(
  deps: { db: Db; ari: AriClient; clock: Clock; log: Logger },
  route: { organizationId: string; trunkId: string },
  channelId: string,
): Promise<void> {
  try {
    const address = remoteAddressOf(await deps.ari.getVariable(channelId, REMOTE_ADDR_VARIABLE));
    if (address === null) return;
    await withOrg(deps.db, route.organizationId, async (q) => {
      const row = await q.one<{ inbound_seen: unknown }>("select inbound_seen from trunks where id = $1 for no key update", [route.trunkId]);
      if (!row) return;
      const next = mergeInboundSeen(inboundSeenOf(row.inbound_seen), address, deps.clock.now());
      await q.exec("update trunks set inbound_seen = $2::jsonb where id = $1", [route.trunkId, storableJsonText(next)]);
    });
  } catch (error) {
    deps.log("warn", "could not record where an inbound call came from", { trunkId: route.trunkId, error: messageOf(error) });
  }
}
