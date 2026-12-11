-- As integrações da central (`webhooks.allowed`) marcadas para cada agente, pelo nome: a central não
-- tem outro identificador, e o nome já é único nela. Vazia de fábrica: agente criado daqui em diante
-- nasce sem nenhuma, e integração cadastrada depois não entra sozinha em lista nenhuma.
alter table agents add column allowed_webhooks text[] not null default '{}';

-- O agente que já tem a ferramenta `call_webhook` fica com todas as integrações que a central da
-- organização dele tem hoje, na ordem dela. Quem já instalou não é surpreendido.
--
-- A central só é lida da organização do próprio agente. Configuração gravada fora da forma (valor que
-- não é lista, item sem `name` de texto) não derruba a atualização: o item é ignorado, e sem nenhum
-- nome aproveitável a lista fica vazia.
update agents a
   set allowed_webhooks = coalesce(
         (select array_agg(hook.name order by hook.position)
            from (select item ->> 'name' as name, min(position) as position
                    from settings s
                   cross join lateral jsonb_array_elements(case when jsonb_typeof(s.value) = 'array' then s.value else '[]'::jsonb end)
                        with ordinality as entry (item, position)
                   where s.organization_id = a.organization_id
                     and s.key = 'webhooks.allowed'
                     and jsonb_typeof(item -> 'name') = 'string'
                     and length(item ->> 'name') > 0
                   group by item ->> 'name') hook),
         '{}')
 where 'call_webhook' = any (a.tools);
