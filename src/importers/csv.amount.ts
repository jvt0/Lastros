import { normalizeFingerprintText } from '../domain/fingerprint'
import type { DecimalSeparator, Direction, ImportTemplate } from '../domain/types'
import { parseBrlAmount } from '../normalization/amount'
import { isBalanceLabel, columnRole, isBalanceColumn, unitIssue } from './csv.columns'
import type { CsvInspection, CsvIssue } from './csv.inspection'

export function parseMappedAmount(value: string, decimal: DecimalSeparator, thousands: DecimalSeparator | null) {
  // Permite o prefixo BRL sem retirar sinais, dígitos ou pontuação desconhecida.
  const numeric = value.replace(/^([+-]?)R\$[ \u00a0]*(?=\d)/, '$1').replace(/^R\$[ \u00a0]*(?=[+-]\d)/, '')
  return parseBrlAmount(numeric, decimal, thousands)
}

export type Report = (code: CsvIssue['code'], message: string, column?: string) => void

type AmountMapping = Pick<ImportTemplate, 'amountColumn' | 'creditColumn' | 'debitColumn' |
  'decimalSeparator' | 'negativeMeansOutflow'> & { thousandsSeparator: DecimalSeparator | null }

function readAmount(t: AmountMapping, cell: (column: string) => string, report: Report) {
  function units(column: string) {
    try {
      return parseMappedAmount(cell(column), t.decimalSeparator, t.thousandsSeparator).signedUnits
    } catch (error) {
      report('amount', (error as Error).message, column)
      return undefined
    }
  }

  let direction: Direction
  let amountInUnits: number
  if (t.amountColumn) {
    const signed = units(t.amountColumn)
    if (signed === undefined) return
    direction = (signed < 0) === t.negativeMeansOutflow ? 'out' : 'in'
    amountInUnits = Math.abs(signed)
  } else {
    // Em colunas separadas a direção vem da coluna. Zero só é permitido no lado inativo.
    const credit = cell(t.creditColumn!) ? units(t.creditColumn!) : 0
    const debit = cell(t.debitColumn!) ? units(t.debitColumn!) : 0
    if (credit === undefined || debit === undefined) return
    if (credit < 0 || debit < 0 || (credit > 0 && debit > 0)) {
      report('direction', 'Use apenas uma coluna com valor positivo, crédito ou débito.')
      return
    }
    direction = credit ? 'in' : 'out'
    amountInUnits = credit || debit
  }
  if (!amountInUnits) {
    report('amount', 'O valor da transação deve ser diferente de zero.', t.amountColumn)
    return
  }
  return { amountInUnits, direction }
}

// Um indicador dedicado deve ser inequívoco. "Tipo" também pode indicar o meio de pagamento.
function directionHint(value: string) {
  const label = normalizeFingerprintText(value).replace(/[^a-z]+/g, ' ')
  const credit = /\b(?:c|cr|cred|credito|entrada|credit|in)\b/.test(label)
  const debit = /\b(?:d|dr|deb|debito|saida|debit|out)\b/.test(label)
  if (credit && debit) return 'ambiguous'
  return credit ? 'in' : debit ? 'out' : undefined
}

export function auxiliaryChecks(headers: readonly string[], mapping: AmountMapping) {
  const selected = [mapping.amountColumn, mapping.creditColumn, mapping.debitColumn]
  const checks = headers.filter(h => !selected.includes(h) && !isBalanceColumn(h))
    .map(column => ({ column, role: columnRole(column) }))
    .filter(({ role }) => role === 'currencyColumn' || role === 'directionColumn' || role === 'typeColumn' ||
      role === 'creditColumn' || role === 'debitColumn' || role === 'amountColumn')
    .map(check => ({ ...check, issue: unitIssue(check.column) }))

  return (amount: ReturnType<typeof readAmount>, cell: (column: string) => string, report: Report) => {
    for (const { column, role, issue } of checks) {
      const value = cell(column)
      if (role === 'currencyColumn') {
        if (issue) report('currency', issue, column)
        else if (!/^(?:BRL|R\$|real|reais)$/i.test(value)) report('currency', 'A moeda deve ser BRL.', column)
      } else if (role === 'directionColumn' || role === 'typeColumn') {
        const hint = directionHint(value)
        if (hint === 'ambiguous' || (!hint && role === 'directionColumn')) {
          report('direction', 'Indicador de crédito ou débito ausente ou ambíguo.', column)
        } else if (hint && amount && hint !== amount.direction) {
          report('direction', 'Indicador de direção incompatível com o lançamento.', column)
        }
      } else if (amount && value) {
        // Mesmo sem mapeamento explícito, um segundo valor não pode contradizer o primeiro.
        if (issue) {
          report('amount', issue, column)
          continue
        }
        const { amountInUnits, direction } = amount
        const negative = (direction === 'out') === mapping.negativeMeansOutflow
        const activeSide = (role === 'creditColumn') === (direction === 'in')
        const expected = role === 'amountColumn'
          ? (negative ? -amountInUnits : amountInUnits)
          : (activeSide ? amountInUnits : 0)
        try {
          const { signedUnits } = parseMappedAmount(value, mapping.decimalSeparator, mapping.thousandsSeparator)
          if (expected !== signedUnits) report('direction', 'Valor ou direção divergente entre colunas monetárias.', column)
        } catch (error) {
          report('amount', (error as Error).message, column)
        }
      }
    }
  }
}

export function amountReader(headers: readonly string[], mapping: AmountMapping) {
  const check = auxiliaryChecks(headers, mapping)
  return (cell: (column: string) => string, report: Report) => {
    const amount = readAmount(mapping, cell, report)
    check(amount, cell, report)
    return amount
  }
}

export function statementSign(csv: CsvInspection, amount: string, description: string) {
  const types = csv.headers.flatMap((h, i) =>
    ['typeColumn', 'directionColumn'].includes(columnRole(h) ?? '') ? [i] : [],
  )
  if (!types.length) return ''
  const value = csv.headers.indexOf(amount)
  const desc = csv.headers.indexOf(description)
  let sign: 'expense' | 'income' | '' = ''
  for (const { cells } of csv.rows) {
    if (isBalanceLabel(cells[desc] ?? '')) continue
    const raw = cells[value]?.trim()
    if (!raw || !/[1-9]/.test(raw)) return ''
    for (const i of types) {
      const label = normalizeFingerprintText(cells[i] ?? '')
      if (!/^(entrada|saida|credito|debito|c|d)$/.test(label)) return ''
      const out = /^(saida|debito|d)$/.test(label)
      const next = raw.includes('-') === out ? 'expense' : 'income'
      if (sign && sign !== next) return ''
      sign = next
    }
  }
  return sign
}
