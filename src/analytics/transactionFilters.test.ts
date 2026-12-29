import { describe, expect, it } from 'vitest'
import {
  amountPasteText, countActiveTransactionFilters, defaultTransactionFilters, editTransactionAmount, filterAndSortTransactions, formatAmountEdit,
  matchesClassification, matchesTransactionValue, normalizeTransactionAmount, parseTransactionAmount, resolveTransactionValueFilter,
  type TransactionFilters,
} from './transactionFilters'

describe('filtros ativos de Transações', () => {
  it.each([
    ['bank', 'Inter'],
    ['type', 'entrada'],
    ['account', 'sim'],
    ['search', 'Pix'],
    ['sort', 'val-desc'],
  ] as const)('desativa %s quando retorna ao padrão', (field, value) => {
    const defaults = defaultTransactionFilters()
    const changed = { ...defaults, [field]: value }
    expect(countActiveTransactionFilters(changed)).toBe(1)
    expect(countActiveTransactionFilters({ ...changed, [field]: defaults[field] })).toBe(0)
  })

  it('mantém ativos os outros filtros até a limpeza completa', () => {
    let filters: TransactionFilters = {
      ...defaultTransactionFilters(),
      bank: 'Inter', type: 'saida', account: 'nao', search: 'Pix', value: { mode: 'exact', cents: 1234 }, sort: 'date-asc',
    }
    expect(countActiveTransactionFilters(filters)).toBe(6)
    filters.value = null
    filters.search = ''
    expect(countActiveTransactionFilters(filters)).toBe(4)
    filters = defaultTransactionFilters()
    expect(countActiveTransactionFilters(filters)).toBe(0)
  })
})

describe('filtro de rótulos', () => {
  const row = { category: 'Alimentação', tags: ['Semana', 'Café da manhã'] }

  it('inclui todos os lançamentos por padrão e limpa as duas restrições', () => {
    const filters = defaultTransactionFilters()
    expect(matchesClassification({}, filters.classification)).toBe(true)
    expect(matchesClassification(row, filters.classification)).toBe(true)
    filters.classification.category = null
    filters.classification.tag = 'Semana'
    expect(defaultTransactionFilters().classification).toEqual({ category: '', tag: '' })
  })

  it.each([
    { category: null, tag: '' },
    { category: 'Transporte', tag: '' },
    { category: '', tag: 'Viagem' },
    { category: 'Transporte', tag: 'Viagem' },
  ])('conta %j como um filtro somado aos demais', classification => {
    const filters = { ...defaultTransactionFilters(), bank: 'Inter', classification }
    expect(countActiveTransactionFilters(filters)).toBe(2)
  })

  it('compara rótulos inteiros com a mesma normalização do cadastro', () => {
    expect(matchesClassification(row, { category: '  ALIMENTAÇÃO ', tag: '' })).toBe(true)
    expect(matchesClassification(row, { category: '', tag: 'Cafe\u0301  da MANHÃ' })).toBe(true)
    expect(matchesClassification(row, { category: '', tag: 'Café' })).toBe(false)
    expect(matchesClassification(row, { category: 'Alimenta', tag: '' })).toBe(false)
  })

  it('exige categoria e etiqueta no mesmo lançamento quando ambas estão ativas', () => {
    const filter = { category: 'Alimentação', tag: 'Semana' }
    expect(matchesClassification(row, filter)).toBe(true)
    expect(matchesClassification({ category: row.category }, filter)).toBe(false)
    expect(matchesClassification({ tags: row.tags }, filter)).toBe(false)
    expect(matchesClassification({ ...row, category: 'Lazer' }, filter)).toBe(false)
  })

  it('permite combinar Sem categoria com uma etiqueta', () => {
    expect(matchesClassification({}, { category: null, tag: '' })).toBe(true)
    const filter = { category: null, tag: 'Semana' }
    expect(matchesClassification({}, filter)).toBe(false)
    expect(matchesClassification({ tags: row.tags }, filter)).toBe(true)
    expect(matchesClassification(row, filter)).toBe(false)
  })
})

