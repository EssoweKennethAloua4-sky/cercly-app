-- =====================================================================
-- Cercly v0.18 : le taux d'un pret en retard monte tout seul
-- A executer une fois dans Supabase (apres la v0.17) : SQL Editor > New query > Run.
--
-- Regle : une fois l'echeance passee, le taux suit la duree reelle du pret (de la demande a aujourd'hui)
-- dans le bareme du groupe. Exemple avec le bareme par defaut (14 j 10 %, 31 j 15 %, 62 j 20 %, 92 j 25 %) :
-- un pret de 7 jours reste a 10 % jusqu'au 14e jour, passe a 15 % le 15e, a 20 % le 32e, a 25 % le 63e,
-- puis reste a 25 %. Le taux ne baisse jamais (un taux mis plus haut par le president est garde).
-- L'interet est recalcule sur le montant prete ; le total du change, les remboursements deja faits restent.
--
-- Chaque jour a 0 h 05 (UTC, heure de Lome) :
--   - la veille d'une hausse : l'emprunteur, le garant, le president et le secretaire sont prevenus ;
--   - le jour de la hausse : le taux et l'interet changent, les memes personnes sont prevenues.
-- Groupes existants : la hausse ne s'applique qu'a partir de 3 jours apres cette migration,
-- et les prets deja en retard recoivent tout de suite un avertissement avec la date.
-- Tout est dans une transaction : en cas d'erreur, rien n'est modifie.
-- =====================================================================

begin;

-- A partir de quand la hausse automatique s'applique dans le groupe
alter table public.groups add column if not exists loan_escalation_from date not null default current_date;
update public.groups set loan_escalation_from = current_date + 3;

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'annonce','rappel_nouveau','cotisation_nouvelle','cotisation_pour_vous','cotisation_validee','cotisation_rejetee',
  'cotisation_validee_groupe',
  'pret_demande','pret_garant_demande','pret_garant_confirme','pret_garant_refuse','pret_ouvert_au_vote',
  'pret_validee','pret_refusee','pret_remboursee','pret_annulee','membre_rejoint','presidence_transmise',
  'pret_echeance','pret_remboursement','secretaire_nomme','secretaire_retire',
  'membre_en_attente','pret_a_votre_nom','pret_remboursement_annule',
  'pret_taux_avertissement','pret_taux_augmente'));

-- Avertissements deja envoyes (un seul par pret et par nouveau taux)
create table if not exists public.loan_rate_warnings (
  loan_id uuid not null references public.loans (id) on delete cascade,
  rate numeric(5,2) not null,
  sent_at timestamptz not null default now(),
  primary key (loan_id, rate)
);
alter table public.loan_rate_warnings enable row level security;   -- aucune lecture directe
revoke all on public.loan_rate_warnings from anon, authenticated;

-- Taux que doit avoir un pret a une date donnee (jamais en dessous de son taux actuel)
create or replace function public.loan_rate_on(l public.loans, p_day date) returns numeric
language sql stable security definer set search_path = '' as $$
  select greatest(coalesce(l.interest_rate, 0),
                  public.loan_rate_for(l.group_id, greatest(1, p_day - l.created_at::date))) $$;

-- Previent l'emprunteur (s'il est membre), le garant, le president et le secretaire
create or replace function public._notify_loan_people(l public.loans, p_kind text, p_details jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, group_id, kind, entity_id, details)
  select m.user_id, l.group_id, p_kind, l.id, p_details
    from public.memberships m
   where m.group_id = l.group_id and m.status = 'active'
     and (m.is_president or m.is_secretary or m.user_id = l.borrower_member_id or m.user_id = l.guarantor_member_id) $$;

create or replace function public.escalate_overdue_loans() returns int
language plpgsql security definer set search_path = '' as $$
declare
  l public.loans;
  v_from date;
  v_today numeric;
  v_tomorrow numeric;
  v_count int := 0;
begin
  for l in select * from public.loans where status = 'validee' and due_date < current_date + 1 for update loop
    select g.loan_escalation_from into v_from from public.groups g where g.id = l.group_id;

    -- Hausse du jour : seulement apres l'echeance, et a partir de la date d'entree en vigueur du groupe
    v_today := public.loan_rate_on(l, current_date);
    if l.due_date < current_date and current_date >= v_from and v_today > coalesce(l.interest_rate, 0) then
      update public.loans set interest_rate = v_today, interest = round(amount * v_today / 100)
       where id = l.id returning * into l;
      perform public._notify_loan_people(l, 'pret_taux_augmente', jsonb_build_object(
        'amount', l.amount, 'rate', l.interest_rate, 'total', l.amount + l.interest, 'name', public._loan_name(l)));
      v_count := v_count + 1;
    end if;

    -- Avertissement la veille d'une hausse (une seule fois par taux)
    v_tomorrow := public.loan_rate_on(l, current_date + 1);
    if l.due_date < current_date + 1 and current_date + 1 >= v_from and v_tomorrow > coalesce(l.interest_rate, 0)
       and not exists (select 1 from public.loan_rate_warnings w where w.loan_id = l.id and w.rate = v_tomorrow) then
      insert into public.loan_rate_warnings (loan_id, rate) values (l.id, v_tomorrow);
      perform public._notify_loan_people(l, 'pret_taux_avertissement', jsonb_build_object(
        'amount', l.amount, 'rate', v_tomorrow, 'total', l.amount + round(l.amount * v_tomorrow / 100),
        'date', current_date + 1, 'name', public._loan_name(l)));
    end if;
  end loop;
  return v_count;
end $$;

revoke all on function public.loan_rate_on(public.loans, date), public._notify_loan_people(public.loans, text, jsonb),
  public.escalate_overdue_loans() from public, anon, authenticated;

-- Prets deja en retard : avertissement tout de suite, avec la date d'entree en vigueur
do $$
declare l public.loans; v_from date; v_rate numeric;
begin
  for l in select * from public.loans where status = 'validee' and due_date < current_date loop
    select g.loan_escalation_from into v_from from public.groups g where g.id = l.group_id;
    v_rate := public.loan_rate_on(l, v_from);
    if v_rate > coalesce(l.interest_rate, 0) then
      insert into public.loan_rate_warnings (loan_id, rate) values (l.id, v_rate) on conflict do nothing;
      perform public._notify_loan_people(l, 'pret_taux_avertissement', jsonb_build_object(
        'amount', l.amount, 'rate', v_rate, 'total', l.amount + round(l.amount * v_rate / 100),
        'date', v_from, 'name', public._loan_name(l)));
    end if;
  end loop;
end $$;

do $$
begin
  perform cron.unschedule('cercly-taux-retard') where exists (select 1 from cron.job where jobname = 'cercly-taux-retard');
  perform cron.schedule('cercly-taux-retard', '5 0 * * *', 'select public.escalate_overdue_loans()');
end $$;

commit;
