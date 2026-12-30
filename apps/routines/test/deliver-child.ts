// Processo à parte que entrega um aviso, para o teste o matar no meio do envio.
// argv: organização, aviso, endereço do servidor falso, chave de teste que abre o conector (em hex).
import { createDb } from "@deskvoice/core";
import { fakeLookup } from "../../../packages/tools/test/helpers";
import deliverNotification from "../src/routines/deliver_notification";
import { depsFor, task } from "./helpers";

const [organizationId = "", notificationId = "", base = "", key = ""] = process.argv.slice(2);
const db = createDb(process.env.TEST_DATABASE_URL ?? "", process.env.TEST_SYSTEM_DATABASE_URL ?? "");
const toServer: typeof fetch = (input, init) => fetch(new URL(new URL(String(input)).pathname, base), init);
await deliverNotification.run(task(organizationId, "deliver_notification", { notificationId }), depsFor(db, { secretKey: Buffer.from(key, "hex"), fetch: toServer, lookup: fakeLookup(), timeoutMs: 60_000 }));
