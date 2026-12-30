import { normalizeFingerprintText as norm } from '../domain/fingerprint'
import { normalizeTransactionDate } from '../normalization/date'
import { parseMappedAmount } from './csv.amount'
import { isBalanceLabel } from './csv.columns'
import type { CsvInspection, CsvIssue } from './csv.inspection'
import type { GenericImportTemplate } from './generic.mapping'
import type { GenericPreviewRow } from './generic.parser'

type Balance = { line: number; units: number; date: string; label: string }

export function separateBalances(csv: CsvInspection, t: GenericImportTemplate) {
  const { headers } = csv
  const errors = [...csv.errors]
  const rows: CsvInspection['rows'] = []
  const balances: Balance[] = []
  const date = headers.indexOf(t.dateColumn)
  const desc = headers.indexOf(t.descriptionColumn)
  const amount = headers.indexOf(t.amountColumn ?? '')
  const report = (line: number, message: string, i = amount) =>
    errors.push({ line, message, column: headers[i], code: 'balance' as const })
  for (const r of csv.rows) {
    const { line, cells } = r
    if (csv.sheetName && /^limite\b/.test(norm(cells[desc] ?? '')))
      report(line, 'Possível limite, saldo ou agregado. Confira a linha.', desc)
    const misplaced = cells.findIndex((v, i) => i !== desc && headers[i] !== t.trustedBankId?.column && isBalanceLabel(v))
    if (misplaced >= 0) report(line, 'Rótulo de saldo fora da descrição. Confira as colunas.', misplaced)
    if (isBalanceLabel(cells[desc] ?? '')) {
      const extra = cells.findIndex((v, i) => !!v && ![amount, date, desc].includes(i))
      if (extra >= 0 || amount < 0 || !t.negativeMeansOutflow) {
        report(
          line,
          'Possível saldo com sinais de movimentação ou mapeamento incompatível.',
          extra >= 0 ? extra : desc,
        )
        continue
      }
      let day
      try {
        day = normalizeTransactionDate(cells[date], t.dateFormat).date
      } catch {
        report(line, 'Data do saldo inválida.', date)
        continue
      }
      try {
        const units = parseMappedAmount(cells[amount], t.decimalSeparator, t.thousandsSeparator).signedUnits
        balances.push({ line, units, date: day, label: cells[desc] })
      } catch {
        report(line, 'Valor do saldo inválido.')
      }
      continue
    }
    rows.push(r)
  }
  if (!rows.length && balances.length && !errors.length)
    report(balances[0].line, 'O arquivo contém apenas saldos. Selecione um extrato com movimentações.', desc)
  return { rows, errors, balances }
}

// Mude apenas a ordem da conferência. Nunca reordene a prévia ou a persistência.
export function reconcile(result: { rows: GenericPreviewRow[]; errors: CsvIssue[] }, balances: Balance[], column?: string) {
  let checked = 0
  if (balances.length >= 2) {
    const events = [
      ...balances,
      ...result.rows.map((r) => ({
        line: r.sourceLine,
        date: r.date,
        delta: BigInt(r.amountInUnits) * (r.direction === 'in' ? 1n : -1n),
      })),
    ].sort((a, b) => a.line - b.line)
    const ascending = events.every((v, i) => !i || events[i - 1].date <= v.date)
    const descending = events.every((v, i) => !i || events[i - 1].date >= v.date)
    const openingFirst = norm(balances[0].label) === 'saldo anterior'
    const openingLast = norm(balances[balances.length - 1].label) === 'saldo anterior'
    // Com todas as datas iguais, só a posição do saldo anterior indica a ordem.
    const forward = ascending && !openingLast && (!descending || openingFirst)
    const backward = descending && !openingFirst && (!ascending || openingLast)
    if (backward) events.reverse()
    if (forward || backward) {
      let previous: Balance | undefined,
        delta = 0n
      for (const event of events) {
        if ('delta' in event) {
          delta += event.delta
          continue
        }
        if (previous) {
          const difference = BigInt(event.units) - BigInt(previous.units) - delta
          if (difference)
            result.errors.push({
              code: 'balance',
              line: event.line,
              column,
              message:
                'Saldos das linhas ' +
                previous.line +
                ' e ' +
                event.line +
                ' divergem em ' +
                difference +
                ' centavo(s).',
            })
          else checked++
        }
        previous = event
        delta = 0n
      }
    }
  }
  return checked
}
