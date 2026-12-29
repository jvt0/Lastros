import { fileHash } from '../utils/fileHash'
import { beforeEach, describe, expect, it } from 'vitest'
import { independentTransactions } from '../analytics/independentTransactions'
import { buildSummaryAnalytics } from '../analytics/summary'
import { decodeBackup } from '../backup/format'
import legacy from '../backup/v1.fixture.json'
import { db } from '../db/db'
import { createAccount, createInstitution } from '../db/repositories/accounts.repo'
import { exportBackup, prepareRestore } from '../db/repositories/backup.repo'
import { saveClassification } from '../db/repositories/classification.repo'
import { clearAll } from '../db/repositories/transactions.repo'
import { buildBankFingerprint } from '../domain/fingerprint'
import type { GenericImportTemplate } from './generic.mapping'
import { runImportPipeline } from '../pipeline/import.pipeline'
import { parseGenericCsv, previewGenericCsv } from './generic.parser'
import { identifiedHeader, identifiedTemplate, signedTemplate, statement } from './generic.fixtures'

const purchase = '01/07/2024;Compra;-0,01;Loja ☕;003'
const original = identifiedHeader + '\n' + purchase
let registeredTemplate: GenericImportTemplate
const importFile = async (index: number, text: string, template = registeredTemplate) => runImportPipeline({
  file: {
    id: 'file-' + index, name: 'mesmo-nome.csv', hash: await fileHash(text),
    uploadedAt: '2024-08-01T00:00:00.000Z', sourceType: 'generic', scopeId: template.trustedBankId?.accountId,
  },
  transactions: parseGenericCsv(text, template),
})

