import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../supabase'
import { useI18n } from '../i18n'
import type { AppNotification } from '../types'
import { day, money } from '../lib/format'

export function NotificationsPanel({ groupId, currency, onRead }: { groupId: string; currency: string; onRead: () => void }) {
  const { t, locale } = useI18n()
  const [items, setItems] = useState<AppNotification[] | null>(null)

  const load = useCallback(async () => {
    const { data } = await supabase
      .from('notifications')
      .select('id,group_id,kind,details,read_at,created_at')
      .eq('group_id', groupId)
      .order('created_at', { ascending: false })
      .limit(50)
    setItems((data ?? []) as AppNotification[])
  }, [groupId])

  useEffect(() => {
    void load()
  }, [load])

  const text = (n: AppNotification) => {
    const d = n.details
    const key = n.kind === 'cotisation_nouvelle' && d.name ? 'n_cotisation_nouvelle_named' : `n_${n.kind}`
    return t(key, {
      amount: d.amount !== undefined ? money(Number(d.amount), currency, locale) : '',
      title: String(d.title ?? ''),
      reason: String(d.reason ?? ''),
      name: String(d.name ?? ''),
      hours: String(d.hours ?? ''),
      left: d.left !== undefined ? money(Number(d.left), currency, locale) : '',
      total: d.total !== undefined ? money(Number(d.total), currency, locale) : '',
      rate: String(d.rate ?? ''),
      date: d.date ? day(String(d.date), locale) : '',
      month: d.month ? new Date(`${String(d.month).slice(0, 10)}T00:00:00`).toLocaleDateString(locale, { month: 'long', year: 'numeric' }) : '',
    })
  }

  async function markAll() {
    await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('group_id', groupId).is('read_at', null)
    await load()
    onRead()
  }

  return (
    <div className="panel" role="dialog" aria-label={t('notifTitle')}>
      <div className="row between">
        <strong>{t('notifTitle')}</strong>
        <button className="link" onClick={() => void markAll()}>
          {t('notifMarkRead')}
        </button>
      </div>
      {items === null && <p className="small">{t('loading')}</p>}
      {items?.length === 0 && <p className="small">{t('notifNone')}</p>}
      <ul className="notifs">
        {(items ?? []).map((n) => (
          <li key={n.id} className={n.read_at ? '' : 'unread'}>
            <div>{text(n)}</div>
            <small>{day(n.created_at, locale)}</small>
          </li>
        ))}
      </ul>
    </div>
  )
}
