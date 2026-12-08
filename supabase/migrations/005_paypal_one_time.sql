-- Apply after 004_lifetime_activation.sql. Service role only.
begin;
create table if not exists public.perfi_paypal_orders (
 paypal_order_id text primary key, user_id uuid not null references auth.users(id),
 plan text not null check (plan in ('annual','lifetime')),
 expected_amount text not null, currency text not null check (currency='PHP'),
 status text not null default 'created' check (status in ('created','completed','refunded')),
 paypal_capture_id text unique, created_at timestamptz not null default now(),
 completed_at timestamptz
);
create table if not exists public.perfi_paypal_access (
 user_id uuid primary key references auth.users(id), plan text not null check (plan in ('annual','lifetime')),
 expires_at timestamptz, order_id text not null unique references public.perfi_paypal_orders(paypal_order_id),
 created_at timestamptz not null default now()
);
create table if not exists public.perfi_founder_slots (id integer primary key check (id=1), used integer not null default 0 check (used between 0 and 50));

alter table public.perfi_paypal_orders enable row level security;
alter table public.perfi_paypal_access enable row level security;
alter table public.perfi_founder_slots enable row level security;
revoke all on public.perfi_paypal_orders,public.perfi_paypal_access,public.perfi_founder_slots from anon,authenticated;
grant all on public.perfi_paypal_orders,public.perfi_paypal_access,public.perfi_founder_slots to service_role;

-- Existing production authorization remains untouched.
alter table public.perfi_paypal_orders add column if not exists payment_environment text not null default 'sandbox' check (payment_environment in ('sandbox','live'));
alter table public.perfi_paypal_access add column if not exists payment_environment text not null default 'sandbox' check (payment_environment in ('sandbox','live'));
alter table public.perfi_paypal_access drop constraint if exists perfi_paypal_access_pkey;
alter table public.perfi_paypal_access add primary key(user_id,payment_environment);
alter table public.perfi_founder_slots add column if not exists payment_environment text not null default 'live' check (payment_environment in ('sandbox','live'));
alter table public.perfi_founder_slots drop constraint if exists perfi_founder_slots_pkey;
alter table public.perfi_founder_slots add primary key(id,payment_environment);
insert into public.perfi_founder_slots(id,used,payment_environment) values(1,0,'sandbox') on conflict do nothing;
drop function if exists public.perfi_apply_paypal_payment(text,text,uuid);
insert into public.perfi_founder_slots(id,used,payment_environment) values(1,0,'live') on conflict do nothing;
create or replace function public.perfi_apply_paypal_payment(p_order_id text,p_capture_id text,p_user_id uuid,p_environment text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare o public.perfi_paypal_orders; existing public.perfi_paypal_access;
begin
 if p_environment is distinct from 'sandbox' then raise exception 'Only sandbox is enabled'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || p_environment,0));
 select * into o from perfi_paypal_orders where paypal_order_id=p_order_id and user_id=p_user_id and payment_environment=p_environment for update;
 if not found then raise exception 'Unknown order'; end if;
 if o.status='completed' then return jsonb_build_object('status','completed','plan',o.plan); end if;
 if o.status<>'created' then raise exception 'Order cannot be completed'; end if;
 if (o.plan='annual' and o.expected_amount<>'299.00') or (o.plan='lifetime' and o.expected_amount<>'499.00') or o.currency<>'PHP' then raise exception 'Unexpected price'; end if;
 select * into existing from perfi_paypal_access where user_id=p_user_id and payment_environment=p_environment for update;
 if found and existing.plan='lifetime' then raise exception 'Already has lifetime access'; end if;
 if o.plan='lifetime' then
   update perfi_founder_slots set used=used+1 where id=1 and payment_environment=p_environment and used<50;
   if not found then raise exception 'Founder allocation exhausted; refund required'; end if;
 end if;
 insert into perfi_paypal_access(user_id,plan,expires_at,order_id,payment_environment)
 values(p_user_id,o.plan,case when o.plan='annual' then greatest(now(),coalesce(existing.expires_at,now()))+interval '12 months' else null end,p_order_id,p_environment)
 on conflict(user_id,payment_environment) do update set plan=excluded.plan,expires_at=excluded.expires_at,order_id=excluded.order_id,created_at=now();
 update perfi_paypal_orders set status='completed',paypal_capture_id=p_capture_id,completed_at=now() where paypal_order_id=p_order_id;
 return jsonb_build_object('status','completed','plan',o.plan);
end $$;
revoke all on function public.perfi_apply_paypal_payment(text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.perfi_apply_paypal_payment(text,text,uuid,text) to service_role;
commit;
