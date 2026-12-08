begin;

alter table public.monea_accounts add column carried_months text[] not null default '{}';

create function public.monea_carry_forward(p_user_id uuid, p_revision integer, p_month text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  account public.monea_accounts;
  previous_month text;
  copies jsonb := '[]';
begin
  select * into account from public.monea_accounts where user_id = p_user_id for update;
  if not found then raise exception 'ACCOUNT_MISSING'; end if;
  if p_revision is null or p_revision <> account.revision then raise exception 'REVISION_CONFLICT'; end if;
  if p_month is null or p_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then raise exception 'INVALID_MONTH'; end if;
  if not (p_month = any(account.carried_months)) then
    previous_month := to_char((p_month || '-01')::date - interval '1 month', 'YYYY-MM');
    if not exists (select 1 from jsonb_array_elements(account.transactions) t where left(t->>'date', 7) = p_month) then
      select coalesce(jsonb_agg(t || jsonb_build_object(
        'id', gen_random_uuid()::text, 'date', p_month || '-01', 'paid', false)), '[]')
        into copies from jsonb_array_elements(account.transactions) t where left(t->>'date', 7) = previous_month;
    end if;
    update public.monea_accounts set transactions = transactions || copies,
      carried_months = array_append(carried_months, p_month), revision = revision + 1, updated_at = now()
      where user_id = p_user_id returning * into account;
  end if;
  return jsonb_build_object('transactions', account.transactions, 'revision', account.revision,
    'categories', public.monea_categories_for(p_user_id), 'plan', 'free');
end;
$$;

revoke all on function public.monea_carry_forward(uuid, integer, text) from public, anon, authenticated;
grant execute on function public.monea_carry_forward(uuid, integer, text) to service_role;
commit;
