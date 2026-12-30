import { normalizeFingerprintText } from '../domain/fingerprint'
import type { ImportDelimiter } from '../domain/types'
import { decodeCsv, type CsvEncoding, type CsvInput } from '../utils/encoding'
import { columnRole, isAmountSample, isDateSample, preambleUnitIssue } from './csv.columns'
import { scanCsv, type CsvRecord } from './csv.utils'

export const delimiters: readonly ImportDelimiter[] = [',', ';', '\t']

export type CsvOptions = {
  encoding?: CsvEncoding
  delimiter?: ImportDelimiter
  /** Índice físico a partir de zero, incluindo metadados e linhas vazias. */
  headerRowIndex?: number
}

export type CsvIssue = {
  code: 'encoding' | 'empty' | 'header' | 'repeated_header' | 'before_header' | 'malformed' | 'width'
    | 'native' | 'config' | 'date' | 'description' | 'balance' | 'amount' | 'direction' | 'currency' | 'identity'
  message: string
  /** Posição física a partir de um. Erros globais não têm linha. */
  line?: number
  endLine?: number
  column?: string
}

export type CsvInspection = CsvOptions & {
  sheetName?: string
  headers: string[]
  rows: CsvRecord[]
  errors: CsvIssue[]
}

// Tipo, conta e moeda podem descrever a conta no preâmbulo. Só os campos
// de uma movimentação contam para reconhecer o início da tabela.
export function headerScore(cells: string[]) {
  const roles = new Set(cells.map(columnRole))
  const date = roles.has('dateColumn')
  const value = roles.has('amountColumn') || roles.has('creditColumn') || roles.has('debitColumn')
  return Number(date) + Number(value) + Number(roles.has('descriptionColumn'))
}

function findHeader(text: string, options: CsvOptions) {
  const candidates: { delimiter: ImportDelimiter; line: number; score: number; cells: string[] }[] = []
  for (const delimiter of options.delimiter ? [options.delimiter] : delimiters) {
    if (!text.includes(delimiter)) continue
    let fallback = false
    scanCsv(text, delimiter, ({ line, cells }) => {
      if (options.headerRowIndex !== undefined) {
        if (line <= options.headerRowIndex) return
        if (line !== options.headerRowIndex + 1) return false
      }
      if (cells.length < 2) return
      if (options.headerRowIndex === undefined && cells.some(isDateSample)) {
        if (fallback && cells.some(isAmountSample)) return false
        return
      }
      const score = headerScore(cells)
      if (options.headerRowIndex !== undefined || (score >= 2 && cells.length >= 3)) {
        candidates.push({ delimiter, line, score, cells })
        return false
      }
      if (!fallback && (cells.length >= 3 || score >= 2)) {
        candidates.push({ delimiter, line, score, cells })
        fallback = true
      }
    })
  }
  candidates.sort((a, b) => b.score - a.score || a.line - b.line || b.cells.length - a.cells.length)
  return candidates[0]
}

export function inspectCsv(input: CsvInput, options: CsvOptions = {}): CsvInspection {
  const { delimiter, headerRowIndex, encoding = 'utf-8' } = options
  const result: CsvInspection = { encoding, delimiter, headerRowIndex, headers: [], rows: [], errors: [] }
  let text: string
  try {
    text = decodeCsv(input, encoding)
  } catch (error) {
    result.errors.push({ code: 'encoding', message: (error as Error).message })
    return result
  }
  if (!text.trim()) {
    result.errors.push({ code: 'empty', message: 'O arquivo está vazio.' })
    return result
  }
  if ((delimiter !== undefined && !delimiters.includes(delimiter)) ||
      (headerRowIndex !== undefined && (!Number.isSafeInteger(headerRowIndex) || headerRowIndex < 0))) {
    result.errors.push({ code: 'config', message: 'Delimitador ou índice de cabeçalho inválido.' })
    return result
  }

  const header = findHeader(text, options)
  if (!header) {
    result.errors.push({ code: 'header', line: (headerRowIndex ?? 0) + 1, message: 'Cabeçalho não encontrado.' })
    return result
  }
  result.delimiter = header.delimiter
  result.headerRowIndex = header.line - 1
  // PapaParse tolera aspas soltas em campos sem aspas. Elas podem deslocar colunas.
  const field = `(?:"(?:[^"]|"")*" *|[^"\\r\\n${header.delimiter}]*)`
  const validRecord = new RegExp(`^${field}(?:${header.delimiter}${field})*$`)
  const keys = header.cells.map(normalizeFingerprintText)
  const repeated = (cells: string[]) => cells.length === keys.length &&
    cells.every((cell, i) => normalizeFingerprintText(cell) === keys[i])
  let hasData = false
  let previousHeader = false
  scanCsv(text, header.delimiter, row => {
    const { line, endLine, cells } = row
    function issue(code: CsvIssue['code'], message: string) {
      result.errors.push({ code, line, endLine, message })
    }

    if (row.malformed || !validRecord.test(row.raw)) {
      issue('malformed', 'CSV malformado. Verifique as aspas.')
      return
    }
    if (line < header.line) {
      // Uma unidade incompatível invalida a tabela inteira, inclusive a prévia.
      const unitError = preambleUnitIssue(cells)
      if (unitError) issue('header', unitError)
      if (repeated(cells) || (cells.length >= 3 && headerScore(cells) >= 2)) {
        previousHeader = true
        issue('repeated_header', 'Possível cabeçalho anterior à linha selecionada.')
      } else if (!previousHeader && cells.some(isDateSample) && cells.some(isAmountSample)) {
        issue('before_header', 'Possível movimentação antes do cabeçalho. Confira a linha selecionada.')
      }
      return
    }
    if (line === header.line) {
      result.headers = cells
      if (keys.length < 3 || keys.includes('') || new Set(keys).size !== keys.length) {
        issue('header', 'Cabeçalho incompleto ou com colunas repetidas.')
      }
      return
    }
    hasData = true
    if (cells.length !== keys.length) {
      issue('width', `Esperadas ${keys.length} colunas, encontradas ${cells.length}.`)
    } else if (repeated(cells)) {
      issue('repeated_header', 'Cabeçalho repetido entre os lançamentos.')
    } else {
      result.rows.push(row)
    }
  })
  if (!hasData && !result.errors.length) {
    result.errors.push({ code: 'empty', line: header.line, message: 'O arquivo não contém lançamentos.' })
  }
  return result
}
