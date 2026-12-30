import type { DecimalSeparator, ImportDateFormat } from '../domain/types'
import { columnRole, isBalanceColumn, monetaryColumnIssue } from '../importers/csv.columns'
import type { CsvInspection } from '../importers/csv.inspection'
import { suggestMapping, type GenericImportTemplate } from '../importers/generic.mapping'
import type { GenericPreviewRow } from '../importers/generic.parser'
import { formatMoney } from '../utils/money'

export type Column = 'date' | 'desc' | 'amount' | 'credit' | 'debit' | 'who' | 'id'
export type Fields = Record<Column, string> & {
  format: ImportDateFormat | ''
  decimal: DecimalSeparator | ''
  thousands: DecimalSeparator | ''
  mode: 'single' | 'split'
  sign: 'expense' | 'income' | ''
  trusted: boolean
}

export function compatible(header: string, key: Column) {
  if (isBalanceColumn(header)) return false
  const role = columnRole(header)
  if (key === 'amount' || key === 'credit' || key === 'debit') {
    if (monetaryColumnIssue(header)) return false
    return !role || role === key + 'Column'
  }
  if (key === 'id' || key === 'date') return !role || role === key + 'Column'
  return !role || role === 'counterpartyColumn' || role === 'descriptionColumn' || role === 'typeColumn'
}

type Suggestions = ReturnType<typeof suggestMapping>
export function initialFields(s: Suggestions): Fields {
  const amount = s.amountColumn.suggested
  return {
    date: s.dateColumn.suggested ?? '', desc: s.descriptionColumn.suggested ?? '',
    who: s.counterpartyColumn.suggested ?? '', id: '', trusted: false,
    // Uma amostra numérica também pode ser um número de documento.
    amount: amount && columnRole(amount) === 'amountColumn' && compatible(amount, 'amount') ? amount : '',
    mode: s.creditColumn.candidates.length || s.debitColumn.candidates.length ? 'split' : 'single',
    credit: s.creditColumn.suggested ?? '', debit: s.debitColumn.suggested ?? '',
    format: s.dateFormat.suggested ?? '', sign: '',
    decimal: s.decimalSeparator.suggested ?? '', thousands: s.thousandsSeparator ?? '',
  }
}

export function draftTemplate(csv: CsvInspection, f: Fields, institutionId: string, accountId: string) {
  const messages: string[] = []
  if (!f.date) messages.push('Escolha a coluna de data.')
  if (!f.desc) messages.push('Escolha a coluna de descrição.')
  if (f.mode === 'single') {
    if (!f.amount) messages.push('Escolha a coluna de valor.')
    if (!f.sign) messages.push('Confirme como interpretar o sinal dos valores.')
  } else if (!f.credit || !f.debit) messages.push('Escolha as colunas de entrada e saída.')
  if (!f.format) messages.push('Confirme o formato das datas.')
  if (!f.decimal) messages.push('Confirme o separador decimal.')
  if (f.id && !f.trusted) messages.push('Confirme o ID bancário ou escolha “Não usar”.')
  if (messages.length || !f.format || !f.decimal || !csv.delimiter || csv.headerRowIndex === undefined) {
    return { messages, template: null }
  }
  const template: GenericImportTemplate = {
    bankName: 'Prévia', delimiter: csv.delimiter, encoding: csv.encoding,
    headerRowIndex: csv.headerRowIndex, dateColumn: f.date, dateFormat: f.format,
    descriptionColumn: f.desc, negativeMeansOutflow: f.mode === 'split' || f.sign === 'expense',
    decimalSeparator: f.decimal, thousandsSeparator: f.thousands || null,
    ...(f.mode === 'single' ? { amountColumn: f.amount } : { creditColumn: f.credit, debitColumn: f.debit }),
    ...(f.who && { counterpartyColumn: f.who }),
    ...(f.id && f.trusted && { trustedBankId: { column: f.id, institutionId, accountId } }),
  }
  return { messages, template }
}

export type Question = {
  key: 'desc' | 'format' | 'sign' | 'decimal'
  title: string
  tip: string
  options: [string, string, string][]
}

const months = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
function dayMonth(day: string, month: string, year: string) {
  return Number(day) + ' de ' + months[Number(month) - 1] + ' de ' + year
}

