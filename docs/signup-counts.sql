-- Already provisioned on production. Bootstrap empty environments before API rollout.
begin;
create table public.signup_counts (
 day date not null default (now() at time zone 'UTC')::date,
 event_name text not null check(event_name in ('landing','signup','submit','error','verify_prompt','resend','google','azure','guided')),
 entry text not null check(entry in ('direct','hero','nav','pricing','footer','redesign','unknown')),
 hits bigint not null default 1,
 primary key(day,event_name,entry)
);
alter table public.signup_counts enable row level security;
revoke all on public.signup_counts from public,anon,authenticated;
grant select,insert,update on public.signup_counts to service_role;
create function public.count_signup_event(kind text,placement text) returns void
language sql security invoker set search_path='' as $$
 insert into public.signup_counts(event_name,entry) values(kind,placement)
 on conflict(day,event_name,entry) do update set hits=public.signup_counts.hits+1;
$$;
revoke all on function public.count_signup_event(text,text) from public,anon,authenticated;
grant execute on function public.count_signup_event(text,text) to service_role;
commit;
