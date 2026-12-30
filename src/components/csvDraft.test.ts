import { describe, expect, it } from 'vitest'
import { inspectCsv } from '../importers/csv.inspection'
import { identifyFormat } from '../importers/detector'
import { suggestMapping } from '../importers/generic.mapping'
import { parseGenericCsv, previewGenericCsv } from '../importers/generic.parser'
import type { CsvEncoding } from '../utils/encoding'
import { compatible, draftTemplate, explain, initialFields, nextQuestion } from './csvDraft'

function draft(input: string | Uint8Array, encoding: CsvEncoding = 'utf-8') {
  const csv = inspectCsv(input, { encoding })
  const suggestions = suggestMapping(csv)
  const fields = initialFields(suggestions)
  const question = () => nextQuestion(csv, suggestions, fields)
  const config = (account = 'conta-1') => draftTemplate(csv, fields, 'banco', account)
  const preview = (account?: string) => previewGenericCsv(input, config(account).template!)
  return { csv, fields, question, config, preview }
}

describe('Identificação do extrato', () => {
  it.each([
    ['30/11/2026', 'dd/MM/yyyy', '2026-11-30'],
    ['11/30/2026', 'MM/dd/yyyy', '2026-11-30'],
    ['05/05/2026', 'dd/MM/yyyy', '2026-05-05'],
  ])('lê %s automaticamente quando só há uma interpretação', (raw, format, date) => {
    const { fields, question, preview } = draft(`Data;Descrição;Valor\n${raw};Pix;-5,75`)
    expect(fields.format).toBe(format)
    expect(question()?.key).toBe('sign')
    fields.sign = 'expense'
    expect(preview()).toMatchObject({ errors: [], rows: [expect.objectContaining({ date })] })
  })

  it('pergunta sobre a primeira data com duas leituras distintas, mesmo após a linha 30', () => {
    const rows = [...Array(31).fill('05/05/2026;Pix;-5,75'), '05/06/2026;Pix;-5,75']
    const { question } = draft(['Data;Descrição;Valor', ...rows].join('\n'))
    expect(question()).toMatchObject({ key: 'format', title: 'Como ler 05/06/2026?', options: [
      ['dd/MM/yyyy', '5 de junho de 2026', 'Dia primeiro'],
      ['MM/dd/yyyy', '6 de maio de 2026', 'Mês primeiro'],
    ] })
  })

  it('resolve a ambiguidade com uma data inequívoca após as primeiras 30 linhas', () => {
    const rows = [...Array(31).fill('05/06/2026;Pix;-5,75'), '11/30/2026;Pix;-5,75']
    const { fields, question, preview } = draft(['Data;Descrição;Valor', ...rows].join('\n'))
    expect(fields.format).toBe('MM/dd/yyyy')
    expect(question()?.key).toBe('sign')
    fields.sign = 'expense'
    const result = preview()
    expect(result.errors).toEqual([])
    expect(result.rows.map(row => row.date)).toEqual([...Array(31).fill('2026-05-06'), '2026-11-30'])
  })

  it.each([
    ['31/02/2026', 'Data inválida'],
    ['11/30/2026', 'Formato de data incompatível'],
  ])('bloqueia %s após uma data que exige dia primeiro', (raw, message) => {
    const input = `Data;Descrição;Valor\n30/11/2026;Pix;-5,75\n${raw};Pix;-5,75`
    const { csv, fields, question, config } = draft(input)
    expect(suggestMapping(csv).dateFormat).toMatchObject({ candidates: [], issue: {
      code: 'date', line: 3, column: 'Data', message: expect.stringContaining(message),
    } })
    expect(fields.format).toBe('')
    expect(question()).toBeNull()
    expect(config().messages).toContainEqual(expect.stringContaining(message))
    for (const format of ['dd/MM/yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd'] as const) {
      Object.assign(fields, { sign: 'expense', format })
      expect(config().template).toBeNull()
    }
  })

  it('pergunta uma coisa por vez e só libera o mapeamento após resolver todas as ambiguidades', () => {
    const { fields, question, config, preview, csv } = draft(
      'Data;Histórico;Descrição;Valor\n05/08/2026;Compra;Padaria;100\n07/08/2026;Pix;Marina;-20')
    expect(config().template).toBeNull()
    expect(question()?.key).toBe('desc')
    expect(question()?.options.map(([header, sample]) => [header, sample]))
      .toEqual([['Histórico', 'Compra'], ['Descrição', 'Padaria']])
    fields.desc = 'Descrição'
    expect(question()?.key).toBe('format')
    expect(question()?.options.map(([, label]) => label)).toEqual(['5 de agosto de 2026', '8 de maio de 2026'])
    fields.format = 'MM/dd/yyyy'
    expect(question()?.key).toBe('decimal')
    fields.decimal = ','
    expect(question()).toMatchObject({ key: 'sign', title: expect.stringContaining('-20') })
    expect(config().template).toBeNull()
    fields.sign = 'expense'
    expect(question()).toBeNull()
    expect(config().messages).toEqual([])
    const { rows } = preview()
    expect(rows[0]).toMatchObject({ description: 'Padaria', date: '2026-05-08', direction: 'in' })
    expect(explain(csv, fields, rows).other).toEqual(['Histórico'])
    fields.format = ''
    expect(config().template).toBeNull()
    expect(question()?.key).toBe('format')
  })

  it('inverte toda a coluna ao marcar o valor negativo como entrada', () => {
    const { fields, question, preview, csv } = draft('Data;Descrição;Valor\n19/06/2026;Pix;54,25\n18/06/2026;Ajuste;-154,25')
    expect(question()?.options.map(([value, label]) => [value, label])).toEqual([['expense', 'Saída'], ['income', 'Entrada']])
    fields.sign = 'income'
    const { rows, totals } = preview()
    expect(totals).toMatchObject({ incomingUnits: 15425n, outgoingUnits: 5425n })
    expect(explain(csv, fields, rows).mapped.filter(m => m.direction).map(m => [m.direction, m.suffix]))
      .toEqual([['in', '(−)'], ['out', '(+)']])
  })

  it('apresenta as opções na ordem correta para uma amostra positiva', () => {
    const { fields, question, preview } = draft('Data;Descrição;Valor\n19/06/2026;Compra;5,75')
    expect(question()?.options.map(([value, label]) => [value, label])).toEqual([['income', 'Saída'], ['expense', 'Entrada']])
    fields.sign = 'income'
    expect(preview().totals.outgoingUnits).toBe(575n)
  })

  it('só usa o ID confirmado, limitado ao banco e à conta escolhidos', () => {
    const { fields, config, preview } = draft('Data;Descrição;Valor;ID\n19/06/2026;Loja;-5,75;001')
    fields.sign = 'expense'
    expect(config().template?.trustedBankId).toBeUndefined()
    fields.id = 'ID'
    expect(config().template).toBeNull()
    expect(config().messages.join(' ')).toContain('ID bancário')
    fields.trusted = true
    expect(preview('').errors.length).toBeGreaterThan(0)
    for (const account of ['conta-1', 'conta-2']) {
      expect(JSON.parse(preview(account).rows[0].bankTransactionId!)).toEqual(['generic:v1', 'banco', account, '001'])
    }
    fields.id = ''
    expect(preview().rows[0].bankTransactionId).toBeUndefined()
  })

  it('protege colunas de identificação, saldo, escala e direção', () => {
    for (const header of ['Saldo', 'Subtotal', 'Nº Conta', 'CPF', 'Documento', 'ID', 'Moeda', 'Valor em centavos', 'Crédito']) {
      expect(compatible(header, 'amount'), header).toBe(false)
    }
    expect(compatible('Crédito', 'debit')).toBe(false)
    expect(compatible('Saldo', 'id')).toBe(false)
    expect(compatible('Data', 'desc')).toBe(false)
    expect(draft('Data;Histórico;Documento\n19/06/2026;Pix;100').fields.amount).toBe('')
  })

  it('permite escolher manualmente as colunas de entrada e saída e desconsidera campos inativos', () => {
    const { fields, config, preview, question } = draft(
      'Data;Histórico;Recebimentos;Pagamentos\n19/06/2026;Oficina;;245,00\n18/06/2026;Pix;410,00;')
    expect(config().template).toBeNull()
    expect(question()).toBeNull()
    expect(compatible('Recebimentos', 'credit')).toBe(true)
    expect(compatible('Pagamentos', 'debit')).toBe(true)
    Object.assign(fields, { mode: 'split', credit: 'Recebimentos', debit: 'Pagamentos', decimal: ',', amount: 'Pagamentos' })
    expect(config().template?.amountColumn).toBeUndefined()
    expect(preview().totals).toMatchObject({ incomingUnits: 41000n, outgoingUnits: 24500n })
  })
})

