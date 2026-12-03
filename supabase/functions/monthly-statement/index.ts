// Releve du mois et bilan sur une periode en PDF (migrations v0.20 et v0.21).
//   POST avec le secret interne (tache du 1er du mois) : { month } -> pour chaque groupe, le PDF part par e-mail
//     (Brevo) au president et au secretaire, et une notification les previent.
//   POST avec la session d'un president ou d'un secretaire :
//     { group_id, month } ou { group_id, from, to } (from vide = depuis le debut, to vide = aujourd'hui), et locale
//     -> le PDF, a telecharger ; avec send: true, il part par e-mail au president et au secretaire.
// Reglages (Edge Functions > Secrets) : BREVO_API_KEY, BREVO_SENDER_EMAIL (adresse verifiee dans Brevo),
//   BREVO_SENDER_NAME (facultatif). Sans BREVO_API_KEY, seule la notification part.
// Deploiement : verify_jwt desactive (la fonction verifie elle-meme le secret ou la session).
import { createClient } from 'npm:@supabase/supabase-js@2.45.4'
import { statementFileName, statementPdf, statementTitle, type Statement } from './statement-pdf.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Expose-Headers': 'Content-Disposition',   // nom du fichier, lu par l'application
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const url = Deno.env.get('SUPABASE_URL')!
const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

function base64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

const firstOfMonth = (m: unknown) => {
  const s = String(m ?? '')
  if (!/^\d{4}-\d{2}(-\d{2})?$/.test(s)) throw new Error('Mois invalide')
  return `${s.slice(0, 7)}-01`
}

async function sendMail(to: Array<{ email: string; name: string }>, s: Statement, pdf: Uint8Array): Promise<boolean> {
  const key = Deno.env.get('BREVO_API_KEY')
  const from = Deno.env.get('BREVO_SENDER_EMAIL')
  if (!key || !from || to.length === 0) return false
  const title = statementTitle(s, 'fr')
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      sender: { email: from, name: Deno.env.get('BREVO_SENDER_NAME') ?? 'Cercly' },
      to,
      subject: `${title} - ${s.group}`,
      htmlContent:
        `<p>Bonjour,</p><p>Voici le document « <strong>${title}</strong> » du groupe <strong>${s.group}</strong> : ` +
        `le solde au début et à la fin, chaque opération, la situation des membres et les prêts en cours.</p>` +
        `<p>Vous pouvez aussi le télécharger à tout moment dans Cercly, onglet Réglages.</p><p>Cercly</p>`,
      attachment: [{ name: statementFileName(s), content: base64(pdf) }],
    }),
  })
  if (!res.ok) console.error('Brevo', res.status, await res.text())
  return res.ok
}

async function leadsOf(groupId: string) {
  const { data: leads } = await db
    .from('memberships')
    .select('user_id, display_name')
    .eq('group_id', groupId)
    .eq('status', 'active')
    .or('is_president.eq.true,is_secretary.eq.true')
  const to: Array<{ email: string; name: string }> = []
  for (const l of leads ?? []) {
    const { data } = await db.auth.admin.getUserById(l.user_id)
    if (data.user?.email) to.push({ email: data.user.email, name: l.display_name })
  }
  return { leads: leads ?? [], to }
}

const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

// Tache du 1er du mois : tous les groupes, sauf le groupe de demonstration
async function sendAll(month: string) {
  const { data: demo } = await db.from('demo_settings').select('group_id').maybeSingle()
  const { data: groups, error } = await db.from('groups').select('id, name')
  if (error) throw error
  const report: Array<{ group: string; mailed: number; notified: number }> = []
  for (const g of groups ?? []) {
    if (g.id === demo?.group_id) continue
    const { leads, to } = await leadsOf(g.id)
    if (leads.length === 0) continue

    const { data: st, error: e } = await db.rpc('monthly_statement', { p_group: g.id, p_month: month })
    if (e) {
      console.error(g.id, e.message)
      continue
    }
    const s = st as Statement
    if (s.moves.length === 0 && s.opening === 0) continue   // groupe sans aucun argent : pas de releve

    const pdf = await statementPdf(s, 'fr')
    const mailed = (await sendMail(to, s, pdf)) ? to.length : 0
    await db.from('notifications').insert(
      leads.map((l) => ({ user_id: l.user_id, group_id: g.id, kind: 'releve_mensuel', details: { month } })),
    )
    report.push({ group: g.name, mailed, notified: leads.length })
  }
  return report
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Méthode non prise en charge' }, 405)
  try {
    const body = (await req.json().catch(() => ({}))) as {
      month?: string
      from?: string
      to?: string
      group_id?: string
      locale?: string
      send?: boolean
    }

    // 1. Appel de la base (secret interne)
    const secret = req.headers.get('x-cercly-secret')
    if (secret) {
      const { data } = await db.from('push_config').select('value').eq('key', 'internal_secret').maybeSingle()
      if (!data || secret !== data.value) return json({ error: 'Accès refusé' }, 401)
      return json({ sent: await sendAll(firstOfMonth(body.month)) })
    }

    // 2. Telechargement par un president ou un secretaire : la base verifie le role (monthly_statement)
    const auth = req.headers.get('Authorization') ?? ''
    const token = auth.replace(/^Bearer\s+/i, '')
    const { data: who } = await db.auth.getUser(token)
    if (!who.user) return json({ error: 'Connexion requise' }, 401)
    if (!body.group_id) return json({ error: 'Groupe manquant' }, 400)
    const asUser = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      auth: { persistSession: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    })
    // Un mois ({ month }) ou une periode ({ from, to } ; from vide = depuis le debut, to vide = aujourd'hui)
    const { data: st, error } = body.month
      ? await asUser.rpc('monthly_statement', { p_group: body.group_id, p_month: firstOfMonth(body.month) })
      : await asUser.rpc('group_statement', {
          p_group: body.group_id,
          p_from: isDate(body.from) ? body.from : null,
          p_to: isDate(body.to) ? body.to : null,
        })
    if (error) return json({ error: error.message }, 403)
    const s = st as Statement

    // Envoi par e-mail au president et au secretaire (la base a deja verifie que la personne est l'un des deux)
    if (body.send) {
      const { data: demo } = await db.from('demo_settings').select('group_id').maybeSingle()
      if (demo?.group_id === body.group_id) return json({ error: 'Envoi désactivé dans la démo' }, 403)
      const { to } = await leadsOf(body.group_id)
      const ok = await sendMail(to, s, await statementPdf(s, 'fr'))
      if (!ok) return json({ error: "L'e-mail n'a pas pu partir (réglages Brevo)" }, 502)
      return json({ sent: to.length })
    }

    const pdf = await statementPdf(s, body.locale === 'en' ? 'en' : 'fr')
    return new Response(pdf, {
      headers: {
        ...cors,
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${statementFileName(s)}"`,
      },
    })
  } catch (e) {
    console.error(e)
    return json({ error: (e as Error).message }, 500)
  }
})
