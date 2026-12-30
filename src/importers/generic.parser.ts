import { normalizeFingerprintText } from '../domain/fingerprint'
import { genericBankId } from '../domain/scope'
import { detailedStatement, joinedStatement, readDetails } from './statementDetails'
import { reconcile, separateBalances } from './balances'
import { isAggregateRowMarker, isPaymentToBalanceName } from './csv.columns'
import type { Transaction } from '../domain/types'
import { normalizeTransactionDate } from '../normalization/date'
import type { StructuredImportTransaction } from '../pipeline/import.pipeline'
import type { CsvInput } from '../utils/encoding'
import { inspectCsv, type CsvInspection, type CsvIssue } from './csv.inspection'
import { formatCsvIssues } from './csv.utils'
import { amountReader, type Report } from './csv.amount'
import { trustedId, validateGenericTemplate, type GenericImportTemplate } from './generic.mapping'

export type GenericPreviewRow = Pick<Transaction,
  'date' | 'dateTs' | 'direction' | 'amountInUnits' | 'description' | 'counterparty' | 'bankTransactionId'
> & {
  sourceLine: number
  endLine: number
  bankName: string
  currency: 'BRL'
  precision: 2
  raw: string
  time?: string
  original?: Record<string, string>
}

export function summarizePreview(rows: readonly GenericPreviewRow[]) {
  let incomingCount = 0
  let outgoingCount = 0
  let incomingUnits = 0n
  let outgoingUnits = 0n
  for (const row of rows) {
    if (row.direction === 'in') {
      incomingCount++
      incomingUnits += BigInt(row.amountInUnits)
    } else {
      outgoingCount++
      outgoingUnits += BigInt(row.amountInUnits)
    }
  }
  return { incomingCount, outgoingCount, incomingUnits, outgoingUnits }
}

/** Prévia bruta do extrato, antes da comparação com arquivos já importados. */
export function previewGenericCsv(input: CsvInput, template: GenericImportTemplate) {
  return previewTable(inspectCsv(input, template), template)
}

export function previewTable(csv: CsvInspection, template: GenericImportTemplate) {
  const rows: GenericPreviewRow[] = []
  const { rows: movements, errors, balances } = separateBalances(csv, template)
  const result = () => ({
    rows, errors, balances, totals: summarizePreview(rows),
    checked: errors.length ? 0 : reconcile({ rows, errors }, balances, template.amountColumn),
  })
  if (!csv.headers.length) return result()
  const configErrors = validateGenericTemplate(template, csv)
  errors.push(...configErrors)
  if (configErrors.length || csv.errors.some(e => e.code === 'header')) return result()

  const indexes = new Map(csv.headers.map((header, index) => [header, index]))
  // Preserve a grafia original de um único horário explícito. A revisão
  // valida a hora e compara HH:mm com HH:mm:ss sem alterar os segundos.
  const times = csv.headers.filter(h => /^(?:hora|horario|time|transaction time|(?:hora|horario) (?:da transacao|do lancamento))$/.test(normalizeFingerprintText(h)))
  const timeColumn = times.length === 1 ? times[0] : undefined
  const readAmount = amountReader(csv.headers, template)
  const ids = new Map<string, number>()
  const scope = template.trustedBankId
  const detailed = template.extractDetails && !template.counterpartyColumn &&
    detailedStatement(csv.headers) && template.descriptionColumn === csv.headers[1]
  const joined = template.extractDetails && !template.counterpartyColumn && joinedStatement(csv, template.descriptionColumn)
  for (const { cells, line, endLine, raw } of movements) {
    const cell = (column: string) => cells[indexes.get(column)!]
    const report: Report = (code, message, column) => errors.push({ code, line, endLine, column, message })
    const before = errors.length
    const description = cell(template.descriptionColumn)
    if (!description) report('description', 'Descrição obrigatória.', template.descriptionColumn)
    const balance = cells.findIndex((v, i) => csv.headers[i] !== scope?.column && isAggregateRowMarker(v, csv.headers[i])
      && !(csv.sheetName && isPaymentToBalanceName(v)))
    if (balance !== -1) report('balance', 'Possível saldo ou total. Confira a linha.', csv.headers[balance])

    let date
    try {
      date = normalizeTransactionDate(cell(template.dateColumn), template.dateFormat)
    } catch {
      report('date', `Data inexistente ou incompatível com ${template.dateFormat}.`, template.dateColumn)
    }
    const amount = readAmount(cell, report)

    let bankTransactionId: string | undefined
    if (scope) {
      const id = trustedId(cell(scope.column))
      if (id) {
        // O pipeline e o backup continuam usando buildBankFingerprint('generic', id).
        // A tupla JSON mantém limites inequívocos mesmo com separadores dentro dos IDs.
        bankTransactionId = genericBankId(scope.institutionId, scope.accountId, id)
        const previous = ids.get(bankTransactionId)
        if (previous) report('identity', `Identificador já presente na linha ${previous}. Revise a coluna de identidade.`, scope.column)
        ids.set(bankTransactionId, line)
      }
    }
    if (errors.length !== before || !date || !amount) continue
    const time = timeColumn && cell(timeColumn)
    const parts = joined ? description.split(' · ') : []
    const details = detailed ? readDetails(description, cells[2], cells[3]) :
      parts.length === 2 ? readDetails(parts[0], parts[1]) : undefined
    rows.push({
      sourceLine: line, endLine, raw, ...date, ...amount, currency: 'BRL', precision: 2,
      ...(time ? { time } : {}),
      description: details?.description ?? description, bankName: template.bankName.trim(), bankTransactionId,
      counterparty: template.counterpartyColumn ? cell(template.counterpartyColumn) || undefined : details?.counterparty,
      ...(details && { original: details.original }),
    })
  }
  errors.sort((a, b) => (a.line ?? 0) - (b.line ?? 0))
  return result()
}

export class GenericCsvError extends Error {
  constructor(readonly errors: CsvIssue[]) {
    super(formatCsvIssues(errors))
  }
}

/** Usar sourceType 'generic' e as opções padrão do pipeline (datas ISO e direção explícita). */
export function parseGenericCsv(input: CsvInput, template: GenericImportTemplate): StructuredImportTransaction[] {
  const { rows, errors } = previewGenericCsv(input, template)
  if (errors.length) throw new GenericCsvError(errors)
  return structuredRows(rows)
}

export function structuredRows(rows: GenericPreviewRow[]): StructuredImportTransaction[] {
  return rows.map(row => {
    // Nunca dividir por 100 em ponto flutuante, mesmo para montar a string de transporte.
    const units = String(row.amountInUnits).padStart(3, '0')
    return {
      id: `row-${row.sourceLine}`,
      sourceLine: row.sourceLine,
      bankTransactionId: row.bankTransactionId,
      date: row.date,
      amount: `${units.slice(0, -2)}.${units.slice(-2)}`,
      direction: row.direction,
      description: row.description,
      counterparty: row.counterparty,
      bankName: row.bankName,
      raw: {
        ...row.original, linhaOriginal: row.raw, indexNoArquivo: String(row.sourceLine),
        ...(row.time ? { horario: row.time } : {}),
      },
    }
  })
}
