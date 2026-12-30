import { normalizeFingerprintText as norm } from '../domain/fingerprint'
import { columnRole, isDateSample, isAmountSample, preambleUnitIssue } from './csv.columns'
import { headerScore, type CsvInspection, type CsvIssue } from './csv.inspection'
import { suggestDateFormat, suggestMapping, type GenericImportTemplate } from './generic.mapping'
import { previewTable, structuredRows, GenericCsvError } from './generic.parser'
import { compatibleMoneyFormat } from './xlsx.format'
import { fileHash } from '../utils/fileHash'

export { statementSign as sheetSign } from './csv.amount'

export type SheetCell = { value: string; type: string; format: string; formula?: boolean }
export type Sheet = {
  binary: string
  name: string
  date1904: boolean
  rows: { line: number; row: SheetCell[]; hidden: boolean }[]
  hiddenCols: boolean[]
  allHidden?: boolean
  merges: { start: number; end: number; ref: string }[]
}
export type Workbook = { sheets: Sheet[]; hidden: string[] }

export function openWorkbook(bytes: ArrayBuffer, signal?: AbortSignal): Promise<Workbook> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./xlsx.worker.ts', import.meta.url), { type: 'module' })
    const timer = setTimeout(() => fail('Tempo de leitura excedido. Exporte um período menor.'), 20000)
    const cancel = () => fail('Leitura cancelada.')
    function finish() {
      worker.terminate()
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
    function fail(message: string) {
      finish()
      reject(new Error(message))
    }
    signal?.addEventListener('abort', cancel)
    worker.onerror = () => fail('Não foi possível abrir o XLSX.')
    worker.onmessage = ({ data }) => {
      finish()
      if (data.error) reject(new Error(data.error))
      else resolve(data)
    }
    worker.postMessage(bytes, [bytes])
  })
}

export function letter(i: number) {
  return (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26))
}
export const documentColumn = (h: string) => /\b(?:documento|doc)\b/.test(norm(h))
const money = (h: string) => ['creditColumn', 'debitColumn', 'amountColumn'].includes(columnRole(h) ?? '')
const values = (row: SheetCell[], width = row.length) =>
  Array.from({ length: width }, (_, i) => row[i]?.value.trim() ?? '')

function serial(text: string, epoch: boolean) {
  if (!/^\d+(?:\.\d+)?$/.test(text)) return ''
  const day = Number(text.split('.')[0])
  if (day > 2958465 || (!epoch && (!day || day === 60))) return ''
  const base = epoch ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, day > 60 ? 30 : 31)
  const iso = new Date(base + day * 86400000).toISOString()
  return iso.length === 24 ? iso.slice(0, 10) : ''
}

function nativeSheetDate(cell: SheetCell | undefined, epoch: boolean) {
  if (cell?.type === 'n') return serial(cell.value, epoch)
  if (cell?.type === 'd') {
    const value = cell.value.trim()
    // t="d" também admite hora ISO. Use o dia civil, sem conversão de fuso.
    return /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?Z?)?$/.exec(value)?.[1] ?? ''
  }
}

export function suggestSheetDateFormat(sheet: Sheet, csv: CsvInspection, column: string) {
  const byLine = new Map(sheet.rows.map((r) => [r.line, r.row]))
  return suggestDateFormat(csv, column, (line, index) => nativeSheetDate(byLine.get(line)?.[index], sheet.date1904))
}

