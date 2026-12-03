import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '../i18n'
import { disablePush, enablePush, pushState, type PushState } from '../lib/push'

const TXT = {
  fr: {
    title: 'Notifications sur ce téléphone',
    on: 'Activées : les nouvelles du groupe arrivent sur cet appareil, même quand Cercly est fermé.',
    off: 'Recevez les cotisations, les prêts et les annonces directement sur cet appareil, comme un message.',
    enable: 'Activer les notifications',
    disable: 'Désactiver sur cet appareil',
    denied: 'Les notifications sont bloquées pour Cercly. Autorisez-les dans les réglages du navigateur (icône à gauche de l’adresse), puis revenez ici.',
    ios: 'Sur iPhone : ajoutez d’abord Cercly à l’écran d’accueil (Safari > Partager > « Sur l’écran d’accueil »), ouvrez-le depuis l’icône, puis revenez ici.',
    unsupported: 'Ce navigateur ne permet pas les notifications. Essayez avec Chrome, ou ajoutez Cercly à l’écran d’accueil.',
    failed: 'Activation impossible pour le moment. Réessayez dans un instant.',
  },
  en: {
    title: 'Notifications on this phone',
    on: 'On: group news arrives on this device, even when Cercly is closed.',
    off: 'Get contributions, loans and announcements directly on this device, like a message.',
    enable: 'Turn on notifications',
    disable: 'Turn off on this device',
    denied: 'Notifications are blocked for Cercly. Allow them in the browser settings (icon left of the address), then come back here.',
    ios: 'On iPhone: first add Cercly to the home screen (Safari > Share > "Add to Home Screen"), open it from the icon, then come back here.',
    unsupported: 'This browser does not support notifications. Try Chrome, or add Cercly to the home screen.',
    failed: 'Could not turn them on right now. Try again in a moment.',
  },
}

export function PushCard() {
  const { locale } = useI18n()
  const tx = TXT[locale]
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const refresh = useCallback(async () => setState(await pushState()), [])
  useEffect(() => {
    void refresh()
  }, [refresh])

  async function toggle(on: boolean) {
    setBusy(true)
    setMsg('')
    try {
      if (on) await enablePush()
      else await disablePush()
    } catch {
      setMsg(tx.failed)
    }
    setBusy(false)
    await refresh()
  }

  if (!state) return null
  return (
    <section className="card">
      <h3>{tx.title}</h3>
      {state === 'on' && <p className="small">{tx.on}</p>}
      {state === 'off' && <p className="small">{tx.off}</p>}
      {state === 'denied' && <p className="hint-warn">{tx.denied}</p>}
      {state === 'ios-install' && <p className="small">{tx.ios}</p>}
      {state === 'unsupported' && <p className="small">{tx.unsupported}</p>}
      {msg && <p className="msg">{msg}</p>}
      {state === 'off' && (
        <button type="button" className="btn primary" disabled={busy} onClick={() => void toggle(true)}>
          {tx.enable}
        </button>
      )}
      {state === 'on' && (
        <button type="button" className="btn" disabled={busy} onClick={() => void toggle(false)}>
          {tx.disable}
        </button>
      )}
    </section>
  )
}
