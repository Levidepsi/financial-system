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
insert into public.perfi_founder_slots(id,used) values(1,0) on conflict do nothing;
alter table public.perfi_paypal_orders enable row level security;
alter table public.perfi_paypal_access enable row level security;
alter table public.perfi_founder_slots enable row level security;
revoke all on public.perfi_paypal_orders,public.perfi_paypal_access,public.perfi_founder_slots from anon,authenticated;
grant all on public.perfi_paypal_orders,public.perfi_paypal_access,public.perfi_founder_slots to service_role;
create or replace function public.perfi_apply_paypal_payment(p_order_id text,p_capture_id text,p_user_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare o public.perfi_paypal_orders; existing public.perfi_paypal_access;
begin
 select * into o from perfi_paypal_orders where paypal_order_id=p_order_id and user_id=p_user_id for update;
 if not found then raise exception 'Unknown order'; end if;
 if o.status='completed' then return jsonb_build_object('status','completed','plan',o.plan); end if;
 if o.status<>'created' then raise exception 'Order cannot be completed'; end if;
 if (o.plan='annual' and o.expected_amount<>'299.00') or (o.plan='lifetime' and o.expected_amount<>'499.00') or o.currency<>'PHP' then raise exception 'Unexpected price'; end if;
 select * into existing from perfi_paypal_access where user_id=p_user_id for update;
 if found and existing.plan='lifetime' then raise exception 'Already has lifetime access'; end if;
 if o.plan='lifetime' then
   update perfi_founder_slots set used=used+1 where id=1 and used<50;
   if not found then raise exception 'Founder allocation exhausted; refund required'; end if;
 end if;
 insert into perfi_paypal_access(user_id,plan,expires_at,order_id)
 values(p_user_id,o.plan,case when o.plan='annual' then now()+interval '12 months' else null end,p_order_id)
 on conflict(user_id) do update set plan=excluded.plan,expires_at=excluded.expires_at,order_id=excluded.order_id,created_at=now();
 update perfi_paypal_orders set status='completed',paypal_capture_id=p_capture_id,completed_at=now() where paypal_order_id=p_order_id;
 return jsonb_build_object('status','completed','plan',o.plan);
end $$;
revoke all on function public.perfi_apply_paypal_payment(text,text,uuid) from public,anon,authenticated;
grant execute on function public.perfi_apply_paypal_payment(text,text,uuid) to service_role;
-- Preserve existing complimentary lifetime entitlements and inactivity protections.
create or replace function public.perfi_authorize(p_user_id uuid,p_session_id uuid,p_touch boolean default false)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare started timestamptz; activity public.perfi_login_activity; entitlement public.perfi_entitlements; paid public.perfi_paypal_access;
begin
 if not exists(select 1 from perfi_access_config where verified_at is not null) then return jsonb_build_object('status','not_ready'); end if;
 select created_at into started from auth.sessions where id=p_session_id and user_id=p_user_id;
 if not found then return jsonb_build_object('status','expired'); end if;
 insert into perfi_login_activity(session_id,user_id,last_activity_at) values(p_session_id,p_user_id,started) on conflict do nothing;
 select * into activity from perfi_login_activity where session_id=p_session_id for update;
 if activity.user_id<>p_user_id or activity.revoked_at is not null or activity.last_activity_at<=now()-interval '7 days' then return jsonb_build_object('status','expired'); end if;
 select * into entitlement from perfi_entitlements where user_id=p_user_id;
 if not found then
   select * into paid from perfi_paypal_access where user_id=p_user_id and (expires_at is null or expires_at>now());
   if not found then return jsonb_build_object('status','access_required'); end if;
 end if;
 if p_touch and activity.last_activity_at<now()-interval '5 minutes' then update perfi_login_activity set last_activity_at=now() where session_id=p_session_id; end if;
 return jsonb_build_object('status','active','source',case when entitlement.user_id is not null then entitlement.source else 'paypal' end,'access_type',case when entitlement.user_id is not null then entitlement.access_type else paid.plan end);
end $$;
revoke all on function public.perfi_authorize(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.perfi_authorize(uuid,uuid,boolean) to service_role;
commit;
