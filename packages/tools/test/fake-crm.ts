import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * O que o servidor faz com o próximo pedido de envio: `ok` responde; `silent` aceita, envia e nunca
 * responde; `cut` aceita, envia e corta a conexão; `slow` envia e responde depois de um instante; um
 * número é o HTTP de erro, sem enviar.
 */
export type SendMode = "ok" | "silent" | "cut" | "slow" | number;

/**
 * CRM e conector HTTP falsos em porta 0, com o contrato de `POST /api/v1/messages` do DeskcommCRM: a
 * chave reserva a operação antes do envio, a repetida recebe o recibo do primeiro, e a que ainda está em
 * curso recebe 409 `idempotency_in_progress`. `sent` são as mensagens que saíram de verdade.
 */
export async function startFakeCrm() {
  const sent: string[] = [];
  const keys: (string | undefined)[] = [];
  const receipts = new Map<string, unknown>();
  const modes: SendMode[] = [];
  const state = { data: { id: "m-1", status: "sent" } as Record<string, unknown>, onSent: undefined as (() => void) | undefined };

  const reply = (outgoing: ServerResponse, status: number, body: unknown): void => {
    outgoing.writeHead(status, { "content-type": "application/json" });
    outgoing.end(JSON.stringify(body));
  };
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      let raw = "";
      for await (const chunk of incoming) raw += String(chunk);
      const key = incoming.headers["idempotency-key"] as string | undefined;
      keys.push(key);
      const mode = modes.shift() ?? "ok";
      if (typeof mode === "number") return reply(outgoing, mode, { error: { code: "internal_error" } });
      if (key !== undefined && receipts.has(key)) {
        const receipt = receipts.get(key);
        return receipt === null ? reply(outgoing, 409, { error: { code: "idempotency_in_progress" } }) : reply(outgoing, 201, receipt);
      }
      const body = JSON.parse(raw) as { body?: string; text?: string };
      sent.push(body.body ?? body.text ?? "");
      const receipt = { data: state.data };
      if (key !== undefined) receipts.set(key, mode === "silent" ? null : receipt);
      state.onSent?.();
      if (mode === "silent") return;
      if (mode === "cut") return void incoming.socket.destroy();
      if (mode === "slow") await new Promise((resolve) => setTimeout(resolve, 100));
      reply(outgoing, 201, receipt);
    })();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    base,
    sent,
    /** A `Idempotency-Key` de cada pedido, na ordem. */
    keys,
    state,
    /** O que fazer com os próximos pedidos, um por item; sem item, responde. */
    next: (...list: SendMode[]) => void modes.push(...list),
    /** O `safeFetch` recusa a rede interna: o destino configurado é público, e só aqui vira este servidor. */
    fetch: ((input, init) => fetch(new URL(new URL(String(input)).pathname, base), init)) as typeof fetch,
    dropConnections: () => server.closeAllConnections(),
    reset(): void {
      for (const list of [sent, keys, modes]) list.length = 0;
      receipts.clear();
      state.data = { id: "m-1", status: "sent" };
      state.onSent = undefined;
    },
    async stop(): Promise<void> {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
