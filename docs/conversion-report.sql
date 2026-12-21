with journey as (
 select u.id,u.created_at,
 case when u.raw_app_meta_data->>'provider'='email' and u.raw_user_meta_data->>'signup_entry' in ('hero','pricing','nav','footer','direct','redesign') then u.raw_user_meta_data->>'signup_entry' else 'unknown' end as source,
 u.email_confirmed_at is not null verified,
 exists(select from public.subscriptions s where s.user_id=u.id and s.stripe_subscription_id is not null and s.status in ('trialing','active')) live_subscription,
 exists(select from public.billing_payments b where b.user_id=u.id and b.kind='subscription' and b.amount_usd>0) paid,
 exists(select from public.smtp_accounts m where m.user_id=u.id and m.is_active and m.is_verified and not coalesce(m.is_seed,false)) ready,
 exists(select from public.campaigns c where c.user_id=u.id and (c.started_at is not null or c.status in ('running','scheduled','paused','completed'))) launched,
 (select min(a.occurred_at) from public.campaign_activities a join public.campaigns c on a.campaign_id=c.id where c.user_id=u.id and a.activity_type='sent' and a.occurred_at>=u.created_at) sent,
 array(select step from public.activation_steps x where x.user_id=u.id) steps
 from auth.users u where u.deleted_at is null and u.invited_at is null and not coalesce(u.is_anonymous,false)
)
select coalesce(source,'Total') entry,count(*) registrations,count(*) filter(where verified) verified,
count(*) filter(where 'checkout_started'=any(steps)) checkout_started,
count(*) filter(where 'checkout_completed'=any(steps)) checkout_completed,
count(*) filter(where live_subscription) active_or_trial,
count(*) filter(where paid) ever_paid,
count(*) filter(where ready or 'inbox_verified'=any(steps)) inbox_verified,
count(*) filter(where launched or 'launched'=any(steps)) campaign_launched,
count(sent) first_send,
count(*) filter(where 'checkout_completed'=any(steps) and sent is not null) checkout_and_send,
round(100*avg((sent is not null)::int),1) signup_to_send_pct,
round(100*avg(coalesce(sent<=created_at+interval '7 days',false)::int) filter(where created_at<=now()-interval '7 days'),1) send_in_week_pct
from journey group by rollup(source) order by grouping(source) desc,1;
