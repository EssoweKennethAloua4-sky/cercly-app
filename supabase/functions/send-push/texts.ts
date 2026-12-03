// Textes des notifications sur le telephone : les memes que dans l'application (src/i18n.tsx, cles n_*).

type Locale = 'fr' | 'en'

const fr: Record<string, string> = {
  annonce: 'Nouvelle annonce : {title}',
  rappel_nouveau: 'Nouveau rappel : {title}',
  cotisation_nouvelle: 'Nouvelle cotisation de {amount} à traiter',
  cotisation_nouvelle_named: 'Nouvelle cotisation de {amount} pour {name}',
  cotisation_validee_groupe: 'Cotisation de {amount} de {name} validée',
  cotisation_pour_vous: 'Une cotisation de {amount} a été faite pour vous',
  cotisation_validee: 'Votre cotisation de {amount} a été validée',
  cotisation_rejetee: 'Votre cotisation de {amount} a été rejetée. Motif : {reason}',
  pret_demande: 'Nouvelle demande de prêt de {amount}',
  pret_validee: 'Prêt de {amount} validé',
  pret_refusee: 'Prêt de {amount} refusé',
  pret_remboursee: 'Prêt de {amount} remboursé',
  membre_rejoint: '{name} a rejoint le groupe',
  membre_en_attente: '{name} demande à rejoindre le groupe (onglet Membres)',
  pret_a_votre_nom: 'Une demande de prêt de {amount} a été faite à votre nom. Si ce n’est pas vous, prévenez le président.',
  pret_remboursement_annule: 'Un remboursement de {amount} de {name} a été annulé. Motif : {reason}',
  presidence_transmise: '{name} est le nouveau président',
  secretaire_nomme: '{name} est le nouveau secrétaire du groupe',
  secretaire_retire: '{name} n’est plus secrétaire du groupe',
  pret_garant_demande: 'Une demande de prêt de {amount} vous cite comme garant',
  pret_garant_confirme: 'Le garant a confirmé la demande de prêt de {amount}',
  pret_garant_refuse: 'Le garant a refusé la demande de prêt de {amount}',
  pret_ouvert_au_vote: 'Vote ouvert : demande de prêt de {amount}',
  pret_annulee: 'Demande de prêt de {amount} écartée',
  pret_echeance: 'Rappel : le prêt de {amount} ({name}) arrive à échéance dans {hours} h',
  pret_remboursement: '{name} a remboursé {amount} sur son prêt (reste {left})',
  pret_taux_avertissement: 'Prêt de {amount} ({name}) en retard : le {date}, le taux passe à {rate} % (total dû {total})',
  pret_taux_augmente: 'Prêt de {amount} ({name}) toujours en retard : le taux passe à {rate} %, total dû {total}',
  releve_mensuel: 'Le relevé de {month} est prêt. Il est aussi dans Réglages.',
}

const en: Record<string, string> = {
  annonce: 'New announcement: {title}',
  rappel_nouveau: 'New reminder: {title}',
  cotisation_nouvelle: 'New contribution of {amount} to review',
  cotisation_nouvelle_named: 'New contribution of {amount} for {name}',
  cotisation_validee_groupe: 'Contribution of {amount} from {name} approved',
  cotisation_pour_vous: 'A contribution of {amount} was made for you',
  cotisation_validee: 'Your contribution of {amount} was approved',
  cotisation_rejetee: 'Your contribution of {amount} was rejected. Reason: {reason}',
  pret_demande: 'New loan request of {amount}',
  pret_validee: 'Loan of {amount} approved',
  pret_refusee: 'Loan of {amount} declined',
  pret_remboursee: 'Loan of {amount} repaid',
  membre_rejoint: '{name} joined the group',
  membre_en_attente: '{name} is asking to join the group (Members tab)',
  pret_a_votre_nom: 'A loan request of {amount} was made in your name. If it was not you, tell the president.',
  pret_remboursement_annule: 'A repayment of {amount} from {name} was cancelled. Reason: {reason}',
  presidence_transmise: '{name} is the new president',
  secretaire_nomme: '{name} is the new group secretary',
  secretaire_retire: '{name} is no longer the group secretary',
  pret_garant_demande: 'A loan request of {amount} names you as guarantor',
  pret_garant_confirme: 'The guarantor confirmed the loan request of {amount}',
  pret_garant_refuse: 'The guarantor declined the loan request of {amount}',
  pret_ouvert_au_vote: 'Voting is open: loan request of {amount}',
  pret_annulee: 'Loan request of {amount} dismissed',
  pret_echeance: 'Reminder: the loan of {amount} ({name}) is due in {hours} h',
  pret_remboursement: '{name} repaid {amount} on their loan ({left} left)',
  pret_taux_avertissement: 'Loan of {amount} ({name}) overdue: on {date}, the rate goes up to {rate}% ({total} due)',
  pret_taux_augmente: 'Loan of {amount} ({name}) still overdue: the rate is now {rate}%, {total} due',
  releve_mensuel: 'The {month} statement is ready. It is also in Settings.',
}

const money = (n: unknown, currency: string, locale: Locale) =>
  `${Number(n).toLocaleString(locale === 'en' ? 'en' : 'fr')} ${currency}`

const day = (d: unknown, locale: Locale) =>
  new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString(locale === 'en' ? 'en' : 'fr')

const month = (d: unknown, locale: Locale) =>
  new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString(locale === 'en' ? 'en' : 'fr', { month: 'long', year: 'numeric' })

export function notificationText(kind: string, details: Record<string, unknown>, currency: string, locale: Locale): string {
  const dict = locale === 'en' ? en : fr
  const key = kind === 'cotisation_nouvelle' && details.name ? 'cotisation_nouvelle_named' : kind
  const values: Record<string, string> = {
    amount: details.amount !== undefined ? money(details.amount, currency, locale) : '',
    left: details.left !== undefined ? money(details.left, currency, locale) : '',
    total: details.total !== undefined ? money(details.total, currency, locale) : '',
    title: String(details.title ?? ''),
    reason: String(details.reason ?? ''),
    name: String(details.name ?? ''),
    hours: String(details.hours ?? ''),
    rate: String(details.rate ?? ''),
    date: details.date ? day(details.date, locale) : '',
    month: details.month ? month(details.month, locale) : '',
  }
  return (dict[key] ?? (locale === 'en' ? 'New notification' : 'Nouvelle notification')).replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? '')
}
