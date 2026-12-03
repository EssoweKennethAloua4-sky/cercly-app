-- Scenarios v0.18 (taux en retard), v0.19 (notifications push), v0.20 (releve du mois).
-- Base : ./build_db.sh demo with_v016 with_demo
-- Chaque ligne affiche OK (comportement attendu) ou FAILLE.
\set QUIET on
set client_min_messages = warning;

create table if not exists _res (n serial, test text, ok boolean, detail text);
truncate _res;
grant insert, select on _res to authenticated;
grant usage on sequence _res_n_seq to authenticated;

create or replace function _as(uid uuid, aal text default 'aal1') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'aal', aal, 'role', 'authenticated')::text, false);
end $$;
create or replace function _anon() returns void language sql as $$ select set_config('request.jwt.claims', '', false) $$;
create or replace function _ok(t text, ok boolean, d text default '') returns void language sql as $$
  insert into _res (test, ok, detail) values (t, ok, d) $$;

-- ------------------------------------------------------------------ jeu de donnees
-- p = president, s = secretaire, b = emprunteur, g = garant, x = autre membre
insert into auth.users (id, email, email_confirmed_at) values
 ('00000000-0000-0000-0000-0000000000b1', 'p@x.fr', now()),
 ('00000000-0000-0000-0000-0000000000b2', 's@x.fr', now()),
 ('00000000-0000-0000-0000-0000000000b3', 'b@x.fr', now()),
 ('00000000-0000-0000-0000-0000000000b4', 'g@x.fr', now()),
 ('00000000-0000-0000-0000-0000000000b5', 'x@x.fr', now());
select _as('00000000-0000-0000-0000-0000000000b1', 'aal2');
set role authenticated;
select public.create_group('Tontine taux', 'tontine', 'XOF', 'Pres') as gid \gset
reset role;
select _anon();
insert into public.memberships (group_id, user_id, display_name, is_secretary) values
 (:'gid', '00000000-0000-0000-0000-0000000000b2', 'Secr', true),
 (:'gid', '00000000-0000-0000-0000-0000000000b3', 'Emprunteur', false),
 (:'gid', '00000000-0000-0000-0000-0000000000b4', 'Garant', false),
 (:'gid', '00000000-0000-0000-0000-0000000000b5', 'Autre', false);
update public.group_modules set enabled = true where group_id = :'gid' and module = 'prets';
update public.groups set loan_escalation_from = current_date - 30 where id = :'gid';

-- Prets accordes (crees directement, comme apres une decision)
insert into public.loans (id, group_id, link_member_id, borrower_member_id, guarantor_name, guarantor_member_id, guarantor_check,
                          amount, due_date, status, interest_rate, interest, created_at, decided_at) values
 -- 7 jours, en retard de 2 jours (9 jours en tout) : reste a 10 %
 ('00000000-0000-0000-0000-0000000001a1', :'gid', '00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000000b3', 'Garant',
  '00000000-0000-0000-0000-0000000000b4', 'autre_membre', 10000, current_date - 2, 'validee', 10, 1000, now() - interval '9 days', now() - interval '9 days'),
 -- 7 jours, 15 jours en tout : passe a 15 %
 ('00000000-0000-0000-0000-0000000001a2', :'gid', '00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000000b3', 'Garant',
  '00000000-0000-0000-0000-0000000000b4', 'autre_membre', 20000, current_date - 8, 'validee', 10, 2000, now() - interval '15 days', now() - interval '15 days'),
 -- taux mis a 25 % par le president, 40 jours : ne baisse pas
 ('00000000-0000-0000-0000-0000000001a3', :'gid', '00000000-0000-0000-0000-0000000000b3', null, 'Garant',
  '00000000-0000-0000-0000-0000000000b4', 'autre_membre', 5000, current_date - 10, 'validee', 25, 1250, now() - interval '40 days', now() - interval '40 days'),
 -- 120 jours : bloque a 25 %
 ('00000000-0000-0000-0000-0000000001a4', :'gid', '00000000-0000-0000-0000-0000000000b3', null, 'Garant',
  '00000000-0000-0000-0000-0000000000b4', 'autre_membre', 8000, current_date - 60, 'validee', 20, 1600, now() - interval '120 days', now() - interval '120 days'),
 -- long pret pas encore echu : rien ne bouge
 ('00000000-0000-0000-0000-0000000001a5', :'gid', '00000000-0000-0000-0000-0000000000b3', null, 'Garant',
  '00000000-0000-0000-0000-0000000000b4', 'autre_membre', 7000, current_date + 5, 'validee', 10, 700, now() - interval '50 days', now() - interval '50 days'),
 -- 14e jour aujourd'hui : demain 15 % => avertissement
 ('00000000-0000-0000-0000-0000000001a6', :'gid', '00000000-0000-0000-0000-0000000000b3', null, 'Garant',
  '00000000-0000-0000-0000-0000000000b4', 'autre_membre', 6000, current_date - 3, 'validee', 10, 600, now() - interval '14 days', now() - interval '14 days');
