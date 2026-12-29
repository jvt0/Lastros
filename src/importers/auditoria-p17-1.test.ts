// Lastros P17.1 | Regressões funcionais. Salvar em src/importers/.
// Usa somente CSVs fictícios e o fake-indexeddb configurado pelo Vitest do projeto.
// Os casos com falha expressam o comportamento esperado após a correção.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fileHash } from '../utils/fileHash'
import { buildSummaryAnalytics } from '../analytics/summary'
import { db } from '../db/db'
import { createAccount, createInstitution } from '../db/repositories/accounts.repo'
import { clearAll } from '../db/repositories/transactions.repo'
import { runImportPipeline } from '../pipeline/import.pipeline'
import { createFinanceStore, financeStore } from '../stores/financeStore.svelte'
import { inspectCsv } from './csv.inspection'
import { suggestMapping, type GenericImportTemplate } from './generic.mapping'
import { GenericCsvError, parseGenericCsv, previewGenericCsv } from './generic.parser'

const template: GenericImportTemplate = {
  bankName: 'Banco de Teste', headerRowIndex: 0, delimiter: ';',
  dateColumn: 'Data', descriptionColumn: 'Descrição', amountColumn: 'Valor',
  dateFormat: 'dd/MM/yyyy', decimalSeparator: ',', thousandsSeparator: '.',
  negativeMeansOutflow: true,
}
const header = 'Data;Descrição;Valor'

async function importCsv(fileId: string, csv: string, mapping: GenericImportTemplate) {
  const hash = await fileHash(csv)
  return runImportPipeline({
    file: {
      id: fileId, name: fileId + '.csv', sourceType: 'generic', scopeId: mapping.trustedBankId?.accountId,
      uploadedAt: '2026-02-01T00:00:00.000Z', hash,
    },
    transactions: parseGenericCsv(csv, mapping),
  })
}

function files(name: string, csv: string): FileList {
  return [new File([csv], name, { type: 'text/csv' })] as unknown as FileList
}

async function freshStore() {
  // Aguarda também a instância criada ao importar o módulo Svelte.
  await vi.waitFor(() => expect(financeStore.initialLoading).toBe(false))
  await clearAll()
  const store = createFinanceStore()
  await vi.waitFor(() => expect(store.initialLoading).toBe(false))
  return store
}

function expectBlocked(csv: string, mapping = template) {
  const preview = previewGenericCsv(csv, mapping)
  expect.soft(preview.errors.length, 'Prévia precisa explicar o bloqueio').toBeGreaterThan(0)
  expect(() => parseGenericCsv(csv, mapping)).toThrow(GenericCsvError)
}

describe('P17.1 | unidade e moeda do valor', () => {
  it.each([
    ['Valor (centavos)', '-1234'],
    ['Valor (USD)', '-123,45'],
  ])('não sugere nem importa %s como reais', (field, value) => {
    const csv = ['Data;Descrição;' + field, '22/03/2024;Mercado;' + value].join('\n')
    expect.soft(suggestMapping(inspectCsv(csv)).amountColumn.suggested).toBeUndefined()
    expectBlocked(csv, { ...template, amountColumn: field })
  })

  it('bloqueia USD declarado na coluna Moeda da transação', () => {
    expectBlocked(header + ';Moeda da transação\n22/03/2024;Compra;-123,45;USD')
  })

  it('mantém Valor (R$) com moeda BRL e formato brasileiro explícito', () => {
    const csv = 'Data;Descrição;Valor (R$);Moeda\n22/03/2024;Compra;-1.234,56;BRL'
    const mapping = { ...template, amountColumn: 'Valor (R$)' }
    expect(previewGenericCsv(csv, mapping).totals.outgoingUnits).toBe(123456n)
    expect(parseGenericCsv(csv, mapping)).toMatchObject([{ direction: 'out', amount: '1234.56' }])
  })

  it('mantém 1.234 e 03/04 pendentes de configuração, sem arredondar frações', () => {
    const csv = header + '\n03/04/2024;Exemplo;1.234'
    const suggestion = suggestMapping(inspectCsv(csv))
    expect(suggestion.dateFormat.suggested).toBeUndefined()
    expect(suggestion.decimalSeparator.suggested).toBeUndefined()
    expect(parseGenericCsv(csv, template)).toMatchObject([{ date: '2024-04-03', amount: '1234.00' }])
    expectBlocked(csv, { ...template, decimalSeparator: '.', thousandsSeparator: ',' })
  })
})

