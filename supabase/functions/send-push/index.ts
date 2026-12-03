// Notifications sur le telephone (Web Push).
//   GET  : renvoie la cle publique d'envoi ; l'application en a besoin pour abonner un appareil.
//          Les cles sont creees au premier appel et gardees dans push_config (illisible depuis l'application).
//   POST : appele par la base (migration v0.19) avec le secret interne et la liste des notifications creees ;
//          chaque notification part vers les appareils de son destinataire. Un appareil disparu est retire.
// Deploiement : verify_jwt desactive (la fonction verifie elle-meme le secret de la base).
import webpush from 'npm:web-push@3.6.7'
import { createClient } from 'npm:@supabase/supabase-js@2.45.4'
import { notificationText } from './texts.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
})
// Contact obligatoire pour les services d'envoi (Google, Apple, Mozilla) : l'adresse du site
const contact = Deno.env.get('APP_URL') ?? 'https://cercly-app-pvqj.vercel.app'

async function config(key: string): Promise<string | null> {
  const { data } = await db.from('push_config').select('value').eq('key', key).maybeSingle()
  return (data?.value as string | undefined) ?? null
}

async function vapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  let publicKey = await config('vapid_public')
  let privateKey = await config('vapid_private')
  if (!publicKey || !privateKey) {
    const k = webpush.generateVAPIDKeys()
    // Deux premiers appels en meme temps : le premier enregistre gagne, l'autre relit ses cles
    await db.from('push_config').upsert(
      [
        { key: 'vapid_public', value: k.publicKey },
        { key: 'vapid_private', value: k.privateKey },
      ],
      { onConflict: 'key', ignoreDuplicates: true },
    )
    publicKey = await config('vapid_public')
    privateKey = await config('vapid_private')
  }
  if (!publicKey || !privateKey) throw new Error('Clés VAPID indisponibles')
  return { publicKey, privateKey }
}

interface Row {
  id: string
  user_id: string
  kind: string
  details: Record<string, unknown>
  groups: { name: string; currency: string } | null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    if (req.method === 'GET') return json({ publicKey: (await vapidKeys()).publicKey })
    if (req.method !== 'POST') return json({ error: 'Méthode non prise en charge' }, 405)

    const secret = await config('internal_secret')
    if (!secret || req.headers.get('x-cercly-secret') !== secret) return json({ error: 'Accès refusé' }, 401)

    const { ids } = (await req.json()) as { ids?: string[] }
    if (!Array.isArray(ids) || ids.length === 0) return json({ sent: 0 })

    const keys = await vapidKeys()
    webpush.setVapidDetails(contact, keys.publicKey, keys.privateKey)

    const { data: rows, error } = await db
      .from('notifications')
      .select('id, user_id, kind, details, groups(name, currency)')
      .in('id', ids.slice(0, 500))
    if (error) throw error
    const list = (rows ?? []) as unknown as Row[]
    const users = [...new Set(list.map((r) => r.user_id))]

    const [{ data: subs }, { data: profiles }] = await Promise.all([
      db.from('push_subscriptions').select('id, user_id, endpoint, p256dh, auth').in('user_id', users),
      db.from('profiles').select('id, locale').in('id', users),
    ])
    const locale = new Map((profiles ?? []).map((p) => [p.id as string, p.locale === 'en' ? 'en' : 'fr'] as const))

    let sent = 0
    const gone: string[] = []
    await Promise.all(
      list.flatMap((n) =>
        (subs ?? [])
          .filter((s) => s.user_id === n.user_id)
          .map(async (s) => {
            const payload = JSON.stringify({
              title: n.groups?.name ?? 'Cercly',
              body: notificationText(n.kind, n.details ?? {}, n.groups?.currency ?? '', locale.get(n.user_id) ?? 'fr'),
              tag: n.id,
              url: '/',
            })
            try {
              await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
                TTL: 60 * 60 * 24,
              })
              sent += 1
            } catch (e) {
              const code = (e as { statusCode?: number }).statusCode
              // 404 / 410 : l'appareil s'est desabonne ou l'application a ete desinstallee
              if (code === 404 || code === 410) gone.push(s.id as string)
              else console.error('Envoi impossible', code, (e as Error).message)
            }
          }),
      ),
    )
    if (gone.length > 0) await db.from('push_subscriptions').delete().in('id', gone)
    return json({ sent, removed: gone.length })
  } catch (e) {
    console.error(e)
    return json({ error: (e as Error).message }, 500)
  }
})