insert into public.loan_borrowers (loan_id, name, phone, consent_at)
select id, 'Exterieur', '+22891' || lpad((row_number() over (order by id))::text, 6, '0'), now()
  from public.loans where id::text like '00000000-0000-0000-0000-0000000001a%';

-- ------------------------------------------------------------------ v0.18 taux en retard
select public.escalate_overdue_loans() as n_hausses \gset
do $$ declare r numeric; i numeric; begin
  select interest_rate into r from public.loans where id = '00000000-0000-0000-0000-0000000001a1';
  perform _ok('T1 Pret de 7 jours au 9e jour : reste a 10 %', r = 10, r::text);
  select interest_rate, interest into r, i from public.loans where id = '00000000-0000-0000-0000-0000000001a2';
  perform _ok('T2 Au 15e jour : 15 %, interet recalcule', r = 15 and i = 3000, r || ' % / ' || i);
  select interest_rate into r from public.loans where id = '00000000-0000-0000-0000-0000000001a3';
  perform _ok('T3 Un taux mis plus haut a la main ne baisse jamais', r = 25, r::text);
  select interest_rate into r from public.loans where id = '00000000-0000-0000-0000-0000000001a4';
  perform _ok('T4 Apres 92 jours : bloque a 25 %', r = 25, r::text);
  select interest_rate into r from public.loans where id = '00000000-0000-0000-0000-0000000001a5';
  perform _ok('T5 Pret pas encore echu : taux inchange', r = 10, r::text);
end $$;
do $$ declare who text; begin
  select string_agg(m.display_name, ',' order by m.display_name) into who
    from public.notifications n join public.memberships m on m.user_id = n.user_id and m.group_id = n.group_id
   where n.kind = 'pret_taux_augmente' and n.entity_id = '00000000-0000-0000-0000-0000000001a2';
  perform _ok('T6 Hausse : emprunteur, garant, president et secretaire prevenus (pas les autres)',
              who = 'Emprunteur,Garant,Pres,Secr', who);
end $$;
select public.escalate_overdue_loans() as n_bis \gset
do $$ declare n int; begin
  select count(*) into n from public.notifications where kind = 'pret_taux_avertissement' and entity_id = '00000000-0000-0000-0000-0000000001a6';
  -- emprunteur exterieur au groupe : garant, president, secretaire
  perform _ok('T7 Avertissement la veille d''une hausse, une seule fois', n = 3, n::text);
  select count(*) into n from public.notifications where kind = 'pret_taux_augmente' and entity_id = '00000000-0000-0000-0000-0000000001a2';
  perform _ok('T8 Deuxieme passage le meme jour : pas de double hausse', n = 4, n::text);
