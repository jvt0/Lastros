import { describe, expect, it } from 'vitest'
import { buildCategorySummary } from './categorySummary'
import { filterTransactionsByPeriod, resolvePeriodRange } from './period'

const expense = { direction: 'out', amountInUnits: 300, category: 'Mercado' } as const

describe('saídas por categoria', () => {
  it('omite o resumo sem saídas categorizadas de terceiros', () => {
    expect(buildCategorySummary([])).toBeNull()
    expect(buildCategorySummary([
      { ...expense, category: undefined },
      { ...expense, category: ' ' },
      { ...expense, ownTransfer: true },
      { ...expense, direction: 'in' },
    ])).toBeNull()
  })

  it('conta cada saída uma vez e mantém o grupo sem categoria fora da disputa pela liderança', () => {
    const tagged = { ...expense, tags: ['Trabalho', 'Viagem'] }
    const summary = buildCategorySummary([
      tagged,
      { ...expense, category: ' MERCADO ', amountInUnits: 121 },
      { ...expense, category: 'Saúde' },
      { ...expense, category: undefined, amountInUnits: 880 },
      { ...expense, category: 'Saúde', ownTransfer: true },
      { ...expense, category: 'Saúde', direction: 'in' },
    ])

    expect(summary?.leader).toEqual({ category: 'Mercado', amountUnits: 421n })
    expect(summary?.rows).toEqual([
      { category: null, amountUnits: 880n },
      { category: 'Mercado', amountUnits: 421n },
      { category: 'Saúde', amountUnits: 300n },
    ])
  })

  it('desempata pelo nome e conserva centavos acima do limite de inteiros seguros', () => {
    const high = { ...expense, amountInUnits: Number.MAX_SAFE_INTEGER }
    const summary = buildCategorySummary([high, expense, { ...high, category: 'Casa' }, { ...expense, category: 'Casa' }])
    expect(summary?.leader).toEqual({ category: 'Casa', amountUnits: BigInt(Number.MAX_SAFE_INTEGER) + 300n })
  })

  it('recalcula a liderança apenas com os lançamentos do período ativo', () => {
    const rows = [
      { ...expense, date: '2026-03-31', amountInUnits: 900 },
      { ...expense, date: '2026-04-01', category: 'Transporte' },
    ]
    const range = resolvePeriodRange({ preset: 'custom', customStart: '2026-04-01', customEnd: '2026-04-30' })
    expect(buildCategorySummary(rows)?.leader.category).toBe('Mercado')
    expect(buildCategorySummary(filterTransactionsByPeriod(rows, range))?.leader.category).toBe('Transporte')
  })
})