describe('P17.1 | direção e saldos', () => {
  it.each([
    ['D/C', 'D - Débito'],
    ['D / C', 'D'],
    ['D/C', 'DÉB'],
  ])('bloqueia o conflito entre entrada pelo sinal e %s = %s', (field, value) => {
    expectBlocked(header + ';' + field + '\n22/03/2024;Compra;30,00;' + value)
  })

  it('não importa uma entrada quando Débito informa a mesma quantia como saída', () => {
    expectBlocked(header + ';Crédito;Débito\n22/03/2024;Compra;30,00;;30,00')
  })

  it('permite Tipo = Pix, que identifica o meio de pagamento', () => {
    const csv = header + ';Tipo\n22/03/2024;Compra;-30,00;Pix'
    expect(parseGenericCsv(csv, template)).toMatchObject([{ direction: 'out', amount: '30.00' }])
  })

  it('impede usar Subtotal como origem do valor', () => {
    const csv = 'Data;Descrição;Subtotal\n22/03/2024;Compras;250,00'
    expect.soft(suggestMapping(inspectCsv(csv)).amountColumn.suggested).toBeUndefined()
    expectBlocked(csv, { ...template, amountColumn: 'Subtotal' })
  })
})

describe('P17.1 | integridade dos registros e cabeçalho', () => {
  it('não descarta uma transação aparente antes do cabeçalho selecionado', () => {
    const csv = ['20/03/2024;Compra;-100,00', header, '22/03/2024;Compra;-20,00'].join('\n')
    const mapping = { ...template, headerRowIndex: 1 }
    expect.soft(previewGenericCsv(csv, mapping).errors.some(e => e.line === 1)).toBe(true)
    expect(() => parseGenericCsv(csv, mapping)).toThrow(GenericCsvError)
  })

  it('permite metadados de período antes da tabela e preserva linhas físicas', () => {
    const csv = ['Período;01/03/2024;31/03/2024', header, '22/03/2024;Compra;-20,00'].join('\n')
    expect(parseGenericCsv(csv, { ...template, headerRowIndex: 1 }))
      .toMatchObject([{ sourceLine: 3, amount: '20.00', direction: 'out' }])
  })

  it('reconhece a assinatura completa do Inter após metadados com Tipo e Moeda', async () => {
    const store = await freshStore()
    const csv = ['Conta;Tipo;Moeda', '1234;Corrente;BRL',
      'Data Lançamento;Histórico;Descrição;Valor;Saldo',
      '31/01/2024;Pix enviado;Empresa Alfa;-99,90;2100,00'].join('\n')
    await store.processUpload(files('inter.csv', csv))
    expect.soft(store.falhasDeImportacao).toHaveLength(0)
    expect(await db.transactions.toArray()).toMatchObject([
      { source: 'inter', amountInUnits: 9990, direction: 'out' },
    ])
  })

  it('recusa aspas soltas em ID Nubank e aceita o arquivo corrigido só uma vez', async () => {
    const store = await freshStore()
    const csv = 'Data,Valor,Identificador,Descrição\n31/01/2024,-99.90,abc",Empresa Alfa'
    expect(inspectCsv(csv).errors).toContainEqual(expect.objectContaining({ code: 'malformed', line: 2 }))
    await store.processUpload(files('quebrado.csv', csv))
    expect.soft(await db.files.count()).toBe(0)
    expect.soft(store.falhasDeImportacao[0]?.meta ?? '').toMatch(/Linha 2/)
    await store.processUpload(files('corrigido.csv', csv.replace('abc"', 'abc')))
    expect(await db.transactions.count()).toBe(1)
  })
})

describe('P17.1 | identificação de lançamentos', () => {
  let withId: GenericImportTemplate
  beforeEach(async () => {
    await clearAll()
    const bank = await createInstitution(template.bankName, null)
    const account = await createAccount(bank.id, 'Conta A', null)
    withId = { ...template, trustedBankId: { column: 'ID', institutionId: bank.id, accountId: account.id } }
  })

  it.each(['Não informado', 'SEM IDENTIFICAÇÃO', 'Não disponível', 's/id'])(
    'preserva duas compras de mesmo valor com marcador de ID ausente %s', async id => {
      const csv = (merchant: string) => header + ';ID\n22/03/2024;' + merchant + ';-20,00;' + id
      await importCsv('a', csv('Padaria'), withId)
      const second = await importCsv('b', csv('Farmácia'), withId)
      const rows = await db.transactions.toArray()
      expect.soft(second).toMatchObject({ newCount: 1, duplicateCount: 0, possibleDuplicateCount: 1 })
      expect.soft(rows.every(row => row.bankTransactionId === undefined)).toBe(true)
      expect(buildSummaryAnalytics(rows)).toMatchObject({ totalCount: 2, outgoingUnits: 4000n })
    },
  )

  it('preserva os IDs reais 001 e 1 e ignora a sobreposição com ID 001', async () => {
    const prefix = header + ';ID\n22/03/2024;Padaria;-20,00;'
    await importCsv('a', prefix + '001', withId)
    const result = await importCsv('b', prefix + '1\n22/03/2024;Padaria;-20,00;001', withId)
    expect(result).toMatchObject({ newCount: 1, duplicateCount: 1 })
    expect(await db.transactions.count()).toBe(2)
  })
})