const dates = {
  br: ['29/02/2024', '18/12/2026', '18/12/2026', '31/12/2026'],
  us: ['02/29/2024', '12/18/2026', '12/18/2026', '12/31/2026'],
  iso: ['2024-02-29', '2026-12-18', '2026-12-18', '2026-12-31'],
}
const expected = [
  ['2024-02-29', 123456, 'Transferência de "Ana", loja; 02', 'José'],
  ['2026-12-18', -10000, 'Pix para João', 'João'],
  ['2026-12-18', -10000, 'Pix para João', 'João'],
  ['2026-12-31', -1, 'Ajuste\nanual', 'Café'],
] as const

function* formats() {
  for (const sep of [';', ',', '\t'])
    for (const date of ['br', 'us', 'iso'] as const)
      for (const decimal of [',', '.'])
        for (const layout of ['single', 'split'])
          for (const lang of ['pt', 'en'])
            for (const enc of ['utf8', 'bom', 'windows-1252'])
              yield { sep, date, decimal, layout, lang, enc }
}

it.each([...formats()])('CSV $sep / $date / $decimal / $layout / $lang / $enc', ({ sep, date, decimal, layout, lang, enc }) => {
  const single = layout === 'single'
  const header = lang === 'pt'
    ? ['Data', 'Histórico', 'Favorecido', ...(single ? ['Valor'] : ['Crédito', 'Débito'])]
    : ['Transaction Date', 'Description', 'Payee', ...(single ? ['Amount'] : ['Credit', 'Debit'])]
  const values = decimal === ',' ? ['1.234,56', '100,00', '100,00', '0,01'] : ['1,234.56', '100.00', '100.00', '0.01']
  const rows = expected.map(([, , desc, who], i) => {
    const val = values[i]
    const amount = single ? [i ? '-' + val : val] : i ? [i === 1 ? '0' : '', val] : [val, '0']
    return [dates[date][i], desc, who, ...amount]
  })
  const quote = (s: string) => s.includes(sep) || /["\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
  const text = [header, ...rows].map(row => (lang === 'pt' ? row : [...row.slice(1), row[0]]).map(quote).join(sep)).join('\n')
  // Os caracteres usados estão na faixa compartilhada por Latin-1 e Windows-1252.
  const bytes = enc === 'windows-1252' ? Uint8Array.from(text, c => c.charCodeAt(0))
    : new TextEncoder().encode(enc === 'bom' ? '\uFEFF' + text.replace(/\n/g, '\r\n') : text)
  if (enc === 'windows-1252') expect(inspectCsv(bytes).errors[0]?.code).toBe('encoding')
  const { csv, fields, config, preview, question } = draft(bytes, enc === 'windows-1252' ? enc : 'utf-8')
  expect(identifyFormat(csv).sourceType).toBe('generic')
  expect(fields.mode).toBe(layout)
  if (single) {
    expect(question()?.key).toBe('sign')
    fields.sign = 'expense'
  }
  expect(config().messages).toEqual([])
  const result = preview()
  expect(result.errors).toEqual([])
  expect(result.totals).toEqual({ incomingUnits: 123456n, outgoingUnits: 20001n, incomingCount: 1, outgoingCount: 3 })
  expect(result.rows.map(r => [r.date, r.direction === 'in' ? r.amountInUnits : -r.amountInUnits,
    r.description.replace(/\r\n/g, '\n'), r.counterparty])).toEqual(expected)
  expect(parseGenericCsv(bytes, config().template!).map(r => [r.amount, r.direction])).toEqual([
    ['1234.56', 'in'], ['100.00', 'out'], ['100.00', 'out'], ['0.01', 'out'],
  ])
})
