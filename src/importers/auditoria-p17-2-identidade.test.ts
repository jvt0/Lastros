// Somente dados fictícios. A compatibilidade de leitura de v1 é testada separadamente.
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../db/db'
import { createInstitution, createAccount } from '../db/repositories/accounts.repo'
import { clearAll } from '../db/repositories/transactions.repo'
import { readGeneration } from '../db/generation'
import type { Account } from '../domain/types'
import { runImportPipeline } from '../pipeline/import.pipeline'
import { fileHash } from '../utils/fileHash'
import { identifiedHeader, identifiedTemplate } from './generic.fixtures'
import { parseGenericCsv } from './generic.parser'
import { buildSummaryAnalytics } from '../analytics/summary'

const original = identifiedHeader + '\n20/05/2026;Pix enviado;-50,00;Loja;001'
const other = original.replace('Loja', 'Farmácia')

async function input(id: string, text: string, account?: Account, scopeId?: string) {
  const trustedBankId = account ? {
    column: 'ID', accountId: account.id, institutionId: account.institutionId,
  } : undefined
  return {
    file: { id, scopeId, sourceType: 'generic' as const, name: 'extrato.csv',
      hash: await fileHash(text), uploadedAt: '2026-12-01T00:00:00.000Z' },
    transactions: parseGenericCsv(text, { ...identifiedTemplate, trustedBankId }),
    expectedGeneration: await readGeneration(),
  }
}

beforeEach(async () => { await clearAll() })

describe('P17.2 | Novas gravações pelo pipeline', () => {
  it.each([false, true])('recusa nova identidade sem vínculo com conta local, catálogo existente = %s', async hasCatalog => {
    if (hasCatalog) await createAccount((await createInstitution('Banco', null)).id, 'Familiar', null)
    const stale = { id: 'A'.repeat(21), institutionId: 'I'.repeat(21), name: 'Conta inexistente' }
    const lot = await input('sem-conta', original, stale)
    await expect(runImportPipeline(lot)).rejects.toThrow()
    expect(await db.files.count()).toBe(0)
    expect(await db.transactions.count()).toBe(0)
  })

  it('não trata ID bancário simples como confiável em um novo CSV sem escopo', async () => {
    const lot = await input('sem-conta', original)
    lot.transactions[0].bankTransactionId = '001'
    await expect(runImportPipeline(lot)).rejects.toThrow()
    expect(await db.files.count()).toBe(0)
  })

  it('preserva duas compras sem ID e marca a coincidência quando não há conta', async () => {
    await runImportPipeline(await input('a', original))
    const second = await runImportPipeline(await input('b', other))
    expect(second).toMatchObject({ newCount: 1, possibleDuplicateCount: 1, duplicateCount: 0 })
    const rows = await db.transactions.toArray()
    expect(rows.every(tx => !tx.bankTransactionId)).toBe(true)
    expect(buildSummaryAnalytics(rows)).toMatchObject({ totalCount: 2, outgoingUnits: 10000n })
  })

  it('mesmo ID em contas confirmadas distintas permanece independente após a reimportação', async () => {
    const bank = await createInstitution('Banco', null)
    const a = await createAccount(bank.id, 'Casa', null)
    const b = await createAccount(bank.id, 'Pessoal', null)
    await runImportPipeline(await input('a', original, a, a.id))
    await runImportPipeline(await input('b', other, b, b.id))
    const amended = original.replace('Pix enviado', 'Descrição revisada')
    const second = await runImportPipeline(await input('c', amended, a, a.id))
    expect(second).toMatchObject({ newCount: 0, duplicateCount: 1 })
    expect(buildSummaryAnalytics(await db.transactions.toArray()))
      .toMatchObject({ totalCount: 2, outgoingUnits: 10000n })
  })
})
