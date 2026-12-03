// Releve du mois en PDF, presente comme un releve bancaire.
// Entree : le JSON de public.monthly_statement (migration v0.20). Sortie : les octets du PDF.
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib'

export interface Move {
  date: string
  kind: 'cotisation' | 'pret' | 'remboursement' | 'solde'
  who: string
  delta: number
  penalty: number
  fee: number
  note: string | null
}
export interface MemberLine {
  name: string
  month_paid: number
  month_pending: number
  total_paid: number
  due: number | null
}
export interface LoanLine {
  name: string
  amount: number
  rate: number | null
  interest: number
  repaid: number
  due_date: string
}
export interface Statement {
  group: string
  currency: string
  start: string
  end: string
  opening: number
  moves: Move[]
  members: MemberLine[]
  loans: LoanLine[]
  generated_at: string
}

type Locale = 'fr' | 'en'

const TXT = {
  fr: {
    title: 'Relevé du mois',
    period: 'Du {start} au {end}',
    opening: 'Solde au {date}',
    in: 'Entrées',
    out: 'Sorties',
    closing: 'Solde au {date}',
    moves: 'Opérations du mois',
    cols: ['Date', 'Opération', 'Entrée', 'Sortie', 'Solde'],
    openingRow: 'Solde au début du mois',
    none: 'Aucune opération ce mois-ci.',
    kind: {
      cotisation: 'Cotisation de {who}',
      pret: 'Prêt accordé à {who}',
      remboursement: 'Remboursement de {who}',
      solde: 'Remboursement de {who} (solde)',
    },
    penalty: 'dont pénalité {amount}',
    members: 'Situation des membres à la fin du mois',
    memberCols: ['Membre', 'Payé ce mois', 'Total payé', 'Dû fin de mois', 'Situation'],
    upToDate: 'À jour',
    late: 'Retard {amount}',
    ahead: 'Avance {amount}',
    pending: '+ {amount} à valider',
    loans: 'Prêts en cours à la fin du mois',
    loanCols: ['Emprunteur', 'Prêté', 'Taux', 'Total dû', 'Remboursé', 'Reste', 'Échéance'],
    noLoan: 'Aucun prêt en cours.',
    footer: 'Cercly · relevé généré le {date} · page {page}/{pages}',
    note: "Montants en {cur}. Les frais d'envoi Mobile Money ne sont pas comptés : ils restent chez l'opérateur.",
  },
  en: {
    title: 'Monthly statement',
    period: 'From {start} to {end}',
    opening: 'Balance on {date}',
    in: 'Money in',
    out: 'Money out',
    closing: 'Balance on {date}',
    moves: 'Transactions this month',
    cols: ['Date', 'Transaction', 'In', 'Out', 'Balance'],
    openingRow: 'Opening balance',
    none: 'No transactions this month.',
    kind: {
      cotisation: 'Contribution from {who}',
      pret: 'Loan granted to {who}',
      remboursement: 'Repayment from {who}',
      solde: 'Repayment from {who} (balance)',
    },
    penalty: 'incl. {amount} late penalty',
    members: 'Members at the end of the month',
    memberCols: ['Member', 'Paid this month', 'Total paid', 'Due by month end', 'Status'],
    upToDate: 'Up to date',
    late: '{amount} overdue',
    ahead: '{amount} ahead',
    pending: '+ {amount} to review',
    loans: 'Open loans at the end of the month',
    loanCols: ['Borrower', 'Lent', 'Rate', 'Total due', 'Repaid', 'Left', 'Due date'],
    noLoan: 'No open loans.',
    footer: 'Cercly · statement generated on {date} · page {page}/{pages}',
    note: 'Amounts in {cur}. Mobile Money transfer fees are not counted: they stay with the operator.',
  },
}

// Periode qui n'est pas un mois entier (ex. « depuis le debut ») : intitules de bilan
const RANGE = {
  fr: {
    title: 'Bilan',
    openingRow: 'Solde au début de la période',
    moves: 'Opérations de la période',
    none: 'Aucune opération sur la période.',
    members: 'Situation des membres à la fin de la période',
    memberCols: ['Membre', 'Payé sur la période', 'Total payé', 'Dû à la fin', 'Situation'],
    loans: 'Prêts en cours à la fin de la période',
    footer: 'Cercly · bilan généré le {date} · page {page}/{pages}',
  },
  en: {
    title: 'Statement',
    openingRow: 'Opening balance',
    moves: 'Transactions in the period',
    none: 'No transactions in the period.',
    members: 'Members at the end of the period',
    memberCols: ['Member', 'Paid in the period', 'Total paid', 'Due at the end', 'Status'],
    loans: 'Open loans at the end of the period',
    footer: 'Cercly · statement generated on {date} · page {page}/{pages}',
  },
}

