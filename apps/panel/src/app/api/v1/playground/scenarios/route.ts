import { ensureDefaultPlaygroundScenarios, playgroundScenarioInput } from "@deskvoice/core";
import { handle } from "../../../../../server/context";
import { SCENARIO_COLUMNS } from "../../../../../server/playground";

// A biblioteca de cenários do Playground (spec de 16/12/2026). Os oito de SDR são semeados na
// primeira leitura: o que já existe pelo `slug` fica como está, e quem apagou um padrão não o
// recebe de volta.
export const GET = handle({}, async ({ q }) => {
  await ensureDefaultPlaygroundScenarios(q);
  return q.many(`select ${SCENARIO_COLUMNS} from playground_scenarios order by is_default desc, name, id`);
});

export const POST = handle({ body: playgroundScenarioInput, configure: true, support: false }, async ({ q, body }) => {
  const created = await q.one<{ id: string }>(
    `insert into playground_scenarios (organization_id, slug, name, description, persona, script, criteria)
     values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb) returning id`,
    [q.organizationId, body.slug, body.name, body.description, JSON.stringify(body.persona), JSON.stringify(body.script), JSON.stringify(body.criteria)],
  );
  if (!created) throw new Error("Playground scenario was not created");
  return created;
});
