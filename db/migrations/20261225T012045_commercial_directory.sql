-- Commercial listings are opt-in, scoped to the organization and unpublished by default.
create table directory_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 150),
  category text not null check (char_length(category) between 1 and 100),
  city text not null check (char_length(city) between 1 and 100),
  state text not null check (state in ('AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO')),
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  address text not null default '',
  keywords text not null default '',
  source text not null check (char_length(source) between 1 and 300),
  published boolean not null default false
);
create index directory_entries_org_state_idx on directory_entries (organization_id, state) where published;
alter table directory_entries enable row level security;
alter table directory_entries force row level security;
create policy organization_isolation on directory_entries
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on directory_entries to deskvoice_app, deskvoice_system;