// Du 1er au dernier jour d'un meme mois ?
export function isWholeMonth(s: { start: string; end: string }): boolean {
  if (s.start.slice(0, 7) !== s.end.slice(0, 7) || !s.start.endsWith('-01')) return false
  const [y, m] = s.start.split('-').map(Number)
  return Number(s.end.slice(8, 10)) === new Date(Date.UTC(y, m, 0)).getUTCDate()
}

const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''))

// Les polices de base du PDF ne connaissent que l'alphabet latin (Windows-1252) : un nom ecrit avec des
// lettres decoratives ou des emojis est ramene aux lettres simples, le reste est retire.
const CP1252_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'
function clean(s: string): string {
  let out = ''
  for (const ch of String(s ?? '').normalize('NFKC')) {
    const c = ch.codePointAt(0) ?? 0
    if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || CP1252_EXTRA.includes(ch)) out += ch
    else if (c === 0x202f || c === 0x2009) out += ' '
    else if (c === 0x2212) out += '-'
    // lettres encadrees ou dans un carre (🅰 🄰 🅐) : rien a decomposer, on les ramene a A-Z
    else if (c >= 0x1f130 && c <= 0x1f189 && (c - 0x1f130) % 32 < 26) out += String.fromCharCode(65 + ((c - 0x1f130) % 32))
    else {
      const base = ch.normalize('NFKD')[0] ?? ''
      const b = base.codePointAt(0) ?? 0
      if (b >= 0x20 && b <= 0x7e) out += base
    }
  }
  return out.replace(/\s+/g, ' ').trim()
}

// 1234567.5 -> « 1 234 567,50 » (espaces ordinaires : la police n'a pas l'espace fine)
function amount(n: number, locale: Locale): string {
  const neg = n < 0
  const abs = Math.abs(Math.round(n * 100) / 100)
  const [i, d] = abs.toFixed(2).split('.')
  const sep = locale === 'en' ? ',' : ' '
  const int = i.replace(/\B(?=(\d{3})+(?!\d))/g, sep)
  const dec = d === '00' ? '' : (locale === 'en' ? '.' : ',') + d
  return (neg ? '-' : '') + int + dec
}

function date(d: string, locale: Locale): string {
  const [y, m, day] = d.slice(0, 10).split('-')
  return locale === 'en' ? `${m}/${day}/${y}` : `${day}/${m}/${y}`
}

function monthName(d: string, locale: Locale): string {
  const names =
    locale === 'en'
      ? ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
      : ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']
  return `${names[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`
}

const INK = rgb(0.06, 0.16, 0.28)
const MUTED = rgb(0.36, 0.45, 0.57)
const LINE = rgb(0.86, 0.9, 0.95)
const BRAND = rgb(0.12, 0.49, 0.95)
const SOFT = rgb(0.92, 0.95, 1)
const OK = rgb(0.1, 0.55, 0.33)
const BAD = rgb(0.78, 0.2, 0.22)

const W = 595.28
const H = 841.89
const M = 40

