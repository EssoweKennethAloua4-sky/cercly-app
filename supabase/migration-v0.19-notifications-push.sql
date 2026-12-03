-- =====================================================================
-- Cercly v0.19 : notifications sur le telephone (comme WhatsApp)
-- A executer une fois dans Supabase (apres la v0.18) : SQL Editor > New query > Run.
-- Puis deployer la fonction supabase/functions/send-push (voir LISEZMOI, « Notifications »).
--
-- Fonctionnement :
--   1. Dans Reglages, chaque personne active les notifications sur son telephone ou son ordinateur :
--      l'appareil est enregistre dans push_subscriptions (une ligne par appareil).
--   2. Chaque fois qu'une notification est creee dans l'application, la base appelle la fonction
--      send-push, qui l'envoie aux appareils de la personne. Rien d'autre ne change.
--   3. Les cles d'envoi (VAPID) sont creees par la fonction au premier appel et gardees dans push_config,
--      une table que personne ne peut lire depuis l'application.
-- Le compte demo ne peut pas activer les notifications (sinon tous les visiteurs les recevraient).
-- Tout est dans une transaction : en cas d'erreur, rien n'est modifie.
-- =====================================================================

begin;

create extension if not exists pg_net;

-- Reglages internes : adresse des fonctions, secret entre la base et les fonctions, cles VAPID
create table if not exists public.push_config (
  key text primary key,
  value text not null
);
alter table public.push_config enable row level security;   -- aucune lecture depuis l'application
revoke all on public.push_config from anon, authenticated;

insert into public.push_config (key, value) values
  -- Adresse des fonctions du projet (Project Settings > API > Project URL, suivie de /functions/v1)
  ('functions_url', 'https://eowlsspnnnqznlmzvbhb.supabase.co/functions/v1'),
  -- Secret que la base envoie aux fonctions : personne d'autre ne peut les declencher
  ('internal_secret', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (key) do nothing;

-- Un appareil = un abonnement (adresse fournie par le navigateur + 2 cles)
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  endpoint text not null unique check (endpoint like 'https://%' and char_length(endpoint) <= 1000),
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  user_agent text check (char_length(user_agent) <= 300),
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
drop policy if exists push_subscriptions_select on public.push_subscriptions;
create policy push_subscriptions_select on public.push_subscriptions for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists mfa_guard on public.push_subscriptions;
create policy mfa_guard on public.push_subscriptions as restrictive for all to authenticated
  using (public.mfa_session_ok()) with check (public.mfa_session_ok());
revoke all on public.push_subscriptions from anon, authenticated;
grant select (id, endpoint, created_at) on public.push_subscriptions to authenticated;   -- jamais les cles

drop trigger if exists demo_guard on public.push_subscriptions;
create trigger demo_guard before insert or update on public.push_subscriptions
  for each row execute function public.demo_guard();

-- Enregistrer cet appareil pour la personne connectee (un appareil passe d'un compte a l'autre : il suit le dernier)
create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null then raise exception 'Connexion requise'; end if;
  if not public.mfa_session_ok() then raise exception 'Double authentification requise'; end if;
  if (select count(*) from public.push_subscriptions s where s.user_id = (select auth.uid())) >= 10 then
    delete from public.push_subscriptions where id = (select s.id from public.push_subscriptions s
      where s.user_id = (select auth.uid()) order by s.created_at limit 1);
  end if;
  delete from public.push_subscriptions where endpoint = p_endpoint;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
    values ((select auth.uid()), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300));
end $$;

create or replace function public.delete_push_subscription(p_endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = (select auth.uid()) $$;

revoke all on function public.save_push_subscription(text, text, text, text), public.delete_push_subscription(text)
  from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text), public.delete_push_subscription(text)
  to authenticated;

-- Nouvelles notifications : un seul appel a send-push par instruction, avec la liste des notifications,
-- et seulement si l'une des personnes concernees a un appareil enregistre.
create or replace function public.push_new_notifications() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_ids uuid[]; v_url text; v_secret text;
begin
  select array_agg(n.id) into v_ids from new_rows n
   where exists (select 1 from public.push_subscriptions s where s.user_id = n.user_id);
  if v_ids is null then return null; end if;
  select value into v_url from public.push_config where key = 'functions_url';
  select value into v_secret from public.push_config where key = 'internal_secret';
  if v_url is null or v_secret is null then return null; end if;
  perform net.http_post(
    url := v_url || '/send-push',
    body := jsonb_build_object('ids', to_jsonb(v_ids)),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cercly-secret', v_secret),
    timeout_milliseconds := 10000);
  return null;
exception when others then
  -- Une notification sur le telephone ne doit jamais empecher l'action dans l'application
  raise warning 'Notification push non envoyee : %', sqlerrm;
  return null;
end $$;
drop trigger if exists push_new_notifications on public.notifications;
create trigger push_new_notifications after insert on public.notifications
  referencing new table as new_rows for each statement execute function public.push_new_notifications();

revoke all on function public.push_new_notifications() from public, anon, authenticated;

-- La fonction send-push (cle service_role) lit les reglages, les appareils et les notifications
grant select, insert, update on public.push_config to service_role;
grant select, delete on public.push_subscriptions to service_role;

commit;