end $$;
do $$ declare r numeric; gid uuid; begin
  select group_id into gid from public.loans where id = '00000000-0000-0000-0000-0000000001a6';
  update public.groups set loan_escalation_from = current_date + 3 where id = gid;
  update public.loans set created_at = now() - interval '20 days', interest_rate = 10, interest = 600 where id = '00000000-0000-0000-0000-0000000001a6';
  perform public.escalate_overdue_loans();
  select interest_rate into r from public.loans where id = '00000000-0000-0000-0000-0000000001a6';
  perform _ok('T9 Avant la date d''entree en vigueur du groupe : pas de hausse', r = 10, r::text);
  update public.groups set loan_escalation_from = current_date - 30 where id = gid;
end $$;
do $$ declare n int; begin
  select count(*) into n from cron.job where jobname = 'cercly-taux-retard' and schedule = '5 0 * * *';
  perform _ok('T10 Verification chaque nuit a 0 h 05', n = 1, n::text);
end $$;
do $$ begin
  perform _as('00000000-0000-0000-0000-0000000000b1', 'aal2');
  set local role authenticated;
  perform public.escalate_overdue_loans();
  reset role;
  perform _ok('T11 Un utilisateur ne peut pas lancer la hausse lui-meme', false, 'execute');
exception when others then reset role; perform _ok('T11 Un utilisateur ne peut pas lancer la hausse lui-meme', true, sqlerrm); end $$;

-- ------------------------------------------------------------------ v0.19 notifications push
select _anon();
truncate net.calls;
do $$ begin
  perform _as('00000000-0000-0000-0000-0000000000b5', 'aal1');
  set local role authenticated;
  perform public.save_push_subscription('https://push.example/abc', 'cle-p256', 'cle-auth', 'Test');
  reset role;
  perform _ok('P1 Un membre enregistre son telephone', exists (select 1 from public.push_subscriptions where endpoint = 'https://push.example/abc'
              and user_id = '00000000-0000-0000-0000-0000000000b5'));
exception when others then reset role; perform _ok('P1 Un membre enregistre son telephone', false, sqlerrm); end $$;
do $$ declare n int; begin
  perform _as('00000000-0000-0000-0000-0000000000b4', 'aal1');
  set local role authenticated;
  select count(*) into n from public.push_subscriptions;
  reset role;
  perform _ok('P2 On ne voit pas les appareils des autres', n = 0, n::text);
end $$;
do $$ declare k text; begin
  perform _as('00000000-0000-0000-0000-0000000000b5', 'aal1');
  set local role authenticated;
  select p256dh into k from public.push_subscriptions limit 1;
  reset role;
  perform _ok('P3 Les cles de l''appareil ne sont pas lisibles, meme par soi', false, k);
exception when others then reset role; perform _ok('P3 Les cles de l''appareil ne sont pas lisibles, meme par soi', true, sqlerrm); end $$;
do $$ declare v text; begin
  perform _as('00000000-0000-0000-0000-0000000000b1', 'aal2');
  set local role authenticated;
  select value into v from public.push_config limit 1;
  reset role;
  perform _ok('P4 Les cles d''envoi et le secret ne sont pas lisibles', false, v);
exception when others then reset role; perform _ok('P4 Les cles d''envoi et le secret ne sont pas lisibles', true, sqlerrm); end $$;
do $$ declare me uuid := (select user_id from public.demo_settings); begin
  perform _as(me, 'aal1');
  set local role authenticated;
  perform public.save_push_subscription('https://push.example/demo', 'k', 'a', 'Test');
  reset role;
  perform _ok('P5 Le compte demo ne peut pas recevoir de notifications', false, 'enregistre');
exception when others then reset role; perform _ok('P5 Le compte demo ne peut pas recevoir de notifications', true, sqlerrm); end $$;
select _anon();
truncate net.calls;
insert into public.notifications (user_id, group_id, kind, details)
values ('00000000-0000-0000-0000-0000000000b5', :'gid', 'annonce', '{"title":"Test"}'),
       ('00000000-0000-0000-0000-0000000000b4', :'gid', 'annonce', '{"title":"Test"}');
