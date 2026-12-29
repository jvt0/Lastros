import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ImportedFile, Transaction } from '../../domain/types'
import { db } from '../db'
import { readClassifications, saveClassification } from './classification.repo'
import { deleteFile } from './files.repo'
import { clearAll, deleteTransactionsByFileId } from './transactions.repo'

function file(id: string): ImportedFile {
  return {
    id, name: id + '.csv', hash: id, scopeId: '', sourceType: 'inter', uploadedAt: '2026-01-01T12:00:00Z',
    rowCount: 1, validRowCount: 1, ignoredRowCount: 0,
  }
}

function row(id: string, fileId: string, name = 'mercado'): Transaction {
  return {
    id, fileId, source: 'inter', sourceRowId: 'row-2', fingerprint: id,
    date: '2026-01-01', dateTs: Date.UTC(2026, 0, 1), amountInUnits: 987,
    currency: 'BRL', precision: 2, direction: 'out', description: 'Compra',
    descriptionNormalized: 'compra', counterpartyNormalized: name,
  }
}

const person = { kind: 'counterparty', id: 'cp:mercado' } as const
const purchase = { kind: 'transaction', id: 'row:123' } as const
const defaults = { category: 'Alimentação', tags: ['Casa'] }
const exception = { category: null, tags: ['Viagem'], excludedTags: ['Casa'] }

describe('persistência das classificações', () => {
  beforeEach(async () => {
    await clearAll()
    await db.files.add(file('a'))
    await db.transactions.add(row(purchase.id, 'a'))
  })

  afterEach(() => vi.restoreAllMocks())

  it('reabre regras e exceções sem alterar o lançamento bancário', async () => {
    await saveClassification(person, defaults)
    await saveClassification(purchase, exception)
    db.close()
    await db.open()
    const saved = await readClassifications()
    expect(saved.counterparties.get(person.id)).toEqual(defaults)
    expect(saved.transactions.get(purchase.id)).toEqual(exception)
    expect(await db.transactions.toArray()).toEqual([row(purchase.id, 'a')])
  })

  it('salvar uma regra vazia restaura a herança e remove a chave da exceção', async () => {
    await saveClassification(person, defaults)
    await saveClassification(purchase, exception)
    await saveClassification(purchase, {}, exception)
    const saved = await readClassifications()
    expect(saved.transactions.size).toBe(0)
    expect(saved.counterparties.get(person.id)).toEqual(defaults)
    expect(await db.settings.count()).toBe(1)
  })

  it('serializa criações concorrentes e aceita intenções equivalentes após normalização', async () => {
    const edits = [{ category: 'Casa' }, { tags: ['Viagem'] }]
    const results = await Promise.allSettled(edits.map(rule => saveClassification(purchase, rule)))
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(r => r.status === 'rejected')?.reason.message).toContain('outra aba')
    const winner = edits[results.findIndex(r => r.status === 'fulfilled')]
    expect((await readClassifications()).transactions.get(purchase.id)).toEqual(winner)
    await saveClassification(purchase, winner.category ? { category: ' Casa ' } : { tags: [' Viagem '] })
    expect((await readClassifications()).transactions.get(purchase.id)).toEqual(winner)
  })

  it('recusa alvos ausentes e agrupamentos por descrição sem criar regras', async () => {
    await db.transactions.add(row('sem-nome', 'a', ''))
    await expect(saveClassification({ kind: 'counterparty', id: 'desc:compra' }, defaults)).rejects.toThrow()
    await expect(saveClassification({ kind: 'counterparty', id: 'cp:ausente' }, defaults)).rejects.toThrow()
    await expect(saveClassification({ kind: 'transaction', id: 'ausente' }, defaults)).rejects.toThrow()
    expect(await db.settings.count()).toBe(0)
  })

  it('permite apenas ajustes individuais para marcadores de contraparte desconhecida', async () => {
    await db.transactions.add(row('incerto', 'a', 'nao identificado'))
    await expect(saveClassification({ kind: 'counterparty', id: 'cp:nao identificado' }, defaults))
      .rejects.toThrow('Contraparte não identificada')
    await saveClassification({ kind: 'transaction', id: 'incerto' }, defaults)
    expect((await readClassifications()).transactions.get('incerto')).toEqual(defaults)
  })

  it('rejeita exceções em regras da contraparte e mantém o valor anterior', async () => {
    await saveClassification(person, defaults)
    await expect(saveClassification(person, { category: null })).rejects.toThrow()
    await expect(saveClassification(person, { excludedTags: ['Casa'] })).rejects.toThrow()
    expect((await readClassifications()).counterparties.get(person.id)).toEqual(defaults)
  })

  it('remove só as exceções órfãs e preserva o grupo até excluir seu último extrato', async () => {
    const other = { kind: 'transaction', id: 'row:1234' } as const
    const preference = { key: 'ui:theme', value: 'dark' }
    await db.settings.put(preference)
    await db.files.add(file('b'))
    await db.transactions.add(row(other.id, 'b'))
    await saveClassification(person, defaults)
    await saveClassification(purchase, exception)
    await saveClassification(other, { category: 'Lazer' })
    await deleteFile('a')
    const saved = await readClassifications()
    expect(saved.transactions).toEqual(new Map([[other.id, { category: 'Lazer' }]]))
    expect(saved.counterparties).toEqual(new Map([[person.id, defaults]]))
    await deleteFile('b')
    expect(await db.settings.toArray()).toEqual([preference])
    await expect(saveClassification(person, defaults)).rejects.toThrow()
  })

  it('também limpa regras ao remover os lançamentos diretamente pelo repositório', async () => {
    await saveClassification(person, defaults)
    await saveClassification(purchase, exception)
    await deleteTransactionsByFileId('a')
    expect(await db.settings.count()).toBe(0)
    expect(await db.files.get('a')).toEqual(file('a'))
  })

  it('reverte a remoção do extrato se a limpeza das classificações falhar', async () => {
    await saveClassification(person, defaults)
    vi.spyOn(db.settings, 'bulkDelete').mockRejectedValueOnce(new Error('Falha sintética'))
    await expect(deleteFile('a')).rejects.toThrow('Falha sintética')
    expect(await db.files.get('a')).toEqual(file('a'))
    expect(await db.transactions.get(purchase.id)).toEqual(row(purchase.id, 'a'))
    expect((await readClassifications()).counterparties.get(person.id)).toEqual(defaults)
  })

  it('mantém separadas duas contrapartes com nomes parecidos em gravações concorrentes', async () => {
    const nearby = { kind: 'counterparty', id: 'cp:mercado sul' } as const
    await db.files.add(file('b'))
    await db.transactions.add(row('sul', 'b', 'mercado sul'))
    await Promise.all([
      saveClassification(person, defaults),
      saveClassification(nearby, { category: 'Trabalho' }),
    ])
    expect((await readClassifications()).counterparties.size).toBe(2)
    await deleteFile('a')
    expect((await readClassifications()).counterparties).toEqual(
      new Map([[nearby.id, { category: 'Trabalho' }]]),
    )
  })

  it('remove todas as regras junto da base', async () => {
    await saveClassification(person, defaults)
    await saveClassification(purchase, exception)
    await clearAll()
    expect(await db.settings.count()).toBe(0)
  })
})
