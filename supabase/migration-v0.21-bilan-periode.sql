-- =====================================================================
-- Cercly v0.21 : bilan sur une periode, y compris « depuis le debut »
-- A executer une fois dans Supabase (apres la v0.20) : SQL Editor > New query > Run.
-- Puis redeployer la fonction supabase/functions/monthly-statement.
--
--   - group_statement(groupe, du, au) : meme contenu que le releve du mois, sur la periode choisie.
--     Sans date de debut : depuis la toute premiere operation du groupe.
--   - monthly_statement (v0.20) devient un cas particulier : du 1er au dernier jour du mois.
--   - Dans Reglages, le president et le secretaire choisissent « Depuis le début » ou un mois,
--     puis telechargent le PDF ou l'envoient par e-mail au president et au secretaire.
-- Tout est dans une transaction : en cas d'erreur, rien n'est modifie.
-- =====================================================================

begin;

create or replace function public.group_statement(p_group uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  g public.groups;
  v_start date;
  v_end date;   -- non compris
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

  -- « Depuis le debut » : la premiere operation du groupe (ou le debut du suivi s'il est plus ancien)
  v_start := coalesce(p_from, least(g.start_month, (select min(d) from public._group_moves(p_group))), g.created_at::date);
  v_end := coalesce(p_to, current_date) + 1;
  if v_end <= v_start then raise exception 'Période invalide'; end if;
  if v_end - v_start > 3700 then raise exception 'Période trop longue (10 ans au plus)'; end if;

  select coalesce(sum(delta), 0) into v_open from public._group_moves(p_group) where d < v_start;

  select coalesce(jsonb_agg(jsonb_build_object('date', d, 'kind', kind, 'who', who, 'delta', delta,
           'penalty', penalty, 'fee', fee, 'note', note) order by d, delta desc), '[]'::jsonb)
    into v_moves from public._group_moves(p_group) where d >= v_start and d < v_end;

  -- Nombre de mois dus a la fin de la periode (meme regle que l'ecran Suivi)
  v_months := case when g.start_month is null then 0
                   else greatest(0, (extract(year from v_end - 1) - extract(year from g.start_month)) * 12
                                    + extract(month from v_end - 1) - extract(month from g.start_month) + 1)::int end;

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

  -- Prets non soldes a la fin de la periode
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

-- Le releve du mois : du 1er au dernier jour du mois
create or replace function public.monthly_statement(p_group uuid, p_month date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select public.group_statement(p_group, date_trunc('month', p_month)::date,
                                (date_trunc('month', p_month) + interval '1 month - 1 day')::date) $$;

revoke all on function public.group_statement(uuid, date, date) from public, anon, authenticated;
grant execute on function public.group_statement(uuid, date, date) to authenticated, service_role;   -- verifie le role a l'interieur

commit;