do $$ declare n int; c record; secret text; begin
  select count(*) into n from net.calls;
  select * into c from net.calls limit 1;
  select value into secret from public.push_config where key = 'internal_secret';
  perform _ok('P6 Une seule demande d''envoi, avec le secret, pour la personne qui a un appareil',
              n = 1 and c.url like '%/functions/v1/send-push' and c.headers ->> 'x-cercly-secret' = secret
              and jsonb_array_length(c.body -> 'ids') = 1, n || ' ' || coalesce(c.body::text, ''));
end $$;
truncate net.calls;
insert into public.notifications (user_id, group_id, kind, details)
values ('00000000-0000-0000-0000-0000000000b4', :'gid', 'annonce', '{"title":"Test"}');
do $$ declare n int; begin
  select count(*) into n from net.calls;
  perform _ok('P7 Personne sans appareil : aucun appel', n = 0, n::text);
end $$;
do $$ begin
  perform _as('00000000-0000-0000-0000-0000000000b4', 'aal1');
  set local role authenticated;
  perform public.save_push_subscription('https://push.example/abc', 'k2', 'a2', 'Test');
  reset role;
  perform _ok('P8 Un telephone qui change de compte suit le dernier compte',
              (select user_id from public.push_subscriptions where endpoint = 'https://push.example/abc') = '00000000-0000-0000-0000-0000000000b4');
exception when others then reset role; perform _ok('P8 Un telephone qui change de compte', false, sqlerrm); end $$;

-- ------------------------------------------------------------------ v0.20 releve du mois
select _anon();
do $$ declare me uuid := (select user_id from public.demo_settings); gid uuid := public.demo_group_id(); s jsonb; c record; v_sum numeric; begin
  perform _as(me, 'aal1');
  set local role authenticated;
  s := public.monthly_statement(gid, current_date);
  select * into c from public.group_cash(gid);
  reset role;
  select coalesce(sum((m->>'delta')::numeric), 0) into v_sum from jsonb_array_elements(s->'moves') m;
  perform _ok('S1 Releve du mois en cours : solde de fin = « Sur le compte »',
              (s->>'opening')::numeric + v_sum = c.in_cash, ((s->>'opening')::numeric + v_sum) || ' / ' || c.in_cash);
  perform _ok('S2 Le releve contient les mouvements, les membres et les prets',
              jsonb_array_length(s->'moves') > 0 and jsonb_array_length(s->'members') = 11 and jsonb_array_length(s->'loans') >= 1,
              jsonb_array_length(s->'moves') || ' mouvements, ' || jsonb_array_length(s->'members') || ' membres, ' || jsonb_array_length(s->'loans') || ' prets');
end $$;
do $$ declare gid uuid; s jsonb; begin
  select group_id into gid from public.memberships where user_id = '00000000-0000-0000-0000-0000000000b5';
  perform _as('00000000-0000-0000-0000-0000000000b5', 'aal1');
  set local role authenticated;
  s := public.monthly_statement(gid, current_date);
  reset role;
  perform _ok('S3 Un simple membre ne peut pas obtenir le releve', false, 'obtenu');
