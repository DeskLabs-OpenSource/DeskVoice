import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** O endereço do CRM que a organização cadastra. Quem fala com o servidor daqui troca a origem no `fetch`. */
export const CRM = "https://crm.example.com";

/** `fetch` que leva o endereço público do CRM para o servidor do teste, em qualquer processo. */
export const fetchTo =
  (base: string): typeof fetch =>
  (input, init) =>
    fetch(String(input).replace(CRM, base), init);

interface Rpc {
  id?: number;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
}

/**
 * O MCP do CRM por HTTP de verdade, para um processo morrer com o pedido no ar. Guarda o que gravou por
 * chave, como o CRM, e conta quantas escritas chegaram: a retomada nunca pode somar uma.
 */
export async function startCrm() {
  const state = {
    /** Fala o DeskLabs Protocol. `false`: o CRM anterior, sem a consulta do recibo. */
    protocol: true,
    /** Não responde a este pedido: a conexão fica aberta. */
    hang: undefined as "initialize" | "write" | "receipt" | undefined,
    /** Grava, e a resposta à escrita se perde (HTTP 502). */
    loseAnswer: false,
    /** O que a escrita faz. `lost`: o pedido chega e nada fica gravado nem registrado. */
    write: "applied" as "applied" | "not_applied" | "lost",
    /** A consulta do recibo responde com HTTP 503. */
    receiptDown: false,
    writes: [] as string[],
    lookups: [] as string[],
    /** Todo pedido que chegou, pelo nome da ferramenta ou do método. */
    seen: [] as string[],
    receipts: new Map<string, { outcome: string; appointment: string }>(),
  };
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      const rpc = JSON.parse(body) as Rpc;
      const name = rpc.params?.name ?? rpc.method;
      state.seen.push(name);
      const reply = (result: unknown, status = 200): void => {
        response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, ...(result as object) }));
      };
      const text = (value: unknown): void => reply({ result: { content: [{ type: "text", text: JSON.stringify(value) }] } });
      if (rpc.method === "initialize") return state.hang === "initialize" ? undefined : reply({ result: { protocolVersion: "2025-06-18", capabilities: {} } });
      if (rpc.method !== "tools/call") return reply({});
      const args = rpc.params?.arguments ?? {};
      if (name === "desklabs_get_receipt") {
        const key = String(args.idempotency_key);
        state.lookups.push(key);
        if (state.hang === "receipt") return undefined;
        if (state.receiptDown) return reply({}, 503);
        // Como o CRM publicado antes do protocolo responde à ferramenta que não conhece.
        if (!state.protocol) return reply({ result: { isError: true, content: [{ type: "text", text: "MCP error -32602: Tool desklabs_get_receipt not found" }] } });
        const found = state.receipts.get(key);
        if (!found) return text({ found: false, absence_is_proof: false });
        return text({
          found: true,
          receipt: {
            protocol_version: "0.1.0",
            receipt_id: randomUUID(),
            idempotency_key: key,
            state: found.outcome === "applied" ? "completed" : "failed",
            outcome: found.outcome,
            deduplicated: false,
            occurred_at: "2031-03-01T09:00:00Z",
            resource: { type: "appointment", id: found.appointment },
          },
          absence_is_proof: false,
        });
      }
      if (name === "crm_reschedule_appointment") {
        const key = String(request.headers["idempotency-key"]);
        state.writes.push(key);
        if (state.write !== "lost") state.receipts.set(key, { outcome: state.write, appointment: String(args.appointment_id) });
        if (state.hang === "write") return undefined;
        if (state.loseAnswer) return reply({}, 502);
        return text({ remarcado: true, compromisso: { id: args.appointment_id, starts_at: args.new_starts_at } });
      }
      return text({ compromissos: [], proximo: null });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    state,
    base,
    fetch: fetchTo(base),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
