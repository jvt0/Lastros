import { normalizeFingerprintText as norm } from '../domain/fingerprint'
import { normalizeTransactionDate } from '../normalization/date'
import { columnRole, isDateSample, isAmountSample, preambleUnitIssue } from './csv.columns'
import { headerScore, type CsvInspection, type CsvIssue } from './csv.inspection'
import { parseMappedAmount, suggestMapping, type GenericImportTemplate } from './generic.mapping'
import { previewTable, structuredRows, GenericCsvError } from './generic.parser'
import { compatibleMoneyFormat } from './xlsx.format'
import { fileHash } from '../utils/fileHash'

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
const control = (s: string) => /^(saldo anterior|saldo do dia|s a l d o|saldo)$/.test(norm(s))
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
  const rows = csv.rows.filter((r) => !r.cells.some(control)).slice(0, 30)
  const text = csv.rows
    .slice(0, 30)
    .flatMap((r) => r.cells.filter((v, i) => v && money(csv.headers[i]) && byLine.get(r.line)![i]?.type !== 'n'))
  const decimal = text.some((v) => /,\d{1,2}$/.test(v)) ? ',' : '.'
  const textDate = rows.some((r) =>
    r.cells.some(
      (v, i) => columnRole(csv.headers[i]) === 'dateColumn' && v && byLine.get(r.line)![i]?.type !== 'n',
    ),
  )
  const sample = rows.map((r) => ({
    ...r,
    cells: r.cells.map((v, i) => {
      if (byLine.get(r.line)![i]?.type !== 'n') return v
      if (columnRole(csv.headers[i]) === 'dateColumn') return textDate ? '' : serial(v, sheet.date1904)
      return money(csv.headers[i]) ? v.replace('.', decimal) : v
    }),
  }))
  const s = suggestMapping({ ...csv, rows: sample })
  const main = csv.headers.find((h) => norm(h) === 'lancamento')
  if (main) s.descriptionColumn.suggested = main
  // A validação integral ainda bloqueia conflitos. Mostre a coluna para localizar o erro.
  for (const role of ['amountColumn', 'creditColumn', 'debitColumn'] as const) {
    const choices = s[role].candidates
    if (choices.length === 1 && columnRole(choices[0]) === role) s[role].suggested = choices[0]
  }
  if (!text.length || text.some((v) => /[.,]\d{1,2}$/.test(v))) {
    s.decimalSeparator.suggested = decimal
    const group = decimal === '.' ? ',' : '.'
    if (text.some((v) => v.includes(group))) s.thousandsSeparator = group
  }
  return s
}

export function sheetSign(csv: CsvInspection, amount: string, description: string) {
  const types = csv.headers.flatMap((h, i) =>
    ['typeColumn', 'directionColumn'].includes(columnRole(h) ?? '') ? [i] : [],
  )
  if (!types.length) return ''
  const value = csv.headers.indexOf(amount)
  const desc = csv.headers.indexOf(description)
  let sign: 'expense' | 'income' | '' = ''
  for (const { cells } of csv.rows) {
    if (control(cells[desc] ?? '')) continue
    const raw = cells[value]?.trim()
    if (!raw || !/[1-9]/.test(raw)) return ''
    for (const i of types) {
      const label = norm(cells[i] ?? '')
      if (!/^(entrada|saida|credito|debito|c|d)$/.test(label)) return ''
      const out = /^(saida|debito|d)$/.test(label)
      const next = raw.includes('-') === out ? 'expense' : 'income'
      if (sign && sign !== next) return ''
      sign = next
    }
  }
  return sign
}

type Balance = { line: number; units: number; date: string; label: string }
export function previewSheet(sheet: Sheet, csv: CsvInspection, t: GenericImportTemplate) {
  const balances: Balance[] = []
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
      if (i === date && (c.type === 'n' || c.type === 'd')) {
        const iso = c.type === 'n' ? serial(c.value, sheet.date1904) : c.value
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
    if (/^limite\b/.test(norm(cells[desc] ?? '')))
      report(line, 'Possível limite, saldo ou agregado. Confira a linha.', desc)
    const misplaced = cells.findIndex((v, i) => i !== desc && control(v))
    if (misplaced >= 0) report(line, 'Rótulo de saldo fora da descrição. Confira as colunas.', misplaced)
    if (control(cells[desc] ?? '')) {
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
    rows.push({ ...r, cells })
  }
  const result = previewTable({ ...csv, rows, errors }, t)
  const originals = new Map(rows.map((r) => [r.line, r.cells]))
  for (const r of result.rows) {
    const extra = originals.get(r.sourceLine)![detail]
    if (extra && detail !== desc && headers[detail] !== t.counterpartyColumn) r.description += ' · ' + extra
  }
  const checked = result.errors.length ? 0 : reconcile(result, balances, t.amountColumn)
  if (!result.rows.length && !result.errors.length)
    result.errors.push({ code: 'empty', message: 'Nenhuma movimentação encontrada.' })
  return { ...result, balances, checked }
}

// Mude apenas a ordem da conferência. Nunca reordene a prévia ou a persistência.
function reconcile(result: ReturnType<typeof previewTable>, balances: Balance[], column?: string) {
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

export async function prepareSheet(sheet: Sheet, t: GenericImportTemplate) {
  const preview = previewSheet(sheet, inspectSheet(sheet, t.headerRowIndex), t)
  if (preview.errors.length) throw new GenericCsvError(preview.errors)
  const hash = await fileHash(JSON.stringify(['xlsx:v1', sheet.binary, sheet.name]))
  return { transactions: structuredRows(preview.rows), hash }
}