describe('compatibilidade do CSV genérico com o pipeline existente', () => {
  beforeEach(async () => {
    await clearAll()
    const bank = await createInstitution(identifiedTemplate.bankName, null)
    const account = await createAccount(bank.id, 'Principal', null)
    registeredTemplate = {
      ...identifiedTemplate, trustedBankId: { column: 'ID', institutionId: bank.id, accountId: account.id },
    }
  })

  it('preserva a prévia inclusive com sinal invertido e limite inteiro, sem criar modelo', async () => {
    const text = statement('-90071992547409,91', '+1.234,56', '-0,01')
    const config = { ...signedTemplate, negativeMeansOutflow: false }
    const preview = previewGenericCsv(text, config)
    await importFile(1, text, config)
    const persisted = await db.transactions.toArray()
    expect(persisted).toHaveLength(preview.rows.length)
    for (const { sourceLine, endLine, raw, ...row } of preview.rows) {
      expect(persisted.find(tx => tx.sourceRowId === 'row-' + sourceLine)).toMatchObject({
        ...row, source: 'generic', raw: { linhaOriginal: raw, indexNoArquivo: String(sourceLine) },
      })
    }
    const { incomingUnits, outgoingUnits } = preview.totals
    expect(buildSummaryAnalytics(persisted)).toMatchObject({ incomingUnits, outgoingUnits })
    expect(await db.templates.count()).toBe(0)
  })

  it('mantém linhas legítimas idênticas e sobreposição quando o ID não é confiável', async () => {
    const untrusted = { ...identifiedTemplate, trustedBankId: undefined }
    expect(await importFile(1, original + '\n' + purchase, untrusted))
      .toMatchObject({ newCount: 2, possibleDuplicateCount: 2, duplicateCount: 0 })
    expect(await importFile(2, original + '\n02/07/2024;Pix;1,00;Outra;004', untrusted))
      .toMatchObject({ newCount: 2, possibleDuplicateCount: 1, duplicateCount: 0 })
    const transactions = await db.transactions.toArray()
    expect(transactions.every(tx => !tx.bankTransactionId && tx.fingerprint.startsWith('row:'))).toBe(true)
    expect(buildSummaryAnalytics(transactions).outgoingUnits).toBe(3n)
    expect(independentTransactions(transactions, tx => tx.description)).toHaveLength(2)
  })

  it('não transforma placeholders em identificadores válidos ao prefixar a origem', async () => {
    const ids = ['', '-', 'n/A', 'N/D', '—', 'sem id', 'null', '0000']
    const text = [identifiedHeader, ...ids.map(id => purchase.replace('003', id))].join('\n')
    const result = await importFile(1, text)
    expect(result).toMatchObject({ newCount: ids.length, possibleDuplicateCount: ids.length })
    expect((await db.transactions.toArray()).every(tx => tx.bankTransactionId === undefined)).toBe(true)
  })

  it('serializa identidades sem colisão mesmo com delimitadores nas chaves', () => {
    const scopes = [['A:B', 'C'], ['A', 'B:C'], ['A', 'C'], ['A', 'c']]
    const ids = scopes.map(([institutionId, accountId]) => {
      const [tx] = parseGenericCsv(original, {
        ...identifiedTemplate, bankName: 'Banco ' + institutionId,
        trustedBankId: { column: 'ID', institutionId, accountId },
      })
      return buildBankFingerprint('generic', tx.bankTransactionId!)
    })
    expect(new Set(ids).size).toBe(4)
    expect(ids).toContain(buildBankFingerprint('generic', '["generic:v1","A:B","C","003"]'))
  })

  it('separa as compras em quatro contas cadastradas de duas instituições', async () => {
    const bank = await createInstitution('Banco B', null)
    const scopes = [registeredTemplate.trustedBankId!]
    for (const name of ['B:C', 'C', 'c']) {
      const account = await createAccount(bank.id, name, null)
      scopes.push({ column: 'ID', institutionId: bank.id, accountId: account.id })
    }
    for (const [index, trustedBankId] of scopes.entries()) {
      const result = await importFile(index + 1, original, { ...identifiedTemplate, trustedBankId })
      expect(result).toMatchObject({ newCount: 1, duplicateCount: 0, possibleDuplicateCount: 0 })
    }
    const transactions = await db.transactions.toArray()
    expect(independentTransactions(transactions, tx => tx.description)).toHaveLength(4)
    expect(new Set(transactions.map(tx => tx.bankTransactionId)).size).toBe(4)
    for (const { institutionId, accountId } of scopes) {
      const bankId = JSON.stringify(['generic:v1', institutionId, accountId, '003'])
      expect(transactions.map(tx => tx.id)).toContain(buildBankFingerprint('generic', bankId))
    }
  })

  it('deduplica sobreposição confiável mesmo com descrição, posição e nome de exibição diferentes', async () => {
    await importFile(1, original)
    const overlap = [identifiedHeader, purchase.replace('003', '3'), purchase.replace('Compra', 'Nova descrição')].join('\n')
    expect(await importFile(2, overlap, { ...registeredTemplate, bankName: 'Novo nome' }))
      .toMatchObject({ newCount: 1, duplicateCount: 1, possibleDuplicateCount: 0 })
    expect(await db.transactions.count()).toBe(2)
  })

  it('bloqueia ID repetido no lote antes da gravação', () => {
    const text = original + '\n' + purchase
    expect(previewGenericCsv(text, identifiedTemplate).errors).toMatchObject([{ code: 'identity', line: 3 }])
    expect(() => parseGenericCsv(text, identifiedTemplate)).toThrow(/Linha 3.*linha 2/)
  })

  it('reverte o lote se o ID já persistido divergir em valor', async () => {
    await importFile(1, original)
    const text = [identifiedHeader, purchase.replace('003', '4'), purchase.replace('-0,01', '-1,01')].join('\n')
    await expect(importFile(2, text)).rejects.toThrow(/Linha 3.*divergente/)
    expect(await db.transactions.count()).toBe(1)
    expect(await db.files.count()).toBe(1)
  })

  it('backup restaura identidades com e sem escopo, categoria e etiquetas', async () => {
    await importFile(1, original)
    await importFile(2, statement('0,10'), signedTemplate)
    const [tx] = await db.transactions.toArray()
    await saveClassification({ kind: 'transaction', id: tx.id }, { category: 'Teste', tags: ['Exemplo'] })
    const current = async () => {}
    const json = await exportBackup(current)
    const snapshot = decodeBackup(json).data
    expect(snapshot.templates).toEqual([])
    expect(snapshot.settings).toHaveLength(1)
    await clearAll()
    await (await prepareRestore(json, current)).commit()
    expect(decodeBackup(await exportBackup(current)).data).toEqual(snapshot)
  })

  it('mantém ID opaco anterior ao cadastro em um backup v2 com contas locais', async () => {
    const { data } = decodeBackup(JSON.stringify(legacy))
    const tx = data.transactions.find(row => row.bankTransactionId)!
    tx.bankTransactionId = '003'
    tx.fingerprint = tx.id = buildBankFingerprint('generic', tx.bankTransactionId)
    // Registro local legado, sem passar pelo contrato de novas importações.
    await db.templates.bulkAdd(data.templates)
    await db.files.bulkAdd(data.files)
    await db.transactions.bulkAdd(data.transactions)
    const current = async () => {}
    const json = await exportBackup(current)
    await clearAll()
    await (await prepareRestore(json, current)).commit()
    expect(await db.accounts.count()).toBe(1)
    expect(await db.transactions.toArray()).toEqual(data.transactions)
    expect((await db.files.get(tx.fileId))?.scopeId).toBe('')
  })
})
