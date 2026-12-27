import Papa, { type ParseError, type ParseMeta } from 'papaparse'
import { normalizeFingerprintText } from '../domain/fingerprint'
import type { Direction } from '../domain/types'
import { parseBrlAmount } from '../normalization/amount'
import { normalizeTransactionDate } from '../normalization/date'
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

/** Valida o CSV inteiro e mantém o número físico da linha, inclusive com campos multilinha. */
export function parseBankCsv<T>(
  text: string,
  delimiter: ',' | ';',
  requiredHeaders: string[],
  parseRow: (cells: Record<string, string>, line: number) => T,
  firstLine = 1,
): T[] {
  const csv = stripBom(text)
  const transactions: T[] = []
  const errors: string[] = []
  let headers: string[] | undefined
  let line = firstLine
  let cursor = 0

  Papa.parse<string[]>(csv, {
    delimiter,
    step({ data, errors: csvErrors, meta }, parser) {
      const rowLine = line
      line += csv.slice(cursor, meta.cursor).match(/\r\n|\r|\n/g)?.length ?? 0
      cursor = meta.cursor

      if (csvErrors.length) {
        errors.push(`Linha ${rowLine} — CSV malformado (verifique as aspas).`)
        if (!headers) parser.abort()
        return
      }

      const cells = data.map(normalizeCell)
      if (cells.every(cell => cell === '')) return

      if (!headers) {
        headers = cells.map(normalizeFingerprintText)
        const missing = requiredHeaders.filter(header => !headers?.includes(normalizeFingerprintText(header)))
        if (missing.length) {
          errors.push(`Linha ${rowLine} — cabeçalho incompleto. Colunas obrigatórias ausentes: ${missing.join(', ')}.`)
        }
        if (headers.includes('') || new Set(headers).size !== headers.length) {
          errors.push(`Linha ${rowLine} — cabeçalho contém colunas vazias ou repetidas.`)
        }
        if (errors.length) parser.abort()
        return
      }

      if (cells.length !== headers.length) {
        errors.push(`Linha ${rowLine} — esperadas ${headers.length} colunas, encontradas ${cells.length}.`)
        return
      }

      try {
        const row = Object.fromEntries(headers.map((header, index) => [header, cells[index]]))
        transactions.push(parseRow(row, rowLine))
      } catch (error) {
        errors.push(`Linha ${rowLine} — ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  })

  if (errors.length) throw new Error(errors.join('\n'))
  if (!headers) throw new Error(`Linha ${firstLine} — Cabeçalho não encontrado.`)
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
  return { date, amount: amount.decimal, direction }
}
