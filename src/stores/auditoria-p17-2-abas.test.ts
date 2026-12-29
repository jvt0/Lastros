import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../db/db'
import { createAccount, createInstitution, renameAccount } from '../db/repositories/accounts.repo'
import { clearAll } from '../db/repositories/transactions.repo'
import { readClassifications } from '../db/repositories/classification.repo'
import { runImportPipeline } from '../pipeline/import.pipeline'
import { parseGenericCsv } from '../importers/generic.parser'
import { identifiedHeader, identifiedTemplate } from '../importers/generic.fixtures'
import { fileHash } from '../utils/fileHash'
import { createFinanceStore, financeStore } from './financeStore.svelte'

async function openTab() {
  const tab = createFinanceStore()
  await vi.waitFor(() => expect(tab.initialLoading).toBe(false))
  expect(tab.dataError).toBeNull()
  return tab
}

async function twoAccounts() {
  const bank = await createInstitution('Banco', null)
  const a = await createAccount(bank.id, 'Pessoal', null)
  const b = await createAccount(bank.id, 'Família', null)
  const csv = identifiedHeader + '\n01/07/2024;Compra;-120,00;Loja;003'
  for (const [id, account] of [['extrato-a', a], ['extrato-b', b]] as const) {
    await runImportPipeline({
      file: { id, name: 'extrato.csv', sourceType: 'generic', scopeId: account.id,
        hash: await fileHash(csv), uploadedAt: '2024-08-01T00:00:00.000Z' },
      transactions: parseGenericCsv(csv, { ...identifiedTemplate, trustedBankId: undefined }),
    })
  }
  return { a, b }
}

beforeEach(async () => {
  await vi.waitFor(() => expect(financeStore.initialLoading).toBe(false))
  await clearAll()
})

describe('P17.2 | Exclusão guiada pelo nome da conta exibido ao usuário', () => {
  it('não apaga o extrato da conta errada após troca de nomes em outra aba', async () => {
    const { a, b } = await twoAccounts()
    const old = await openTab()
    const selected = old.arquivos.find(f => f.meta.includes('Pessoal'))!
    expect(selected.id).toBe('extrato-a')
    await renameAccount(a.id, 'Família', null)
    await renameAccount(b.id, 'Pessoal', null)
    const current = await openTab()
    expect(current.arquivos.find(f => f.meta.includes('Pessoal'))?.id).toBe('extrato-b')
    const removed = await old.removeFile(selected.id)
    expect.soft(removed).toBe(false)
    expect.soft(await db.files.count()).toBe(2)
    expect.soft(await db.transactions.count()).toBe(2)
    expect.soft((await db.files.get('extrato-a'))?.scopeId).toBe(a.id)
    expect.soft((await db.files.get('extrato-b'))?.scopeId).toBe(b.id)
  })

  it('permite excluir um extrato cuja conta continua igual após renomear apenas a outra', async () => {
    const { b } = await twoAccounts()
    const old = await openTab()
    await renameAccount(b.id, 'Reserva', null)
    expect(await old.removeFile('extrato-a')).toBe(true)
    expect(await db.files.count()).toBe(1)
    expect(old.arquivos[0].meta).toContain('Reserva')
  })

  it('bloqueia limpeza total se uma conta mudou e permite após recarregar', async () => {
    const { a } = await twoAccounts()
    const old = await openTab()
    await renameAccount(a.id, 'Reserva', null)
    expect(await old.clearAll()).toBe(false)
    expect(await db.files.count()).toBe(2)
    expect(await (await openTab()).clearAll()).toBe(true)
    expect(await db.files.count()).toBe(0)
    expect(await db.accounts.count()).toBe(0)
  })
})

describe('Concorrência de classificações | mesmas transações em duas abas', () => {
  it.each(['transaction', 'counterparty'] as const)('um rascunho antigo não deve apagar a categoria recém-salva (%s)', async kind => {
    const a = await openTab()
    const csv = 'Data,Valor,Identificador,Descrição\n01/07/2024,-120.00,003,Pix enviado - Loja'
    await a.processUpload([new File([csv], 'nu.csv')] as unknown as FileList)
    const target = { kind, id: kind === 'transaction' ? a.transactions[0].id : 'cp:loja' }
    const b = await openTab()
    const old = b.classificationDraft(target).rule
    await a.updateClassification(target, { category: 'Alimentação' })
    // A aba B alterou só as etiquetas. É válido rejeitar a alteração ou conciliá-la.
    await b.updateClassification(target, { ...old, tags: ['Férias'] }).catch(() => undefined)
    const rules = await readClassifications()
    const saved = (kind === 'transaction' ? rules.transactions : rules.counterparties).get(target.id)
    expect(saved?.category).toBe('Alimentação')
  })
})

it('permite edições independentes para alvos diferentes em duas abas', async () => {
  const a = await openTab()
  const csv = 'Data,Valor,Identificador,Descrição\n01/07/2024,-120.00,003,Loja\n02/07/2024,-30.00,004,Feira'
  await a.processUpload([new File([csv], 'nu.csv')] as unknown as FileList)
  const b = await openTab()
  const x = a.transactions[0].id
  const y = a.transactions[1].id
  await a.updateClassification({ kind: 'transaction', id: x }, { category: 'Alimentação' })
  await b.updateClassification({ kind: 'transaction', id: y }, { tags: ['Férias'] })
  const { transactions } = await readClassifications()
  expect(transactions.get(x)).toEqual({ category: 'Alimentação' })
  expect(transactions.get(y)).toEqual({ tags: ['Férias'] })
})
