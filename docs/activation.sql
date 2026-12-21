begin;
create table public.activation_steps(
 user_id uuid not null references auth.users(id) on delete cascade,
 step text not null check(step in ('checkout_started','checkout_failed','checkout_completed','inbox_attempt','inbox_failed','inbox_verified','launch_attempt','launch_failed','launched')),
 occurred_at timestamptz not null default now(),
 primary key(user_id,step)
);
alter table public.activation_steps enable row level security;
revoke all on public.activation_steps from public,anon,authenticated;
grant select,insert on public.activation_steps to service_role;
create function public.record_activation(account_id uuid,milestone text) returns void language sql security invoker set search_path='' as $$
 insert into public.activation_steps(user_id,step) values(account_id,milestone)
 on conflict(user_id,step) do nothing;
$$;
revoke all on function public.record_activation(uuid,text) from public,anon,authenticated;
grant execute on function public.record_activation(uuid,text) to service_role;
commit;
