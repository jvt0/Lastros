// Regressões funcionais. Salvar em src/importers/ e executar com Vitest.
import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '../db/db'
import { createInstitution, createAccount } from '../db/repositories/accounts.repo'
import { clearAll } from '../db/repositories/transactions.repo'
import { runImportPipeline } from '../pipeline/import.pipeline'
import { fileHash } from '../utils/fileHash'
import { identifiedHeader, identifiedTemplate } from './generic.fixtures'
import { parseGenericCsv } from './generic.parser'
import { parseNubankCsv } from './nubank.parser'
import { indexFileScopes } from '../domain/scope'
import { detectPossibleRecurringCharges } from '../analytics/recurringCharges'

const generic = [identifiedHeader, '01/02/2026;Loja;-50,00;Loja;'].join('\n')
const read = async () => detectPossibleRecurringCharges(
  await db.transactions.toArray(), indexFileScopes(await db.files.toArray()),
)

describe('P17.2 | Séries nativas diante de dados genéricos', () => {
  beforeEach(async () => { await clearAll() })

  it.each([false, true])('não oculta uma série do Nubank, conta genérica confirmada = %s', async confirmed => {
    await importNubank(['01', '02', '03'])
    expect((await read()).totalMonthlyUnits).toBe(5000n)
    await importGeneric(confirmed)
    expect((await read()).totalMonthlyUnits).toBe(5000n)
  })

  it.each([false, true])('não completa uma série incompleta do Nubank, conta genérica confirmada = %s', async confirmed => {
    await importNubank(['01', '03'])
    expect((await read()).charges).toHaveLength(0)
    await importGeneric(confirmed)
    expect((await read()).charges).toHaveLength(0)
  })
})

async function importNubank(months: string[]) {
  const csv = ['Data,Valor,Identificador,Descrição',
    ...months.map(m => '01/' + m + '/2026,-50.00,id-' + m + ',Loja')].join('\n')
  await runImportPipeline({
    file: { id: 'nu', name: 'nu.csv', sourceType: 'nubank', hash: await fileHash(csv), uploadedAt: '2026-04-01T00:00:00.000Z' },
    options: { dateFormat: 'dd/MM/yyyy' }, transactions: parseNubankCsv(csv),
  })
}

async function importGeneric(confirmed: boolean) {
  const scopeId = confirmed
    ? (await createAccount((await createInstitution('Banco', null)).id, 'Conta', null)).id
    : undefined
  await runImportPipeline({
    file: { id: 'g', name: 'gen.csv', scopeId, sourceType: 'generic', hash: await fileHash(generic), uploadedAt: '2026-04-01T00:00:00.000Z' },
    transactions: parseGenericCsv(generic, { ...identifiedTemplate, trustedBankId: undefined }),
  })
}

it('mantém uma série legítima inteiramente genérica sem conta confirmada', async () => {
  await clearAll()
  const csv = [identifiedHeader, ...['01', '02', '03'].map(m => '01/' + m + '/2026;Loja;-50,00;Loja;')].join('\n')
  await runImportPipeline({
    file: { id: 'sem-conta', name: 'gen.csv', sourceType: 'generic', hash: await fileHash(csv), uploadedAt: '2026-04-01T00:00:00.000Z' },
    transactions: parseGenericCsv(csv, { ...identifiedTemplate, trustedBankId: undefined }),
  })
  expect((await read()).totalMonthlyUnits).toBe(5000n)
})
