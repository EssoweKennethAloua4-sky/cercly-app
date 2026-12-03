import { useState } from 'react'
import { useI18n } from '../i18n'
import { callFunction } from '../supabase'

const TXT = {
  fr: {
    title: 'Relevé du mois (PDF)',
    hint: 'Comme un relevé bancaire : solde au début et à la fin du mois, chaque opération, la situation des membres et les prêts. Il est aussi envoyé par e-mail au président et au secrétaire le 1er de chaque mois.',
    month: 'Mois',
    download: 'Télécharger le relevé',
    failed: 'Téléchargement impossible : {why}',
  },
  en: {
    title: 'Monthly statement (PDF)',
    hint: 'Like a bank statement: balance at the start and end of the month, every transaction, each member’s status and the loans. It is also e-mailed to the president and the secretary on the 1st of each month.',
    month: 'Month',
    download: 'Download the statement',
    failed: 'Download failed: {why}',
  },
}

// Les 12 derniers mois, le mois en cours en premier ; on propose le mois ecoule par defaut
function months(locale: string): Array<[string, string]> {
  const now = new Date()
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const v = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    return [v, new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(d)]
  })
}

export function StatementCard({ groupId }: { groupId: string }) {
  const { locale } = useI18n()
  const tx = TXT[locale]
  const list = months(locale === 'en' ? 'en' : 'fr')
  const [month, setMonth] = useState(list[1][0])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  async function download() {
    setBusy(true)
    setMsg('')
    try {
      const res = await callFunction('monthly-statement', {
        method: 'POST',
        body: JSON.stringify({ group_id: groupId, month, locale }),
      })
      if (!res.ok) {
        const e = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(e.error ?? String(res.status))
      }
      const href = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = href
      a.download = `releve-${month}.pdf`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(href), 10000)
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
        <span>{tx.month}</span>
        <select value={month} onChange={(e) => setMonth(e.target.value)}>
          {list.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {msg && <p className="msg">{msg}</p>}
      <button type="button" className="btn primary" disabled={busy} onClick={() => void download()}>
        {tx.download}
      </button>
    </section>
  )
}
