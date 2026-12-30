-- A escrita na agenda do CRM fica gravada antes de sair (decisão 0025).
--
-- Uma linha por operação de marcar ou remarcar: o bastante para reconhecê-la e perguntar ao CRM, pela
-- chave, o que aconteceu, mesmo que o processo da ligação morra. A rotina `settle_agenda_write` só
-- consulta, nunca repete a escrita. A linha sai quando o desfecho está provado e registrado; a que foi
-- entregue à equipe fica, sem o pedido, até o prazo de guarda da transcrição.
create table agenda_writes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id) on delete cascade,
  -- A chave de idempotência da operação, a mesma que foi ao CRM. É por ela que se pergunta.
  idempotency_key uuid not null,
  call_id uuid not null,
  -- O agente que estava na linha: o dono das pendências sai dele.
  agent_id uuid,
  -- A ferramenta do CRM que escreve.
  tool text not null check (tool in ('crm_book_appointment', 'crm_find_and_book_appointment', 'crm_reschedule_appointment')),
  -- O endereço do CRM que recebeu o pedido. Com o conector em outro, a chave não é perguntada a ele.
  crm_origin text not null,
  -- Os argumentos do pedido, cifrados com a chave da instalação: levam o contato e o compromisso.
  request_enc text,
  -- O último envio com esta chave. A repetição do mesmo pedido na ligação recomeça a contagem.
  sent_at timestamptz not null,
  -- O que o processo da ligação soube. Nulo: ainda não sabe.
  outcome text check (outcome in ('applied', 'not_applied')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null,
  -- Sem prova: foi para a equipe, e o pedido saiu daqui.
  handed_over_at timestamptz,
  check ((handed_over_at is null) = (request_enc is not null)),
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, call_id) references calls (organization_id, id) on delete cascade,
  foreign key (organization_id, agent_id) references agents (organization_id, id) on delete set null (agent_id)
);
create index agenda_writes_call_idx on agenda_writes (organization_id, call_id);
create index agenda_writes_agent_idx on agenda_writes (organization_id, agent_id);

-- Mesmo isolamento de `follow_ups`.
alter table agenda_writes enable row level security;
alter table agenda_writes force row level security;
create policy organization_isolation on agenda_writes
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on agenda_writes to deskvoice_app, deskvoice_system;

-- A pendência que a rotina abre diz de onde veio.
alter table follow_ups drop constraint follow_ups_source_check;
alter table follow_ups add constraint follow_ups_source_check check (source in ('review_call', 'unconfirmed_send', 'settle_agenda_write'));
