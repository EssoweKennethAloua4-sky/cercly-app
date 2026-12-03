-- =====================================================================
-- Cercly v0.20 : releve du mois en PDF, comme un releve bancaire
-- A executer une fois dans Supabase (apres la v0.19) : SQL Editor > New query > Run.
-- Puis deployer la fonction supabase/functions/monthly-statement (voir LISEZMOI, « Relevé du mois »).
--
--   - Le 1er de chaque mois a 6 h (UTC, heure de Lome), le releve du mois ecoule est envoye par e-mail
--     au president et au secretaire de chaque groupe, et une notification les previent.
--   - Le president et le secretaire peuvent aussi le telecharger a tout moment dans Reglages.
--   - Contenu : solde au debut du mois, chaque mouvement (cotisations, prets accordes, remboursements)
--     avec le solde apres chaque ligne, solde a la fin du mois, situation de chaque membre, prets en cours.
--   - Le solde de fin correspond a « Sur le compte » de l'ecran Suivi.
-- Tout est dans une transaction : en cas d'erreur, rien n'est modifie.
-- =====================================================================

begin;

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'annonce','rappel_nouveau','cotisation_nouvelle','cotisation_pour_vous','cotisation_validee','cotisation_rejetee',
  'cotisation_validee_groupe',
  'pret_demande','pret_garant_demande','pret_garant_confirme','pret_garant_refuse','pret_ouvert_au_vote',
  'pret_validee','pret_refusee','pret_remboursee','pret_annulee','membre_rejoint','presidence_transmise',
  'pret_echeance','pret_remboursement','secretaire_nomme','secretaire_retire',
  'membre_en_attente','pret_a_votre_nom','pret_remboursement_annule',
  'pret_taux_avertissement','pret_taux_augmente','releve_mensuel'));

-- Tous les mouvements d'argent du groupe, avec leur date (meme calcul que « Sur le compte »)
create or replace function public._group_moves(p_group uuid)
returns table (d date, kind text, who text, delta numeric, penalty numeric, fee numeric, note text)
language sql stable security definer set search_path = '' as $$
  -- Cotisations validees : ce qui entre dans la caisse = envoye - frais d'envoi (penalite comprise)
  select c.paid_on, 'cotisation', m.display_name, c.amount - c.fee, c.penalty, c.fee, c.note
    from public.contributions c
    join public.memberships m on m.group_id = c.group_id and m.user_id = c.for_user_id
   where c.group_id = p_group and c.status = 'validee'
  union all
  -- Prets accordes : l'argent sort le jour de la decision
  select coalesce(l.decided_at, l.created_at)::date, 'pret', public._loan_name(l), -l.amount, 0, 0, null
    from public.loans l where l.group_id = p_group and l.status in ('validee', 'remboursee')
  union all
  -- Remboursements, interets compris
  select r.paid_on, 'remboursement', public._loan_name(l), r.amount, 0, 0, r.note
    from public.loan_repayments r join public.loans l on l.id = r.loan_id
   where r.group_id = p_group
  union all
  -- Pret marque « rembourse » avant le detail des remboursements (v0.14) : le reste, a l'echeance
  select l.due_date, 'solde', public._loan_name(l), l.amount + l.interest - coalesce(sum(r.amount), 0), 0, 0, null
    from public.loans l left join public.loan_repayments r on r.loan_id = l.id
   where l.group_id = p_group and l.status = 'remboursee'
   group by l.id
  having coalesce(sum(r.amount), 0) < l.amount + l.interest $$;