describe('valor em reais', () => {
  it.each([
    ['10', '10', 1000],
    ['1000', '1.000', 100000],
    ['12345,6', '12.345,6', 1234560],
    [',05', '0,05', 5],
    ['90.071.992.547.409,91', '90.071.992.547.409,91', Number.MAX_SAFE_INTEGER],
    ['0,00', '0,00', 0],
    ['', '', null],
  ] as const)('formata %j como %j e converte para centavos', (raw, value, cents) => {
    expect(formatAmountEdit(raw, raw.length)?.value).toBe(value)
    expect(parseTransactionAmount(value)).toBe(cents)
  })

  it('recusa excesso de casas decimais, separadores ambíguos e valores fora da faixa segura', () => {
    expect(formatAmountEdit('1,234', 5)).toBeNull()
    expect(formatAmountEdit('90.071.992.547.409,92', 21)).toBeNull()
    expect(parseTransactionAmount('1.23')).toBeNull()
    expect(parseTransactionAmount('1,234')).toBeNull()
    expect(parseTransactionAmount('90.071.992.547.409,92')).toBeNull()
  })

  it.each([
    ['12.34', '12.34', null],
    ['12,34', '12,34', 1234],
    ['1.234,56', '1.234,56', 123456],
    ['1234,56', '1.234,56', 123456],
    ['10', '10', 1000],
  ])('trata a digitação de %j sem silenciosamente apagar os pontos digitados', (keys, expected, cents) => {
    let current = ''
    let cursor = 0
    for (const key of keys) {
      const raw = current.slice(0, cursor) + key + current.slice(cursor)
      const edit = editTransactionAmount(raw, cursor + 1, cursor + 1, current, key)
      current = edit.value
      cursor = edit.start
    }
    expect(current).toBe(expected)
    expect(parseTransactionAmount(current)).toBe(cents)
    if (cents === null) expect(resolveTransactionValueFilter('minimum', current, '')).toBeUndefined()
  })

  it('preserva a edição de valores previamente formatados e permite corrigir um ponto inválido', () => {
    expect(editTransactionAmount('1.934,56', 3, 3, '1.234,56', '9'))
      .toEqual({ value: '1.934,56', start: 3, end: 3 })
    expect(editTransactionAmount('12,34', 3, 3, '12.34', ','))
      .toEqual({ value: '12,34', start: 3, end: 3 })
    expect(editTransactionAmount('1.234,.6', 7, 7, '1.234,56', '.').value).toBe('1.234,.6')
    expect(parseTransactionAmount('1.234,.6')).toBeNull()
  })

  it('mantém a posição lógica do cursor e da seleção ao reagrupar milhares', () => {
    expect(formatAmountEdit('12.9456,78', 4, 7)).toEqual({ value: '129.456,78', start: 3, end: 7 })
    expect(formatAmountEdit('1234', 2)).toEqual({ value: '1.234', start: 3, end: 3 })
  })

  it.each([
    [' R$ 1.234,56 ', '1234,56'],
    ['12,3', '12,3'],
    ['12,34', '12,34'],
    ['1.234,56', '1234,56'],
    ['1.234', '1234'],
    ['12.34', null],
    ['123,456', null],
    ['-12,34', null],
  ])('valida o valor colado %j', (raw, value) => {
    expect(amountPasteText(raw)).toBe(value)
  })

  it('normaliza valores positivos para duas casas sem preencher o campo vazio', () => {
    expect(normalizeTransactionAmount('10')).toBe('10,00')
    expect(normalizeTransactionAmount('12.345,6')).toBe('12.345,60')
    expect(normalizeTransactionAmount('0,05')).toBe('0,05')
    expect(normalizeTransactionAmount('0')).toBe('0')
    expect(normalizeTransactionAmount('')).toBe('')
  })
})