export function nextQuestion(csv: CsvInspection, s: Suggestions, f: Fields): Question | null {
  if (!f.date || (f.mode === 'single' ? !f.amount : !f.credit || !f.debit)) return null
  if (!f.desc) {
    const choices = s.descriptionColumn.candidates.filter(h => compatible(h, 'desc'))
    if (choices.length < 2 || choices.length > 4) return null
    const row = csv.rows.find(r => choices.every(h => r.cells[csv.headers.indexOf(h)])) ?? csv.rows[0]
    if (!row) return null
    return { key: 'desc', title: 'Qual texto deve aparecer na descrição?', tip: 'A escolha vale para todo o extrato.',
      options: choices.map(h => [h, row.cells[csv.headers.indexOf(h)] || 'Sem texto', 'Coluna “' + h + '”']) }
  }
  if (!f.format) {
    const index = csv.headers.indexOf(f.date)
    const v = csv.rows.slice(0, 30).map(r => r.cells[index]).find(a => /^\d\d\/\d\d\/\d{4}$/.test(a) && a.slice(0, 2) !== a.slice(3, 5))
    const formats = s.dateFormat.candidates
    if (!v || f.date !== s.dateColumn.suggested || !formats.includes('dd/MM/yyyy') || !formats.includes('MM/dd/yyyy')) return null
    const [d, m, y] = v.split('/')
    return { key: 'format', title: 'Como ler ' + v + '?', tip: 'O arquivo permite duas leituras. Escolha a que seu banco usa.',
      options: [['dd/MM/yyyy', dayMonth(d, m, y), 'Dia primeiro'], ['MM/dd/yyyy', dayMonth(m, d, y), 'Mês primeiro']] }
  }
  if (!f.decimal) {
    if (!s.decimalSeparator.candidates.length) return null
    return { key: 'decimal', title: 'Como o banco separa os centavos?', tip: '',
      options: [[',', 'Com vírgula', '12,34'], ['.', 'Com ponto', '12.34']] }
  }
  if (f.mode === 'single' && !f.sign) {
    const i = csv.headers.indexOf(f.amount)
    const row = csv.rows.find(r => r.cells[i]?.includes('-')) ?? csv.rows.find(r => r.cells[i])
    if (!row) return null
    const value = row.cells[i], negative = value.includes('-')
    const desc = row.cells[csv.headers.indexOf(f.desc)] ?? ''
    return { key: 'sign', title: 'O valor ' + value + ' é uma entrada ou uma saída?',
      tip: (desc ? '“' + desc + '”. ' : '') + 'A mesma regra vale para os demais valores ' + (negative ? 'negativos.' : 'positivos.'),
      options: [[negative ? 'expense' : 'income', 'Saída', 'Dinheiro que saiu da conta'],
        [negative ? 'income' : 'expense', 'Entrada', 'Dinheiro que entrou na conta']] }
  }
  return null
}

export function explain(csv: CsvInspection, f: Fields, rows: GenericPreviewRow[]) {
  const mapped: { header: string; label: string; sample: string; direction?: 'in' | 'out'; suffix?: string }[] = []
  const date = rows[0].date.split('-')
  mapped.push({ header: f.date, label: 'Data', sample: Number(date[2]) + ' ' + months[Number(date[1]) - 1].slice(0, 3) + '. ' + date[0] })
  mapped.push({ header: f.desc, label: 'Descrição', sample: rows[0].description })
  for (const direction of ['in', 'out'] as const) {
    const input = direction === 'in'
    const row = rows.find(r => r.direction === direction)
    const single = f.mode === 'single'
    if (single && !row) continue
    mapped.push({
      header: single ? f.amount : input ? f.credit : f.debit, label: input ? 'Entrada' : 'Saída',
      suffix: single ? (input === (f.sign === 'expense') ? '(+)' : '(−)') : '',
      sample: row ? (input ? '+' : '−') + formatMoney(row.amountInUnits, 'BRL') : '—',
      direction: row ? direction : undefined,
    })
  }
  if (csv.sheetName) csv.headers.forEach((header,i) => {
    if (header === f.desc || header === f.who) return
    const sample = csv.rows.find(r => r.cells[i])?.cells[i] ?? '—'
    if (/^detalhes$/i.test(header)) mapped.push({ header, label: 'Complemento', sample })
    if (columnRole(header) === 'typeColumn') mapped.push({ header, label: 'Conferência', sample })
  })
  if (f.who) mapped.push({ header: f.who, label: 'Pessoa ou empresa', sample: rows.find(r => r.counterparty)?.counterparty || '—' })
  if (f.id) mapped.push({ header: f.id, label: 'ID bancário', sample: csv.rows[0]?.cells[csv.headers.indexOf(f.id)] || '—' })
  return { mapped, other: csv.headers.filter(h => !mapped.some(r => r.header === h)) }
}