class Writer {
  pages: PDFPage[] = []
  page!: PDFPage
  y = 0
  doc: PDFDocument
  regular: PDFFont
  bold: PDFFont
  constructor(doc: PDFDocument, regular: PDFFont, bold: PDFFont) {
    this.doc = doc
    this.regular = regular
    this.bold = bold
    this.newPage()
  }
  newPage() {
    this.page = this.doc.addPage([W, H])
    this.pages.push(this.page)
    this.y = H - M
  }
  need(h: number) {
    if (this.y - h < M + 30) this.newPage()
  }
  text(s: string, x: number, y: number, size: number, opts: { bold?: boolean; color?: ReturnType<typeof rgb>; right?: boolean; max?: number } = {}) {
    const font = opts.bold ? this.bold : this.regular
    let t = clean(s)
    if (opts.max) while (t.length > 1 && font.widthOfTextAtSize(t, size) > opts.max) t = t.slice(0, -2) + '…'
    const w = font.widthOfTextAtSize(t, size)
    this.page.drawText(t, { x: opts.right ? x - w : x, y, size, font, color: opts.color ?? INK })
  }
  // Tableau : colonnes [largeur, aligne a droite ?]. Repete l'en-tete en haut de chaque nouvelle page.
  table(head: string[], cols: Array<[number, boolean]>, rows: Array<Array<{ t: string; color?: ReturnType<typeof rgb>; bold?: boolean }>>) {
    const rowH = 18
    const drawHead = () => {
      this.page.drawRectangle({ x: M, y: this.y - rowH + 4, width: W - 2 * M, height: rowH, color: SOFT })
      let x = M + 6
      head.forEach((h, i) => {
        const [w, right] = cols[i]
        this.text(h, right ? x + w - 12 : x, this.y - 9, 8.5, { bold: true, color: MUTED, right })
        x += w
      })
      this.y -= rowH
    }
    this.need(rowH * 2)
    drawHead()
    for (const r of rows) {
      if (this.y - rowH < M + 30) {
        this.newPage()
        drawHead()
      }
      let x = M + 6
      r.forEach((c, i) => {
        const [w, right] = cols[i]
        this.text(c.t, right ? x + w - 12 : x, this.y - 9, 9, { right, color: c.color, bold: c.bold, max: w - 14 })
        x += w
      })
      this.page.drawLine({ start: { x: M, y: this.y - rowH + 4 }, end: { x: W - M, y: this.y - rowH + 4 }, thickness: 0.5, color: LINE })
      this.y -= rowH
    }
  }
  heading(s: string) {
    this.need(50)
    this.y -= 14
    this.text(s, M, this.y, 12, { bold: true })
    this.y -= 12
  }
}

