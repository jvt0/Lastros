import type { DecimalSeparator, ImportDateFormat, ImportTemplate } from '../domain/types'
import { amountReader, parseMappedAmount } from './csv.amount'
import { trustedId } from '../normalization/bankId'
import { normalizeTransactionDate } from '../normalization/date'
import type { CsvEncoding } from '../utils/encoding'
import { columnRole, isAggregateRowMarker, isBalanceColumn, monetaryColumnIssue, type ColumnRole } from './csv.columns'
import { delimiters, type CsvInspection, type CsvIssue } from './csv.inspection'
import { identifyFormat } from './detector'

export { parseMappedAmount } from './csv.amount'

/** Configuração transitória. Não gravar na tabela templates. */
export type GenericImportTemplate = Omit<ImportTemplate, 'id' | 'name'> & {
  bankName: string
  encoding?: CsvEncoding
  thousandsSeparator: DecimalSeparator | null
  /** Somente após confirmar unicidade e estabilidade por conta, inclusive entre extratos. */
  trustedBankId?: { column: string; institutionId: string; accountId: string }
}

const dateFormats: ImportDateFormat[] = ['dd/MM/yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd']
const decimals: DecimalSeparator[] = [',', '.']

export { trustedId }

export function validateGenericTemplate(t: Partial<GenericImportTemplate>, csv?: CsvInspection): CsvIssue[] {
  const errors: CsvIssue[] = []
  function config(message: string, column?: string) {
    errors.push({ code: 'config', message, column, line: csv?.headerRowIndex === undefined ? undefined : csv.headerRowIndex + 1 })
  }
  const present = (v: unknown): v is string => typeof v === 'string' && !!v.trim()
  if (!present(t.bankName)) config('Informe a instituição de origem.')
  if (!t.delimiter || !delimiters.includes(t.delimiter) ||
      t.headerRowIndex === undefined || !Number.isSafeInteger(t.headerRowIndex) || t.headerRowIndex < 0 ||
      (t.encoding !== undefined && t.encoding !== 'utf-8' && t.encoding !== 'windows-1252')) {
    config('Verifique o delimitador, o cabeçalho e a codificação.')
  }
  if (!t.dateFormat || !dateFormats.includes(t.dateFormat)) config('Confirme o formato da data.')
  if (!t.decimalSeparator || !decimals.includes(t.decimalSeparator) ||
      !(t.thousandsSeparator === null || (t.thousandsSeparator && decimals.includes(t.thousandsSeparator))) ||
      t.thousandsSeparator === t.decimalSeparator) {
    config('Confirme separadores distintos ou desative o separador de milhar.')
  }
  if (typeof t.negativeMeansOutflow !== 'boolean') config('Confirme a convenção de sinais.')
  if (!present(t.dateColumn) || !present(t.descriptionColumn)) config('Mapeie data e descrição.')
  if (t.amountColumn !== undefined) {
    if (t.creditColumn !== undefined || t.debitColumn !== undefined) config('Escolha valor único ou crédito e débito.')
  } else {
    if (!present(t.creditColumn) || !present(t.debitColumn)) config('Mapeie o valor ou ambas as colunas de crédito e débito.')
    if (t.negativeMeansOutflow === false) config('A inversão de sinais só se aplica a valor único.')
  }

  const id = t.trustedBankId
  if (id !== undefined && (!present(id?.column) || !present(id?.institutionId) || !present(id?.accountId) ||
      !trustedId(id.institutionId) || !trustedId(id.accountId))) {
    config('O identificador confiável exige coluna, instituição e conta estáveis.')
  }

  const used = new Set<string>()
  for (const column of [t.dateColumn, t.descriptionColumn, t.amountColumn, t.creditColumn, t.debitColumn,
    t.counterpartyColumn, id?.column]) {
    if (column === undefined) continue
    if (!present(column) || (csv && !csv.headers.includes(column))) config('Coluna vazia ou ausente no CSV.', column)
    else if (used.has(column)) config('Coluna utilizada mais de uma vez.', column)
    else if ([t.amountColumn, t.creditColumn, t.debitColumn].includes(column)) {
      const issue = monetaryColumnIssue(column)
      const role = columnRole(column)
      if (issue) config(issue, column)
      else if ((role === 'amountColumn' || role === 'creditColumn' || role === 'debitColumn') && t[role] !== column) {
        config('Mapeamento incompatível com a direção indicada no cabeçalho.', column)
      }
    } else if (isBalanceColumn(column)) config('Uma coluna de saldo ou total não pode representar um lançamento.', column)
    used.add(column)
  }
  if (csv) {
    if (csv.delimiter !== t.delimiter || csv.headerRowIndex !== t.headerRowIndex || csv.encoding !== (t.encoding ?? 'utf-8')) {
      config('A configuração de leitura diverge da inspeção.')
    }
    const detection = identifyFormat(csv)
    if (detection.suspectedNative || detection.sourceType === 'inter' || detection.sourceType === 'nubank') {
      errors.push({ code: 'native', line: (csv.headerRowIndex ?? 0) + 1,
        message: 'Possível extrato nativo. Confira o cabeçalho e use o importador correspondente.' })
    }
  }
  return errors
}