describe('restrição monetária de Transações', () => {
  const signedCents = [-1235, -1234, -1233, 0, 1233, 1234, 1235]

  it.each([
    ['minimum', '12,34', '', [-1235, -1234, 1234, 1235]],
    ['maximum', '12,34', '', [-1234, -1233, 0, 1233, 1234]],
    ['exact', '12,34', '', [-1234, 1234]],
    ['range', '12,33', '12,34', [-1234, -1233, 1233, 1234]],
    ['range', '12,34', '12,34', [-1234, 1234]],
    ['maximum', '0', '', [0]],
    ['exact', '0', '', [0]],
    ['range', '0', '0', [0]],
  ] as const)('aplica %s de %j a %j com limites inclusivos nas duas direções', (mode, amount, upper, expected) => {
    const filter = resolveTransactionValueFilter(mode, amount, upper)
    expect(filter).toBeTruthy()
    expect(signedCents.filter(value => filter && matchesTransactionValue(value, filter))).toEqual(expected)
    expect(countActiveTransactionFilters({ ...defaultTransactionFilters(), value: filter ?? null })).toBe(1)
  })

  it.each([
    ['range', '12,34', '12,33'],
    ['range', '12,34', ''],
    ['range', '', '0'],
    ['maximum', '', ''],
    ['exact', '', ''],
    ['minimum', '12.34', ''],
    ['exact', '90.071.992.547.409,92', ''],
  ] as const)('recusa %s com valores inválidos ou incompletos %j e %j', (mode, amount, upper) => {
    expect(resolveTransactionValueFilter(mode, amount, upper)).toBeUndefined()
  })

  it.each(['', '0', '0,00'])('trata mínimo %j como limpeza da restrição', amount => {
    expect(resolveTransactionValueFilter('minimum', amount, '')).toBeNull()
    expect(defaultTransactionFilters().value).toBeNull()
  })

  it('compara valores altos sem perder centavos', () => {
    const filter = resolveTransactionValueFilter('exact', '90.071.992.547.409,91', '')
    expect(filter).toEqual({ mode: 'exact', cents: Number.MAX_SAFE_INTEGER })
    if (!filter) throw new Error('Filtro inválido')
    expect(matchesTransactionValue(-Number.MAX_SAFE_INTEGER, filter)).toBe(true)
    expect(matchesTransactionValue(Number.MAX_SAFE_INTEGER - 1, filter)).toBe(false)
  })
})

describe('período, valor e ordenação de Transações', () => {
  const start = { data: '2026-07-01', valorEmCentavos: -2_000 }
  const end = { data: '2026-07-03', valorEmCentavos: 1_500 }
  const lower = { data: '2026-07-02', valorEmCentavos: 900 }
  const before = { data: '2026-06-30', valorEmCentavos: 3_000 }
  const after = { data: '2026-07-04', valorEmCentavos: -4_000 }
  const rows = [start, lower, after, before, end]

  function filtered() {
    return {
      ...defaultTransactionFilters(),
      period: { preset: 'custom' as const, customStart: '2026-07-01', customEnd: '2026-07-03' },
      value: { mode: 'minimum' as const, cents: 1_000 },
    }
  }

  it.each([
    ['date-desc', [end, start]],
    ['date-asc', [start, end]],
    ['val-desc', [start, end]],
    ['val-asc', [end, start]],
  ] as const)('inclui os dois limites, aplica o valor absoluto e ordena por %s', (sort, expected) => {
    expect(filterAndSortTransactions(rows, { ...filtered(), sort })).toEqual(expected)
  })

  it.each([
    ['2026-07-04', '2026-07-01'],
    ['2026-07-01', ''],
    ['2026-06-31', '2026-07-01'],
  ])('recusa intervalos inválidos ou incompletos de %j a %j', (customStart, customEnd) => {
    const filters = { ...filtered(), period: { preset: 'custom' as const, customStart, customEnd } }
    expect(filterAndSortTransactions(rows, filters)).toEqual([])
  })

  it('aceita um único dia no intervalo personalizado', () => {
    const filters = { ...filtered(), period: { preset: 'custom' as const, customStart: start.data, customEnd: start.data } }
    expect(filterAndSortTransactions(rows, filters)).toEqual([start])
  })

  it('conta o período separadamente da ordenação e restaura a base após limpar', () => {
    const defaults = defaultTransactionFilters()
    expect(countActiveTransactionFilters({ ...defaults, period: filtered().period })).toBe(1)
    expect(countActiveTransactionFilters({ ...filtered(), sort: 'val-asc' })).toBe(3)
    expect(countActiveTransactionFilters(defaultTransactionFilters())).toBe(0)
    expect(filterAndSortTransactions(rows, defaultTransactionFilters())).toEqual([after, end, lower, start, before])
  })
})
