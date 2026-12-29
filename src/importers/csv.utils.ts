import Papa, { type ParseError, type ParseMeta } from 'papaparse'
import { normalizeFingerprintText } from '../domain/fingerprint'
import type { Direction, ImportDelimiter } from '../domain/types'
import { parseBrlAmount } from '../normalization/amount'
import { normalizeTransactionDate } from '../normalization/date'
import { auxiliaryChecks } from './csv.amount'
import type { CsvInspection, CsvIssue } from './csv.inspection'
export { sanitizeCounterparty } from '../utils/sanitize'

export type CsvRow = string[]

export type CsvParseResult = {
  rows: CsvRow[]
  errors: ParseError[]
  meta: ParseMeta
}

export function stripBom(text: string): string {
  return text.replace(/^\uFEFF/, '')
}

export function parseCsvText(text: string): CsvParseResult {
  const sanitizedText = stripBom(text)

  const result = Papa.parse<string[]>(sanitizedText, {
    header: false,
    dynamicTyping: false,
    skipEmptyLines: 'greedy',
  })

  return {
    rows: result.data,
    errors: result.errors,
    meta: result.meta,
  }
}

export const sanitizeDescription = (text: string): string => {
  return text.replace(/\s+/g, ' ').trim();
};


export function normalizeCell(value: unknown): string {
  if (value == null) {
    return ''
  }

  return String(value).trim()
}

export function getHeadersFromRow(row?: CsvRow): string[] {
  if (!row) {
    return []
  }

  return row.map(normalizeCell)
}

export function getPreviewRows(rows: CsvRow[], limit = 5): CsvRow[] {
  if (limit <= 0) {
    return []
  }

  return rows.slice(0, limit)
}

export function isCsvEmpty(rows: CsvRow[]): boolean {
  return rows.length === 0
}

export type CsvRecord = {
  line: number
  endLine: number
  cells: string[]
  raw: string
  malformed: boolean
}

/** O cursor do PapaParse conta caracteres, inclusive aspas escapadas e quebras internas. */
export function scanCsv(
  text: string,
  delimiter: ImportDelimiter,
  visit: (row: CsvRecord) => void | false,
  firstLine = 1,
) {
  const csv = stripBom(text)
  let line = firstLine
  let cursor = 0
  Papa.parse<string[]>(csv, {
    delimiter,
    step({ data, errors, meta }, parser) {
      const start = line
      const chunk = csv.slice(cursor, meta.cursor)
      cursor = meta.cursor
      const raw = chunk.endsWith(meta.linebreak) ? chunk.slice(0, -meta.linebreak.length) : chunk
      line += chunk.match(/\r\n|\r|\n/g)?.length ?? 0
      if (!errors.length && data.length === 1 && !raw.trim()) return
      const endLine = raw === chunk ? line : line - 1
      if (visit({ line: start, endLine, cells: data.map(normalizeCell), raw, malformed: !!errors.length }) === false) {
        parser.abort()
      }
    },
  })
}

export function formatCsvIssues(errors: readonly CsvIssue[]) {
  return errors.map(e => e.line ? `Linha ${e.line} — ${e.message}` : e.message).join('\n')
}

// Registre apenas um horário explicitamente informado, sem deduzi-lo da data
// ou da descrição. A linha bruta inclui as aspas e eventuais quebras internas.
export function bankRowMetadata(row: Record<string, string>, record: CsvRecord, fileName?: string) {
  const time = row.hora === undefined ? row.horario : row.horario === undefined ? row.hora : undefined
  return {
    linhaOriginal: record.raw,
    indexNoArquivo: String(record.line),
    arquivoFonte: fileName ?? '',
    ...(time ? { horario: time } : {}),
  }
}

/** Consome exatamente os registros e erros da inspeção, sem reinterpretar o texto. */
export function parseBankCsv<T>(
  csv: CsvInspection,
  requiredHeaders: readonly string[],
  layout: { dateColumn: string; decimalSeparator: ',' | '.' },
  parseRow: (cells: Record<string, string>, line: number,
    fields: Omit<ReturnType<typeof parseBankFields>, 'amountInUnits'>, record: CsvRecord) => T,
): T[] {
  const transactions: T[] = []
  const headers = csv.headers.map(normalizeFingerprintText)
  const line = (csv.headerRowIndex ?? 0) + 1
  const missing = requiredHeaders.filter(header => !headers.includes(normalizeFingerprintText(header)))
  if (missing.length && headers.length) {
    throw new Error(`Linha ${line} — cabeçalho incompleto. Colunas obrigatórias ausentes: ${missing.join(', ')}.`)
  }

  // Os parsers nativos retornam [] para um cabeçalho válido sem lançamentos.
  const errors = csv.errors.filter(e => e.code !== 'empty' || !headers.length)
  if (!headers.length || errors.some(e => e.code === 'header')) throw new Error(formatCsvIssues(errors))
  const check = auxiliaryChecks(headers, {
    amountColumn: 'valor', decimalSeparator: layout.decimalSeparator, negativeMeansOutflow: true,
    thousandsSeparator: layout.decimalSeparator === ',' ? '.' : null,
  })
  for (const record of csv.rows) {
    const { cells, line } = record
    if (cells.every(cell => cell === '')) continue
    try {
      const row = Object.fromEntries(headers.map((header, index) => [header, cells[index]]))
      const { amountInUnits, ...fields } = parseBankFields(row[layout.dateColumn], row.valor, layout.decimalSeparator)
      check({ amountInUnits, direction: fields.direction }, column => row[column],
        (code, message, column) => errors.push({ code, line, column, message }))
      transactions.push(parseRow(row, line, fields, record))
    } catch (error) {
      errors.push({ code: 'native', line, message: error instanceof Error ? error.message : String(error) })
    }
  }
  if (errors.length) throw new Error(formatCsvIssues(errors.sort((a, b) => (a.line ?? 0) - (b.line ?? 0))))
  return transactions
}

export function parseBankFields(date: string, value: string, decimalSeparator: ',' | '.') {
  const errors: string[] = []
  try {
    normalizeTransactionDate(date, 'dd/MM/yyyy')
  } catch {
    errors.push('Data inválida. Use uma data do calendário no formato dd/MM/aaaa.')
  }

  let amount: ReturnType<typeof parseBrlAmount> | undefined
  try {
    amount = parseBrlAmount(value, decimalSeparator)
    if (amount.signedUnits === 0) errors.push('O valor da transação deve ser diferente de zero.')
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error))
  }

  if (!amount || errors.length) throw new Error(errors.join(' '))
  const direction: Direction = amount.signedUnits < 0 ? 'out' : 'in'
  return { date, amount: amount.decimal, direction, amountInUnits: Math.abs(amount.signedUnits) }
}