function compatibleDates(samples: string[]) {
  return dateFormats.filter(format => samples.every(value => {
    try {
      normalizeTransactionDate(value, format)
      return true
    } catch {
      return false
    }
  }))
}

function compatibleDecimals(samples: string[]) {
  return decimals.filter(decimal => samples.every(value => {
    try {
      parseMappedAmount(value, decimal, decimal === ',' ? '.' : ',')
      return true
    } catch {
      return false
    }
  }))
}

function suggestion<T>(candidates: T[], pending = false) {
  return { candidates, suggested: !pending && candidates.length === 1 ? candidates[0] : undefined }
}

/** Uma amostra nunca confirma a convenção de sinais nem a confiabilidade de uma identidade. */
export function suggestMapping(csv: CsvInspection) {
  const sample = csv.rows.slice(0, 30)
  const columns = csv.headers.map((header, index) => ({
    header, role: columnRole(header), values: sample.map(row => row.cells[index]).filter(Boolean),
  })).filter(c => !isBalanceColumn(c.header))
  const named = (role: ColumnRole) => columns.filter(c => c.role === role)
  const other = columns.filter(c => !c.role && c.values.length)
  const dates = named('dateColumn')
  if (!dates.length) dates.push(...other.filter(c => compatibleDates(c.values).length))
  const usable = (c: typeof columns[number]) => !monetaryColumnIssue(c.header)
  const credits = named('creditColumn').filter(usable)
  const debits = named('debitColumn').filter(usable)
  const split = credits.length > 0 || debits.length > 0
  const amounts = named('amountColumn').filter(usable)
  if (!amounts.length && !split) amounts.push(...other.filter(c => usable(c) && compatibleDecimals(c.values).length))
  const descriptions = named('descriptionColumn')
  if (!descriptions.length) descriptions.push(...other.filter(c =>
    !dates.includes(c) && !amounts.includes(c) && c.values.every(value => /\p{L}/u.test(value))))

  const conflict = split && amounts.length > 0
  const dateValues = dates.length === 1 ? dates[0].values : []
  const values = !conflict && amounts.length === 1 ? amounts[0].values :
    !amounts.length && credits.length === 1 && debits.length === 1 ? [...credits[0].values, ...debits[0].values] : []
  const separators = compatibleDecimals(values)
  // Uma sugestão não pode contornar a conferência de moeda e direção da prévia.
  let pending = conflict || !values.length || !separators.length || !!csv.errors.length ||
    sample.some(row => row.cells.some((v, i) => isAggregateRowMarker(v, csv.headers[i])))
  let mappingIssue: CsvIssue | undefined
  if (!pending) {
    const read = amountReader(csv.headers, {
      amountColumn: amounts[0]?.header, creditColumn: credits[0]?.header, debitColumn: debits[0]?.header,
      decimalSeparator: separators[0], thousandsSeparator: separators[0] === ',' ? '.' : ',', negativeMeansOutflow: true,
    })
    for (const row of sample) {
      read(column => row.cells[csv.headers.indexOf(column)], (code, message, column) => {
        pending = true
        if (code === 'currency' || code === 'direction') {
          mappingIssue ??= { code, message, column, line: row.line, endLine: row.endLine }
        }
      })
      if (pending) break
    }
  }
  // Um único grupo de três dígitos pode representar precisão incompatível com BRL.
  const hasFraction = values.some(v => /[.,]\d{1,2}$/.test(v))
  const decimalSeparator = suggestion(separators, pending || !hasFraction)
  const thousands: DecimalSeparator = decimalSeparator.suggested === ',' ? '.' : ','
  const headers = (cols: typeof columns) => cols.map(c => c.header)
  return {
    mappingIssue,
    dateColumn: suggestion(headers(dates)),
    descriptionColumn: suggestion(headers(descriptions)),
    amountColumn: suggestion(headers(amounts), pending),
    creditColumn: suggestion(headers(credits), pending),
    debitColumn: suggestion(headers(debits), pending),
    counterpartyColumn: suggestion(headers(named('counterpartyColumn'))),
    idColumn: suggestion(headers(named('idColumn')), true),
    dateFormat: suggestion(compatibleDates(dateValues)),
    decimalSeparator,
    thousandsSeparator: decimalSeparator.suggested && values.some(v => v.includes(thousands)) ? thousands : undefined,
  }
}