export function inspectSheet(sheet: Sheet, index?: number): CsvInspection {
  const rows = sheet.rows
  const head =
    index === undefined
      ? (rows.find((r) => headerScore(values(r.row)) >= 2 && !values(r.row).some(isDateSample)) ??
        rows.find((r) => r.row.length >= 3))
      : rows.find((r) => r.line === index + 1)
  const headers = head ? values(head.row) : []
  // O contrato transitório exige separador e codificação. Esses sentinelas
  // não participam da leitura da planilha nem são persistidos.
  const csv: CsvInspection = {
    sheetName: sheet.name,
    headers,
    delimiter: ';',
    encoding: 'utf-8',
    headerRowIndex: head ? head.line - 1 : index,
    rows: [],
    errors: [],
  }
  const issue = (line: number, message: string, i?: number) =>
    csv.errors.push({
      code: 'header',
      line,
      message,
      column: i === undefined ? undefined : headers[i],
    })
  if (headers.some((h) => h.length > 256)) {
    issue(head!.line, 'Títulos muito longos. Confira a linha dos títulos.')
    return csv
  }
  if (
    !head ||
    headers.length < 3 ||
    headers.some((h) => !h) ||
    new Set(headers.map(norm)).size !== headers.length
  ) {
    issue((csv.headerRowIndex ?? 0) + 1, 'Cabeçalho ausente, incompleto ou repetido. Confira a linha dos títulos.')
    return csv
  }
  if (rows.length * headers.length > 300000) {
    issue(head.line, 'Tabela muito grande. Reduza o período ou as colunas.')
    return csv
  }
  for (const merge of sheet.merges)
    if (merge.end >= head.line && merge.start <= rows[rows.length - 1].line)
      issue(merge.start, 'Desfaça a mescla ' + merge.ref + ' e confira os dados.')
  for (const { line, row, hidden } of rows) {
    const cells = values(row, Math.max(row.length, headers.length))
    if (hidden || sheet.allHidden) issue(line, 'Linha oculta com dados. Reexiba antes de importar.')
    row.forEach((c, i) => {
      if (sheet.hiddenCols[i]) issue(line, 'Coluna oculta com dados. Reexiba antes de importar.', i)
      if (c.formula || !['n', 's', 'inlineStr', 'str', 'd'].includes(c.type))
        issue(line, 'Fórmula, erro ou tipo incompatível. Confira e exporte somente valores.', i)
    })
    if (line < head.line) {
      const problem = preambleUnitIssue(cells)
      if (problem) issue(line, problem)
      if (
        headerScore(cells) >= 2 ||
        (cells.some(isAmountSample) &&
          (cells.some(isDateSample) ||
            row.filter((c) => c.type === 'n').length >= 2 ||
            row.some((c, i) => columnRole(headers[i] ?? '') === 'dateColumn' && c.type === 'n')))
      )
        issue(line, 'Possível lançamento ou título antes do cabeçalho.')
      continue
    }
    if (line === head.line || !cells.some(Boolean)) continue
    if (cells.length > headers.length) issue(line, 'Dados além do cabeçalho.')
    else if (cells.every((v, i) => norm(v) === norm(headers[i]))) issue(line, 'Cabeçalho repetido.')
    else
      csv.rows.push({
        line,
        endLine: line,
        cells,
        malformed: false,
        raw: JSON.stringify({ aba: sheet.name, cells: row }),
      })
  }
  if (!csv.rows.length) issue(head.line, 'A aba não contém lançamentos.')
  return csv
}

export function suggestSheet(sheet: Sheet, csv: CsvInspection) {
  const byLine = new Map(sheet.rows.map((r) => [r.line, r.row]))
  const text = csv.rows
    .flatMap((r) => r.cells.filter((v, i) => v && money(csv.headers[i]) && byLine.get(r.line)![i]?.type !== 'n'))
  const decimal = text.some((v) => /,\d{1,2}$/.test(v)) ? ',' : '.'
  const normalized = csv.rows.map((r) => ({
    ...r,
    cells: r.cells.map((v, i) => {
      if (byLine.get(r.line)![i]?.type !== 'n') return v
      return money(csv.headers[i]) ? v.replace('.', decimal) : v
    }),
  }))
  const s = suggestMapping({ ...csv, rows: normalized }, (column) => suggestSheetDateFormat(sheet, csv, column))
  // A validação integral ainda bloqueia conflitos. Mostre a coluna para localizar o erro.
  for (const role of ['amountColumn', 'creditColumn', 'debitColumn'] as const) {
    const choices = s[role].candidates
    if (s.amountColumn.candidates.length && (s.creditColumn.candidates.length || s.debitColumn.candidates.length)) continue
    if (choices.length === 1 && columnRole(choices[0]) === role) s[role].suggested = choices[0]
  }
  if (!text.length || text.some((v) => /[.,]\d{1,2}$/.test(v))) {
    s.decimalSeparator.suggested = decimal
    const group = decimal === '.' ? ',' : '.'
    if (text.some((v) => v.includes(group))) s.thousandsSeparator = group
  }
  return s
}

