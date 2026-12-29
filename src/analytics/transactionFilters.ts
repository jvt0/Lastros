import { parseBrlAmount } from '../normalization/amount'
import { labelKey } from './classification'
import { isDateInPeriod, resolvePeriodRange, type PeriodSelection } from './period'

// Categoria vazia aceita todas. null seleciona apenas lançamentos sem categoria.
export type ClassificationFilter = { category: string | null; tag: string }

export type TransactionFilters = {
  bank: string
  type: string
  account: string
  classification: ClassificationFilter
  value: TransactionValueFilter | null
  search: string
  sort: TransactionSort
  period: PeriodSelection
}

const SORT_OPTIONS = {
  'date-desc': 'Mais recentes',
  'date-asc': 'Mais antigas',
  'val-desc': 'Maior valor',
  'val-asc': 'Menor valor',
} as const

export { SORT_OPTIONS }
export type TransactionSort = keyof typeof SORT_OPTIONS
export type TransactionOrder = Pick<TransactionFilters, 'sort' | 'period'>

export function defaultTransactionOrder(): TransactionOrder {
  return { sort: 'date-desc', period: { preset: 'all' } }
}

export function defaultTransactionFilters(): TransactionFilters {
  return {
    bank: '', type: '', account: '', value: null, search: '',
    classification: defaultClassificationFilter(), ...defaultTransactionOrder(),
  }
}

export function defaultClassificationFilter(): ClassificationFilter {
  return { category: '', tag: '' }
}

export function hasClassificationFilter(filter: ClassificationFilter): boolean {
  return filter.category !== '' || filter.tag !== ''
}

export function matchesClassification(
  row: { category?: string; tags?: string[] }, filter: ClassificationFilter,
): boolean {
  if (filter.category === null) {
    if (row.category) return false
  } else if (filter.category && labelKey(row.category ?? '') !== labelKey(filter.category)) {
    return false
  }
  if (!filter.tag) return true
  const key = labelKey(filter.tag)
  return row.tags?.some(tag => labelKey(tag) === key) ?? false
}

const brazilianAmount = /^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{0,2})?$/

export type TransactionValueMode = 'minimum' | 'maximum' | 'exact' | 'range'

export type TransactionValueFilter =
  | { mode: 'minimum' | 'maximum' | 'exact'; cents: number }
  | { mode: 'range'; cents: number; upperCents: number }

export function parseTransactionAmount(value: string): number | null {
  return brazilianAmount.test(value) ? parseAmount(value) : null
}

// null é ausência de restrição. undefined representa um rascunho inválido.
export function resolveTransactionValueFilter(
  mode: TransactionValueMode, value: string, upper: string,
): TransactionValueFilter | null | undefined {
  if (mode === 'minimum' && value === '') return null
  const cents = parseTransactionAmount(value)
  if (cents === null) return undefined
  if (mode === 'minimum' && cents === 0) return null
  if (mode !== 'range') return { mode, cents }

  const upperCents = parseTransactionAmount(upper)
  if (upperCents === null || upperCents < cents) return undefined
  return { mode, cents, upperCents }
}

export function matchesTransactionValue(signedCents: number, filter: TransactionValueFilter): boolean {
  const cents = Math.abs(signedCents)
  switch (filter.mode) {
    case 'minimum': return cents >= filter.cents
    case 'maximum': return cents <= filter.cents
    case 'exact': return cents === filter.cents
    case 'range': return cents >= filter.cents && cents <= filter.upperCents
  }
}

function parseAmount(value: string): number | null {
  try {
    return parseBrlAmount(value.replace(/,$/, ''), ',').signedUnits
  } catch {
    return null
  }
}

export function formatAmountEdit(raw: string, start: number, end: number = start) {
  const digits = raw.replace(/\./g, '')
  if (!/^\d*(?:,\d{0,2})?$/.test(digits)) return null
  if (digits === '') return { value: '', start: 0, end: 0 }

  const addZero = digits.startsWith(',')
  const amount = addZero ? '0' + digits : digits
  if (parseAmount(amount) === null) return null
  const [whole, fraction] = amount.split(',')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  const value = fraction === undefined ? grouped : grouped + ',' + fraction

  function caret(position: number) {
    const count = raw.slice(0, position).replace(/\./g, '').length + Number(addZero)
    let offset = 0
    let seen = 0
    while (offset < value.length && seen < count) {
      if (value[offset] !== '.') seen += 1
      offset += 1
    }
    // Conserva o lado do separador em que estava o cursor.
    if (raw[position - 1] === '.' && value[offset] === '.') offset += 1
    return offset
  }

  return { value, start: caret(start), end: caret(end) }
}

export function editTransactionAmount(
  raw: string, start: number, end: number, previous: string, inserted?: string,
) {
  const preserveSeparators = inserted?.includes('.') ||
    (previous.includes('.') && parseTransactionAmount(previous) === null)
  // Pontos digitados não podem ser removidos como se tivessem sido inseridos pelo formatador.
  if (preserveSeparators && raw !== '' && parseTransactionAmount(raw) === null) {
    return { value: raw, start, end }
  }
  return formatAmountEdit(raw, start, end) ?? { value: raw, start, end }
}

export function amountPasteText(text: string): string | null {
  const amount = text.trim().replace(/^R\$\s*/, '')
  return brazilianAmount.test(amount) && parseAmount(amount) !== null
    ? amount.replace(/\./g, '')
    : null
}

export function normalizeTransactionAmount(value: string): string {
  const cents = parseTransactionAmount(value)
  return cents === null || cents === 0 ? value : formatTransactionCents(cents)
}

export function formatTransactionCents(cents: number): string {
  const whole = String(Math.floor(cents / 100))
  const fraction = String(cents % 100).padStart(2, '0')
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + fraction
}

export function countActiveTransactionFilters(filters: TransactionFilters): number {
  const defaults = defaultTransactionFilters()
  return Number(filters.bank !== defaults.bank) +
    Number(filters.type !== defaults.type) +
    Number(filters.account !== defaults.account) +
    Number(hasClassificationFilter(filters.classification)) +
    Number(filters.value !== defaults.value) +
    Number(filters.search.trim() !== defaults.search) +
    Number(filters.sort !== defaults.sort) +
    Number(filters.period.preset !== defaults.period.preset)
}

type TransactionFilterRow = { data: string; valorEmCentavos: number }

export function filterAndSortTransactions<T extends TransactionFilterRow>(
  rows: readonly T[], filters: Pick<TransactionFilters, 'period' | 'sort' | 'value'>,
): T[] {
  const period = resolvePeriodRange(filters.period)
  const value = filters.value
  const matches = rows.filter(row =>
    isDateInPeriod(row.data, period) && (!value || matchesTransactionValue(row.valorEmCentavos, value)),
  )

  switch (filters.sort) {
    case 'date-desc': return matches.sort((a, b) => b.data.localeCompare(a.data))
    case 'date-asc': return matches.sort((a, b) => a.data.localeCompare(b.data))
    case 'val-desc': return matches.sort((a, b) => Math.abs(b.valorEmCentavos) - Math.abs(a.valorEmCentavos))
    case 'val-asc': return matches.sort((a, b) => Math.abs(a.valorEmCentavos) - Math.abs(b.valorEmCentavos))
  }
}
