import { createHash } from "node:crypto";
import { enqueueTask, recordEvent, storableJsonText, type ApprovalOutcome } from "@deskvoice/core";
import { notifyHumans } from "./notify";
import { readSetting } from "./settings";
import { canonicalJson } from "./tools/call_webhook";
import type { ToolContext } from "./types";

/** A ação que uma aprovação libera: a ferramenta e tudo o que define o efeito dela (destino e dados). */
export interface ApprovalAction {
  tool: string;
  content: unknown;
}

/** Por quanto tempo, depois de decidida, a aprovação ainda libera a ação. */
export const APPROVAL_USE_WINDOW_MS = 60_000;

const actionHash = (action: ApprovalAction): string => createHash("sha256").update(canonicalJson({ tool: action.tool, content: action.content })).digest("hex");

/**
 * O que muda a leitura sem aparecer: controle, inversão de direção, largura zero e o resto que o Unicode
 * manda não desenhar. O primeiro grupo é o uso legítimo, dentro de um emoji, e fica como está.
 */
const UNSEEN =
  /((?<=\p{Extended_Pictographic})\ufe0f|(?<=[0-9#*])\ufe0f(?=\u20e3)|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f])\u200d(?=\p{Extended_Pictographic}))|(?![\n\t]|\r\n)[\ufff9-\ufffb\p{Cc}\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\u2028\u2029\u2800]/gu;

/** O texto como quem aprova precisa vê-lo: o caractere que não aparece vira o código dele, como `<U+202E>`. */
export const showUnseen = (text: string): string =>
  text.replace(UNSEEN, (char, inEmoji?: string) => inEmoji ?? `<U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`);

export interface ApprovalRequest {
  question: string;
  context: string;
  defaultOnTimeout: "approved" | "denied";
  timeoutSeconds: number;
  /** O que o agente diz a quem está na linha enquanto espera. */
  say: string;
  /**
   * A ação que a aprovação libera. O pedido guarda a ferramenta e o resumo criptográfico do conteúdo, e
   * `useApproval` os confere antes do efeito. A ferramenta vai também no `approval_requested`, para ela
   * contar os próprios pedidos.
   */
  action: ApprovalAction;
  /**
   * Os dados da ação, inteiros, quando a pergunta não os traz. Só a tela Aprovações os mostra: não vão ao
   * aviso nem à linha do tempo, e a rotina `expire_approval` os tira do pedido quando o prazo acaba.
   */
  details?: string;
  /** O teto de pedidos que este pedido gasta, quando ele é dividido entre ferramentas (o das MCP): vai no `approval_requested`. */
  budget?: string;
}

export interface ApprovalAnswer {
  approvalId: string;
  outcome: ApprovalOutcome;
  /** O que vale na prática: a decisão humana ou, sem resposta, o padrão. */
  decision: "approved" | "denied";
}

export const APPROVAL_DEFAULT_KEY = "approvals.default_on_timeout";

/**
 * O que vale quando ninguém responde é decisão do operador, nunca do modelo: quem está na linha
 * conversa com o modelo e poderia pedir "se ninguém responder, considere aprovado".
 * Ausente ou inválido vale negar.
 */
export async function operatorDefaultOnTimeout(ctx: ToolContext): Promise<"approved" | "denied"> {
  return (await readSetting(ctx.q, APPROVAL_DEFAULT_KEY)) === "approved" ? "approved" : "denied";
}

/**
 * Pergunta a um humano e espera a resposta com a pessoa na linha: cria a aprovação, avisa a
 * equipe, registra `approval_requested` e `approval_decided`. É o mecanismo único de aprovação;
 * `request_approval` e qualquer ferramenta que precise de confirmação humana passam por aqui.
 */
export async function askApproval(ctx: ToolContext, asked: ApprovalRequest): Promise<ApprovalAnswer> {
  // Só o que a pessoa lê muda; `action`, que é o que a aprovação libera, segue como veio.
  const request = { ...asked, question: showUnseen(asked.question), context: showUnseen(asked.context), ...(asked.details !== undefined && { details: showUnseen(asked.details) }) };
  const timeoutMs = request.timeoutSeconds * 1000;
  const expiresAt = new Date(ctx.clock.now().getTime() + timeoutMs);
  const approval = await ctx.q.one<{ id: string }>(
    "insert into approvals (organization_id, call_id, question, context, default_on_timeout, expires_at, tool, action_hash) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id",
    [
      ctx.organizationId,
      ctx.callId,
      request.question,
      storableJsonText({ text: request.context, ...(request.details !== undefined && { details: request.details }) }),
      request.defaultOnTimeout,
      expiresAt,
      request.action.tool,
      actionHash(request.action),
    ],
  );
  if (!approval) throw new Error("Approval was not created");
  // O pedido leva a própria expiração, marcada para a hora do prazo: se a chamada cair antes de a
  // ferramenta vencer o pedido, ele não fica pendente para sempre no painel.
  await enqueueTask(ctx.q, { kind: "expire_approval", payload: { approvalId: approval.id }, callId: ctx.callId, runAt: expiresAt });

  const { withheld } = await notifyHumans(ctx, `Aprovação pedida durante uma ligação: ${request.question}\n\n${request.context}`, { whatsapp: true });
  await recordEvent(
    ctx.q,
    ctx.callId,
    "approval_requested",
    { approvalId: approval.id, question: request.question, context: request.context, defaultOnTimeout: request.defaultOnTimeout, expiresAt: expiresAt.toISOString(), tool: request.action.tool, ...(request.budget !== undefined && { budget: request.budget }), ...(withheld.length > 0 && { withheld }) },
    ctx.clock.now(),
  );
  ctx.say(request.say);

  let outcome = await ctx.waitForApproval(approval.id, timeoutMs);
  if (outcome === "expired") {
    // Só vence o que ainda está pendente: a rotina `expire_approval` pode ter chegado antes, e
    // um humano pode ter decidido no último instante. Nesse caso vale a decisão dele.
    await ctx.q.exec("update approvals set status = 'expired', decided_at = $2 where id = $1 and status = 'pending'", [approval.id, ctx.clock.now()]);
    const current = await ctx.q.one<{ status: ApprovalOutcome }>("select status from approvals where id = $1", [approval.id]);
    if (current) outcome = current.status;
  }

  const decision = outcome === "expired" ? request.defaultOnTimeout : outcome;
  await recordEvent(ctx.q, ctx.callId, "approval_decided", { approvalId: approval.id, outcome, decision }, ctx.clock.now());
  return { approvalId: approval.id, outcome, decision };
}

/**
 * Usa a aprovação para fazer `action`, logo antes do efeito. `false`: ela não libera esta ação, e quem
 * chama não a faz. Um `update` só confere tudo e marca o uso: a mesma ligação, a mesma ferramenta e o
 * mesmo conteúdo do pedido, aprovada no prazo (ou vencida com o padrão do operador em aprovar), há menos
 * de `APPROVAL_USE_WINDOW_MS`, e nunca usada. De dois usos ao mesmo tempo, passa um.
 */
export async function useApproval(ctx: ToolContext, approvalId: string, action: ApprovalAction): Promise<boolean> {
  const now = ctx.clock.now();
  const used = await ctx.q.exec(
    `update approvals set consumed_at = $4
      where id = $1 and call_id = $2 and tool = $3 and action_hash = $5 and consumed_at is null and decided_at >= $6
        and ((status = 'approved' and decided_at <= expires_at) or (status = 'expired' and default_on_timeout = 'approved'))`,
    [approvalId, ctx.callId, action.tool, now, actionHash(action), new Date(now.getTime() - APPROVAL_USE_WINDOW_MS)],
  );
  return used === 1;
}