export async function statementPdf(s: Statement, locale: Locale = 'fr'): Promise<Uint8Array> {
  const month = isWholeMonth(s)
  const tx = month ? TXT[locale] : { ...TXT[locale], ...RANGE[locale] }
  const doc = await PDFDocument.create()
  doc.setTitle(clean(statementTitle(s, locale) + ` - ${s.group}`))
  doc.setProducer('Cercly')
  const w = new Writer(doc, await doc.embedFont(StandardFonts.Helvetica), await doc.embedFont(StandardFonts.HelveticaBold))
  const cur = s.currency
  const f = (n: number) => amount(n, locale)

  const moves = [...s.moves].sort((a, b) => a.date.localeCompare(b.date) || b.delta - a.delta)
  const inSum = moves.reduce((t, m) => t + (m.delta > 0 ? m.delta : 0), 0)
  const outSum = moves.reduce((t, m) => t + (m.delta < 0 ? -m.delta : 0), 0)
  const closing = s.opening + inSum - outSum

  // En-tete : marque, groupe, mois
  w.page.drawRectangle({ x: 0, y: H - 92, width: W, height: 92, color: BRAND })
  w.text('Cercly', M, H - 42, 20, { bold: true, color: rgb(1, 1, 1) })
  w.text(tx.title, M, H - 64, 11, { color: rgb(0.88, 0.94, 1) })
  w.text(s.group, W - M, H - 42, 14, { bold: true, color: rgb(1, 1, 1), right: true, max: 300 })
  w.text(fill(tx.period, { start: date(s.start, locale), end: date(s.end, locale) }), W - M, H - 64, 11, {
    color: rgb(0.88, 0.94, 1),
    right: true,
  })
  w.y = H - 122

  // Resume : 4 cases
  const boxW = (W - 2 * M - 3 * 10) / 4
  const boxes: Array<[string, number, ReturnType<typeof rgb>]> = [
    [fill(tx.opening, { date: date(s.start, locale) }), s.opening, INK],
    [tx.in, inSum, OK],
    [tx.out, outSum, BAD],
    [fill(tx.closing, { date: date(s.end, locale) }), closing, BRAND],
  ]
  boxes.forEach(([label, value, color], i) => {
    const x = M + i * (boxW + 10)
    w.page.drawRectangle({ x, y: w.y - 52, width: boxW, height: 56, color: SOFT, borderColor: LINE, borderWidth: 0.5 })
    w.text(label, x + 10, w.y - 14, 8.5, { color: MUTED, max: boxW - 16 })
    w.text(`${f(value)} ${cur}`, x + 10, w.y - 36, 13, { bold: true, color, max: boxW - 16 })
  })
  w.y -= 70

  // Operations, avec le solde apres chaque ligne
  w.heading(tx.moves)
  let bal = s.opening
  const moveRows = [
    [{ t: date(s.start, locale) }, { t: tx.openingRow, color: MUTED }, { t: '' }, { t: '' }, { t: f(bal), bold: true }],
    ...moves.map((m) => {
      bal += m.delta
      const label =
        fill(tx.kind[m.kind], { who: m.who }) + (m.penalty > 0 ? ` (${fill(tx.penalty, { amount: f(m.penalty) })})` : '')
      return [
        { t: date(m.date, locale) },
        { t: label },
        { t: m.delta > 0 ? f(m.delta) : '', color: OK },
        { t: m.delta < 0 ? f(-m.delta) : '', color: BAD },
        { t: f(bal) },
      ]
    }),
  ]
  w.table(tx.cols, [[62, false], [233, false], [70, true], [70, true], [80, true]], moveRows)
  if (moves.length === 0) {
    w.y -= 6
    w.text(tx.none, M + 6, w.y, 9, { color: MUTED })
    w.y -= 8
  }

  // Situation de chaque membre
  w.heading(tx.members)
  w.table(
    tx.memberCols,
    [[150, false], [80, true], [80, true], [80, true], [125, false]],
    s.members.map((m) => {
      const diff = m.due === null ? null : m.total_paid - m.due
      const status =
        diff === null
          ? { t: m.month_pending > 0 ? fill(tx.pending, { amount: f(m.month_pending) }) : '' }
          : diff < 0
            ? { t: fill(tx.late, { amount: f(-diff) }), color: BAD, bold: true }
            : diff > 0
              ? { t: fill(tx.ahead, { amount: f(diff) }), color: OK }
              : { t: tx.upToDate, color: OK }
      return [{ t: m.name }, { t: f(m.month_paid) }, { t: f(m.total_paid) }, { t: m.due === null ? '-' : f(m.due) }, status]
    }),
  )

  // Prets non soldes
  w.heading(tx.loans)
  if (s.loans.length === 0) {
    w.text(tx.noLoan, M + 6, w.y - 6, 9, { color: MUTED })
    w.y -= 20
  } else {
    w.table(
      tx.loanCols,
      [[120, false], [62, true], [42, true], [70, true], [70, true], [70, true], [81, true]],
      s.loans.map((l) => {
        const due = Number(l.amount) + Number(l.interest)
        // en retard a la fin du mois, ou aujourd'hui si le mois n'est pas fini
        const late = l.due_date < [s.end, s.generated_at.slice(0, 10)].sort()[0]
        return [
          { t: l.name },
          { t: f(l.amount) },
          { t: l.rate === null ? '-' : `${l.rate} %` },
          { t: f(due) },
          { t: f(l.repaid) },
          { t: f(Math.max(0, due - l.repaid)), bold: true },
          { t: date(l.due_date, locale), color: late ? BAD : INK },
        ]
      }),
    )
  }

  w.y -= 10
  w.need(20)
  w.text(fill(tx.note, { cur }), M, w.y, 8, { color: MUTED })

  // Pied de page sur chaque page
  const gen = date(s.generated_at, locale)
  w.pages.forEach((p, i) => {
    const t = clean(fill(tx.footer, { date: gen, page: i + 1, pages: w.pages.length }))
    p.drawText(t, { x: M, y: 22, size: 7.5, font: w.regular, color: MUTED })
  })

  return await doc.save()
}

export const statementFileName = (s: Statement) =>
  isWholeMonth(s) ? `releve-${s.start.slice(0, 7)}.pdf` : `bilan-${s.start}-au-${s.end}.pdf`

// « Relevé de novembre 2026 » ou « Bilan du 01/03/2026 au 03/12/2026 » (objet de l'e-mail, titre du PDF)
export function statementTitle(s: Statement, locale: Locale = 'fr'): string {
  if (isWholeMonth(s)) return locale === 'en' ? `${monthName(s.start, locale)} statement` : `Relevé de ${monthName(s.start, locale)}`
  return locale === 'en'
    ? `Statement from ${date(s.start, locale)} to ${date(s.end, locale)}`
    : `Bilan du ${date(s.start, locale)} au ${date(s.end, locale)}`
}
