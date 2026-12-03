import { useState } from 'react'
import { useI18n } from '../i18n'
import { callFunction, isDemo } from '../supabase'

const TXT = {
  fr: {
    title: 'Relevé et bilan (PDF)',
    hint: 'Comme un relevé bancaire : solde au début et à la fin, chaque opération, la situation des membres et les prêts. Le relevé du mois est aussi envoyé par e-mail au président et au secrétaire le 1er de chaque mois.',
    period: 'Période',
    all: 'Depuis le début (tout)',
    download: 'Télécharger',
    send: 'Envoyer par e-mail',
    sendHint: 'Le PDF part au président et au secrétaire.',
    sent: 'Envoyé par e-mail à {n} personne(s). Regardez aussi dans les courriers indésirables.',
    failed: 'Impossible : {why}',
  },
  en: {
    title: 'Statement (PDF)',
    hint: 'Like a bank statement: balance at the start and the end, every transaction, each member’s status and the loans. The monthly statement is also e-mailed to the president and the secretary on the 1st of each month.',
    period: 'Period',
    all: 'From the start (everything)',
    download: 'Download',
    send: 'Send by e-mail',
    sendHint: 'The PDF goes to the president and the secretary.',
    sent: 'E-mailed to {n} person(s). Check the spam folder too.',
    failed: 'Failed: {why}',
  },
}

const ALL = 'tout'

// « Depuis le debut », puis les 12 derniers mois (le mois en cours en premier)
function periods(locale: string, all: string): Array<[string, string]> {
  const now = new Date()
  return [
    [ALL, all],
    ...Array.from({ length: 12 }, (_, i): [string, string] => {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
      const v = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
      return [v, new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(d)]
    }),
  ]
}

export function StatementCard({ groupId }: { groupId: string }) {
  const { locale } = useI18n()
  const tx = TXT[locale]
  const list = periods(locale === 'en' ? 'en' : 'fr', tx.all)
  const [period, setPeriod] = useState(ALL)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [ok, setOk] = useState('')

  async function call(send: boolean): Promise<Response> {
    const res = await callFunction('monthly-statement', {
      method: 'POST',
      // « tout » : sans dates, la base part de la premiere operation et va jusqu'a aujourd'hui
      body: JSON.stringify({ group_id: groupId, locale, send, ...(period === ALL ? {} : { month: period }) }),
    })
    if (!res.ok) {
      const e = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(e.error ?? String(res.status))
    }
    return res
  }

  async function run(send: boolean) {
    setBusy(true)
    setMsg('')
    setOk('')
    try {
      const res = await call(send)
      if (send) {
        const { sent } = (await res.json()) as { sent: number }
        setOk(tx.sent.replace('{n}', String(sent)))
      } else {
        const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'releve.pdf'
        const href = URL.createObjectURL(await res.blob())
        const a = document.createElement('a')
        a.href = href
        a.download = name
        document.body.appendChild(a)
        a.click()
        a.remove()
        window.setTimeout(() => URL.revokeObjectURL(href), 10000)
      }
    } catch (e) {
      setMsg(tx.failed.replace('{why}', (e as Error).message))
    }
    setBusy(false)
  }

  return (
    <section className="card">
      <h3>{tx.title}</h3>
      <p className="small">{tx.hint}</p>
      <label className="field">
        <span>{tx.period}</span>
        <select value={period} onChange={(e) => setPeriod(e.target.value)}>
          {list.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {msg && <p className="msg">{msg}</p>}
      {ok && <p className="ok-text">{ok}</p>}
      <div className="row wrap">
        <button type="button" className="btn primary" disabled={busy} onClick={() => void run(false)}>
          {tx.download}
        </button>
        {/* Demo : pas d'e-mail (le groupe et ses responsables sont fictifs) */}
        {!isDemo() && (
          <button type="button" className="btn" disabled={busy} onClick={() => void run(true)}>
            {tx.send}
          </button>
        )}
      </div>
      {!isDemo() && <p className="small">{tx.sendHint}</p>}
    </section>
  )
}