exception when others then reset role; perform _ok('S3 Un simple membre ne peut pas obtenir le releve', true, sqlerrm); end $$;
-- Pret marque rembourse sans le detail des remboursements : compte quand meme dans le releve
do $$ declare gid uuid; s jsonb; c record; v_sum numeric; n int; begin
  select group_id into gid from public.memberships where user_id = '00000000-0000-0000-0000-0000000000b5';
  insert into public.loans (group_id, link_member_id, guarantor_name, guarantor_check, amount, due_date, status, interest_rate, interest, created_at, decided_at)
  values (gid, '00000000-0000-0000-0000-0000000000b3', 'Garant', 'inconnu', 3000, current_date - 1, 'remboursee', 10, 300, now() - interval '5 days', now() - interval '5 days');
  perform _as('00000000-0000-0000-0000-0000000000b1', 'aal2');
  set local role authenticated;
  s := public.monthly_statement(gid, current_date);
  select * into c from public.group_cash(gid);
  reset role;
  select coalesce(sum((m->>'delta')::numeric), 0), count(*) filter (where m->>'kind' = 'solde') into v_sum, n from jsonb_array_elements(s->'moves') m;
  perform _ok('S4 Ancien pret rembourse sans detail : le solde suit toujours « Sur le compte »',
              (s->>'opening')::numeric + v_sum = c.in_cash and n = 1, ((s->>'opening')::numeric + v_sum) || ' / ' || c.in_cash || ' (' || n || ' ligne solde)');
end $$;
select _anon();
truncate net.calls;
select public.request_monthly_statements();
do $$ declare c record; n int; begin
  select * into c from net.calls limit 1;
  select count(*) into n from cron.job where jobname = 'cercly-releve-mensuel' and schedule = '0 6 1 * *';
  perform _ok('S5 Le 1er du mois a 6 h, demande du releve du mois ecoule',
              n = 1 and c.url like '%/monthly-statement' and (c.body->>'month')::date = (date_trunc('month', current_date) - interval '1 month')::date,
              coalesce(c.body::text, 'aucun appel'));
end $$;

-- ------------------------------------------------------------------ v0.21 bilan sur une periode
do $$ declare me uuid := (select user_id from public.demo_settings); gid uuid := public.demo_group_id(); s jsonb; c record; v_sum numeric; begin
  perform _as(me, 'aal1');
  set local role authenticated;
  s := public.group_statement(gid, null, null);
  select * into c from public.group_cash(gid);
  reset role;
  select coalesce(sum((m->>'delta')::numeric), 0) into v_sum from jsonb_array_elements(s->'moves') m;
  perform _ok('B1 Bilan depuis le debut : part de 0, finit sur « Sur le compte », jusqu''a aujourd''hui',
              (s->>'opening')::numeric = 0 and v_sum = c.in_cash and (s->>'end')::date = current_date,
              (s->>'opening') || ' -> ' || v_sum || ' / ' || c.in_cash || ' au ' || (s->>'end'));
  perform _ok('B2 Le debut est la premiere operation du groupe, ou le debut du suivi s''il est plus ancien',
              (s->>'start')::date = least((select start_month from public.groups where id = gid),
                                          (select min(d) from public._group_moves(gid))), s->>'start');
end $$;
do $$ declare gid uuid; s jsonb; begin
  select group_id into gid from public.memberships where user_id = '00000000-0000-0000-0000-0000000000b5';
  perform _as('00000000-0000-0000-0000-0000000000b5', 'aal1');
  set local role authenticated;
  s := public.group_statement(gid, null, null);
  reset role;
  perform _ok('B3 Un simple membre ne peut pas obtenir le bilan', false, 'obtenu');
exception when others then reset role; perform _ok('B3 Un simple membre ne peut pas obtenir le bilan', true, sqlerrm); end $$;
do $$ declare s jsonb; m jsonb; begin
  s := public.group_statement(public.demo_group_id(), date '2026-11-01', date '2026-11-30');
  m := public.monthly_statement(public.demo_group_id(), date '2026-11-15');
  perform _ok('B4 Le releve du mois = le bilan du 1er au dernier jour',
              (s - 'generated_at') = (m - 'generated_at'), (s->>'start') || ' ' || (s->>'end'));
end $$;
select _anon();

select case when ok then 'OK     ' else 'FAILLE ' end || test || case when ok then '' else '  -> ' || coalesce(detail, '') end as resultat
from _res order by n;