-- Le releve d'un mois (p_month : n'importe quel jour du mois), en JSON pour la fonction qui fait le PDF
create or replace function public.monthly_statement(p_group uuid, p_month date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  g public.groups;
  v_start date := date_trunc('month', p_month)::date;
  v_end date := (date_trunc('month', p_month) + interval '1 month')::date;   -- non compris
  v_open numeric;
  v_moves jsonb;
  v_members jsonb;
  v_loans jsonb;
  v_months int;
begin
  -- Sans session (tache du 1er du mois) : autorise. Avec une session : president ou secretaire seulement.
  if (select auth.uid()) is not null and not public.is_president(p_group) then
    raise exception 'Réservé au président et au secrétaire';
  end if;
  select * into g from public.groups where id = p_group;
  if not found then raise exception 'Groupe introuvable'; end if;

  select coalesce(sum(delta), 0) into v_open from public._group_moves(p_group) where d < v_start;

  select coalesce(jsonb_agg(jsonb_build_object('date', d, 'kind', kind, 'who', who, 'delta', delta,
           'penalty', penalty, 'fee', fee, 'note', note) order by d, delta desc), '[]'::jsonb)
    into v_moves from public._group_moves(p_group) where d >= v_start and d < v_end;

  -- Nombre de mois dus a la fin de ce mois (meme regle que l'ecran Suivi)
  v_months := case when g.start_month is null then 0
                   else greatest(0, (extract(year from v_start) - extract(year from g.start_month)) * 12
                                    + extract(month from v_start) - extract(month from g.start_month) + 1)::int end;

  select coalesce(jsonb_agg(x order by x->>'name'), '[]'::jsonb) into v_members from (
    select jsonb_build_object(
      'name', m.display_name,
      'month_paid', coalesce(sum(c.amount - c.fee - c.penalty) filter (where c.status = 'validee' and c.paid_on >= v_start and c.paid_on < v_end), 0),
      'month_pending', coalesce(sum(c.amount - c.fee - c.penalty) filter (where c.status = 'en_attente' and c.paid_on < v_end), 0),
      'total_paid', coalesce(sum(c.amount - c.fee - c.penalty) filter (where c.status = 'validee' and c.paid_on < v_end), 0),
      'due', case when g.expected_amount is null then null else g.initial_amount + g.expected_amount * v_months end
    ) as x
      from public.memberships m
      left join public.contributions c on c.group_id = m.group_id and c.for_user_id = m.user_id
     where m.group_id = p_group and m.status = 'active'
     group by m.user_id, m.display_name
  ) s;

  -- Prets non soldes a la fin du mois
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', public._loan_name(l), 'amount', l.amount, 'rate', l.interest_rate, 'interest', l.interest,
           'repaid', coalesce((select sum(r.amount) from public.loan_repayments r where r.loan_id = l.id and r.paid_on < v_end), 0),
           'due_date', l.due_date) order by l.due_date), '[]'::jsonb)
    into v_loans from public.loans l
   where l.group_id = p_group and l.status = 'validee' and coalesce(l.decided_at, l.created_at)::date < v_end;

  return jsonb_build_object(
    'group', g.name, 'currency', g.currency, 'start', v_start, 'end', v_end - 1,
    'opening', v_open, 'moves', v_moves, 'members', v_members, 'loans', v_loans,
    'generated_at', now());
end $$;

revoke all on function public._group_moves(uuid), public.monthly_statement(uuid, date) from public, anon, authenticated;
grant execute on function public.monthly_statement(uuid, date) to authenticated, service_role;   -- verifie le role a l'interieur
grant select on public.demo_settings to service_role;   -- la fonction du releve saute le groupe de demonstration

-- Le 1er du mois a 6 h : la base demande a la fonction d'envoyer les releves du mois ecoule
create or replace function public.request_monthly_statements() returns void
language plpgsql security definer set search_path = '' as $$
declare v_url text; v_secret text;
begin
  select value into v_url from public.push_config where key = 'functions_url';
  select value into v_secret from public.push_config where key = 'internal_secret';
  perform net.http_post(
    url := v_url || '/monthly-statement',
    body := jsonb_build_object('month', (date_trunc('month', current_date) - interval '1 month')::date),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cercly-secret', v_secret),
    timeout_milliseconds := 60000);
end $$;
revoke all on function public.request_monthly_statements() from public, anon, authenticated;

do $$
begin
  perform cron.unschedule('cercly-releve-mensuel') where exists (select 1 from cron.job where jobname = 'cercly-releve-mensuel');
  perform cron.schedule('cercly-releve-mensuel', '0 6 1 * *', 'select public.request_monthly_statements()');
end $$;

commit;
