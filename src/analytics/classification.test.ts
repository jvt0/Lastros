import { describe, expect, it } from 'vitest'
import type { Transaction } from '../domain/types'
import { classificationGroup, classifyTransaction, draftTags, emptyClassifications, normalizeRule } from './classification'

const tx: Transaction = Object.freeze({
  id: 'a', fileId: 'f', source: 'nubank', date: '2026-10-01', dateTs: Date.UTC(2026, 9, 1),
  amountInUnits: 4520, currency: 'BRL', precision: 2, direction: 'out', description: 'Pix enviado - Café Modelo',
  descriptionNormalized: 'pix enviado cafe modelo', sourceRowId: '2', counterparty: 'Café Modelo',
  counterpartyNormalized: 'cafe modelo', fingerprint: 'fp1',
})

function fixture() {
  const index = emptyClassifications()
  index.counterparties.set('cp:cafe modelo', { category: 'Alimentação', tags: ['Casa', 'Centro'] })
  return index
}

describe('classificação de lançamentos', () => {
  it('aplica padrões a entradas e saídas sem alterar os dados bancários', () => {
    const rules = fixture()
    const inherited = { category: 'Alimentação', tags: ['Casa', 'Centro'] }
    expect(classifyTransaction(tx, rules)).toEqual({ ...tx, ...inherited })
    expect(classifyTransaction({ ...tx, direction: 'in', id: 'b' }, rules)).toMatchObject(inherited)
    expect(tx.category).toBeUndefined()
  })

  it('não herda de descrições, nomes brutos ou pessoas parecidas', () => {
    const index = fixture()
    for (const counterpartyNormalized of [undefined, '', ' ', 'cafe modelo sul']) {
      const row = { ...tx, counterpartyNormalized, descriptionNormalized: 'cafe modelo' }
      expect(classifyTransaction(row, index)).toEqual(row)
    }
    expect(classificationGroup({ ...tx, counterpartyNormalized: undefined })).toBeNull()
  })

  it('classifica individualmente até mesmo um lançamento sem contraparte', () => {
    const index = fixture()
    index.transactions.set(tx.id, { category: 'Transporte' })
    expect(classifyTransaction({ ...tx, counterpartyNormalized: undefined, counterparty: undefined }, index))
      .toMatchObject({ category: 'Transporte', tags: undefined })
  })

  it('mantém exceções individuais ao mudar o padrão e permite voltar a herdar', () => {
    const rules = fixture()
    rules.transactions.set(tx.id, { category: null, excludedTags: ['CASA'], tags: ['Trabalho', 'centro'] })
    expect(classifyTransaction(tx, rules)).toMatchObject({ category: undefined, tags: ['Centro', 'Trabalho'] })
    rules.counterparties.set('cp:cafe modelo', { category: 'Lazer', tags: ['Casa', 'Sábado'] })
    expect(classifyTransaction(tx, rules)).toMatchObject({ category: undefined, tags: ['Sábado', 'Trabalho', 'centro'] })
    rules.transactions.delete(tx.id)
    expect(classifyTransaction(tx, rules)).toMatchObject({ category: 'Lazer', tags: ['Casa', 'Sábado'] })
  })

  it('mantém a categoria individual quando o padrão é retirado', () => {
    const rules = fixture()
    rules.transactions.set(tx.id, { category: 'Lazer' })
    expect(classifyTransaction(tx, rules).tags).toEqual(['Casa', 'Centro'])
    rules.counterparties.clear()
    expect(classifyTransaction(tx, rules)).toMatchObject({ category: 'Lazer', tags: undefined })
  })

  it('reaplica uma etiqueta anteriormente excluída mesmo após sair do padrão', () => {
    const draft = draftTags(' Café, CAFÉ ', ['café', 'Casa'])
    expect(normalizeRule(draft)).toEqual({ tags: ['Café'], excludedTags: ['Casa'] })
  })

  it('normaliza espaços, caixa e acentos compostos preservando o primeiro texto', () => {
    expect(normalizeRule({ category: '  Vida   pessoal ', tags: [' Café ', 'cafe\u0301', ' ', 'Casa', 'CASA'] }))
      .toEqual({ category: 'Vida pessoal', tags: ['Café', 'Casa'] })
    expect(normalizeRule({ category: '', tags: [''], excludedTags: [] })).toEqual({})
    expect(normalizeRule({ category: null })).toEqual({ category: null })
  })

  it.each([
    { category: ' SEM CATEGORIA ' },
    { category: 'x'.repeat(41) },
    { tags: ['x'.repeat(33)] },
    { tags: ['x,y'] },
    { tags: ['Casa'], excludedTags: [' casa '] },
  ])('rejeita configuração inválida %j', rule => {
    expect(() => normalizeRule(rule)).toThrow()
  })
})