export function previewSheet(sheet: Sheet, csv: CsvInspection, t: GenericImportTemplate) {
  const errors = [...csv.errors]
  const { headers } = csv
  const byLine = new Map(sheet.rows.map((r) => [r.line, r.row]))
  const rows: CsvInspection['rows'] = []
  const date = headers.indexOf(t.dateColumn),
    desc = headers.indexOf(t.descriptionColumn)
  const amount = headers.indexOf(t.amountColumn ?? '')
  const detail = headers.findIndex((h) => norm(h) === 'detalhes')
  const monetary = headers.map((h) => money(h) || [t.amountColumn, t.creditColumn, t.debitColumn].includes(h))
  const report = (line: number, message: string, i = amount, code: CsvIssue['code'] = 'balance') =>
    errors.push({ line, message, column: headers[i], code })
  for (const r of csv.rows) {
    const { line } = r
    const row = byLine.get(line)!
    const cells = [...r.cells]
    for (const [i, h] of headers.entries()) {
      const c = row[i]
      if (!c) continue
      if (h === t.trustedBankId?.column && (c.type === 'n' || documentColumn(h)))
        report(line, 'Use apenas IDs bancários textuais estáveis, sem números de documento.', i, 'identity')
      if (h === t.counterpartyColumn && documentColumn(h))
        report(line, 'Documento não identifica a contraparte.', i, 'config')
      const iso = i === date ? nativeSheetDate(c, sheet.date1904) : undefined
      if (iso !== undefined) {
        const [y, m, d] = iso.split('-')
        cells[i] =
          t.dateFormat === 'yyyy-MM-dd'
            ? iso
            : t.dateFormat === 'dd/MM/yyyy'
              ? [d, m, y].join('/')
              : [m, d, y].join('/')
      }
      if (monetary[i]) {
        if (!compatibleMoneyFormat(c.format))
          report(line, 'Confira moeda, escala ou formato do valor.', i, 'amount')
        if (c.type === 'n') {
          if (!/^[+-]?\d+(?:\.\d{1,2}0*)?$/.test(c.value))
            report(line, 'Valor numérico incompatível com centavos.', i, 'amount')
          cells[i] = c.value.replace(/(\.\d\d)0+$/, '$1').replace('.', t.decimalSeparator)
        }
      }
    }
    rows.push({ ...r, cells })
  }
  const result = previewTable({ ...csv, rows, errors }, t)
  const originals = new Map(rows.map((r) => [r.line, r.cells]))
  for (const r of result.rows) {
    const extra = originals.get(r.sourceLine)![detail]
    if (!r.original && extra && detail !== desc && headers[detail] !== t.counterpartyColumn) r.description += ' · ' + extra
  }
  return result
}

export async function prepareSheet(sheet: Sheet, t: GenericImportTemplate) {
  const preview = previewSheet(sheet, inspectSheet(sheet, t.headerRowIndex), t)
  if (preview.errors.length) throw new GenericCsvError(preview.errors)
  const hash = await fileHash(JSON.stringify(['xlsx:v1', sheet.binary, sheet.name]))
  return { transactions: structuredRows(preview.rows), hash }
}
