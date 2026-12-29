import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { db } from '../db/db'
import { buildCounterpartyAnalytics } from '../analytics/counterparties'
import { buildInsightsAnalytics } from '../analytics/insights'
import type { Transaction } from '../domain/types'
import { serializeTransactionsToCsv } from '../utils/export'
import { generationKey } from '../db/generation'
import { createFinanceStore } from './financeStore.svelte'

const nubank = 'Data,Valor,Identificador,Descrição'
const inter = 'Data Lançamento;Histórico;Descrição;Valor;Saldo'

function files(...entries: [name: string, contents: string][]): FileList {
  return entries.map(([name, contents]) => new File([contents], name)) as unknown as FileList
}

describe('financeStore', () => {
  let financeStore: ReturnType<typeof createFinanceStore>
  beforeEach(async () => {
    financeStore = createFinanceStore()
    await vi.waitFor(() => expect(financeStore.loading).toBe(false))
    await financeStore.clearAll()
  })

  afterEach(() => vi.restoreAllMocks())

  it.each(['preenchida', 'vazia', 'com falha de leitura'])(
    'distingue a leitura inicial pendente de uma base %s',
    async scenario => {
      if (scenario === 'preenchida') {
        await financeStore.processUpload(files(
          ['teste.csv', `${nubank}\n01/08/2025,1.00,bank-a,Teste`],
        ))
      }
      if (scenario === 'com falha de leitura') {
        vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('Falha sintética'))
      }

      const reloaded = createFinanceStore()
      expect(reloaded.initialLoading).toBe(true)
      expect(reloaded.transacoes).toEqual([])
      expect(reloaded.dataError).toBeNull()

      await vi.waitFor(() => expect(reloaded.initialLoading).toBe(false))
      expect(reloaded.loading).toBe(false)
      expect(reloaded.transacoes).toHaveLength(scenario === 'preenchida' ? 1 : 0)
      expect(reloaded.dataError).toBe(scenario === 'com falha de leitura'
        ? 'Não foi possível ler a base local. Falha sintética'
        : null)
    },
  )

  it('mantém o upload restrito a layouts nativos completos', async () => {
    await financeStore.processUpload(files(
      ['generico.csv', 'Data,Valor,Descrição\n01/08/2025,10.00,Exemplo'],
      ['incompleto.csv', 'Data,Valor,Identificador,Texto\n01/08/2025,10.00,01,Exemplo'],
    ))
    expect(await db.files.count()).toBe(0)
    expect(await db.transactions.count()).toBe(0)
    expect(financeStore.falhasDeImportacao).toMatchObject([
      { nome: 'generico.csv', meta: expect.stringContaining('cabeçalho não reconhecido') },
      { nome: 'incompleto.csv', status: 'err' },
    ])
  })

  it('deduplica extratos Nubank sobrepostos e preserva compras com identificadores diferentes', async () => {
    await financeStore.processUpload(files(
      ['original.csv', `${nubank}\n01/08/2025,-4.50,bank-a,Café\n01/08/2025,-4.50,bank-b,Café`],
      ['sobreposto.csv', `${nubank}\n02/08/2025,1.00,bank-c,Teste\n01/08/2025,-4.50,bank-a,Café reexportado`],
    ))

    const persisted = await db.transactions.toArray()
    expect(persisted.map(tx => tx.bankTransactionId).sort()).toEqual(['bank-a', 'bank-b', 'bank-c'])
    expect(persisted.filter(tx => tx.amountInUnits === 450)).toHaveLength(2)
    expect(financeStore.falhasDeImportacao).toEqual([])
    expect(financeStore.arquivos.find(file => file.nome === 'sobreposto.csv')).toMatchObject({
      meta: expect.stringContaining('2 linhas · 1 nova · 1 duplicata ignorada · 0 possíveis duplicatas preservadas'),
      status: 'warn',
    })
  })

  it('preserva e sinaliza transações idênticas do Inter sem identificador bancário', async () => {
    const linha = '01/08/2025;Compra;Café;-4,50;10,00'
    await financeStore.processUpload(files(
      ['inter-a.csv', `${inter}\n${linha}\n${linha}`],
      ['inter-b.csv', `Extrato da conta\n${inter}\n${linha}`],
    ))

    expect(await db.transactions.count()).toBe(3)
    expect(financeStore.transacoes.map(tx => tx.valorEmCentavos)).toEqual([-450, -450, -450])
    expect(await db.files.orderBy('name').toArray()).toMatchObject([
      { name: 'inter-a.csv', ignoredRowCount: 0, possibleDuplicateCount: 2 },
      { name: 'inter-b.csv', ignoredRowCount: 0, possibleDuplicateCount: 1 },
    ])
  })

  it('trata identificadores ausentes e placeholders como suspeitas preservadas', async () => {
    await financeStore.processUpload(files(
      ['a.csv', `${nubank}\n01/08/2025,-4.50,-,Café`],
      ['b.csv', `${nubank}\n01/08/2025,-4.50,,Café`],
    ))

    expect((await db.transactions.toArray()).map(tx => tx.bankTransactionId)).toEqual([undefined, undefined])
    expect(await db.files.orderBy('name').toArray()).toMatchObject([
      { ignoredRowCount: 0, possibleDuplicateCount: 0 },
      { ignoredRowCount: 0, possibleDuplicateCount: 1 },
    ])
  })

  it('relata arquivos inválidos sem gravar suas linhas válidas e conclui os demais', async () => {
    await financeStore.processUpload(files(
      ['inter-invalido.csv', `${inter}\n01/08/2025;Pix;Teste;0,10;0,10\n01/08/2025;Pix;Teste;1e3;0,10`],
      ['nu-invalido.csv', `${nubank}\n01/08/2025,1.00,bank-a,Teste\n31/02/2025,2.00,bank-b,Teste`],
      ['nu-valido.csv', `${nubank}\n01/08/2025,0.20,bank-c,Teste`],
    ))

    expect(await db.transactions.count()).toBe(1)
    expect(await db.files.toArray()).toMatchObject([{ name: 'nu-valido.csv', validRowCount: 1 }])
    expect(financeStore.transacoes[0].valorEmCentavos).toBe(20)
    expect(financeStore.falhasDeImportacao).toMatchObject([
      { nome: 'inter-invalido.csv', meta: expect.stringMatching(/Linha 3.*Valor inválido/), status: 'err' },
      { nome: 'nu-invalido.csv', meta: expect.stringMatching(/Linha 3.*Data inválida/), status: 'err' },
    ])
  })

  it('relata falha de persistência por arquivo e permite reimportar após a falha', async () => {
    const entries = files(['teste.csv', `${nubank}\n01/08/2025,1.00,bank-a,Teste`])
    vi.spyOn(db.transactions, 'bulkAdd').mockRejectedValueOnce(new Error('Quota excedida'))
    await financeStore.processUpload(entries)

    expect(financeStore.falhasDeImportacao).toMatchObject([
      { nome: 'teste.csv', meta: 'Importação não gravada. Quota excedida', status: 'err' },
    ])
    expect(financeStore.arquivos).toEqual([])
    expect(await db.files.count()).toBe(0)
    expect(await db.transactions.count()).toBe(0)

    await financeStore.processUpload(entries)
    expect(financeStore.falhasDeImportacao).toEqual([])
    expect(await db.transactions.count()).toBe(1)
  })

  it('mantém a base e a interface ao falhar a exclusão e confirma sucesso após persistir', async () => {
    await financeStore.processUpload(files(['teste.csv', `${nubank}\n01/08/2025,1.00,bank-a,Teste`]))
    vi.spyOn(db.files, 'clear').mockRejectedValueOnce(new Error('Falha sintética'))

    await expect(financeStore.clearAll()).resolves.toBe(false)
    expect(financeStore.error).toMatch(/Falha sintética/)
    expect(financeStore.arquivos).toHaveLength(1)
    expect(financeStore.transacoes).toHaveLength(1)
    expect(await db.files.count()).toBe(1)
    expect(await db.transactions.count()).toBe(1)

    await expect(financeStore.clearAll()).resolves.toBe(true)
    expect(await db.files.count()).toBe(0)
    expect(await db.transactions.count()).toBe(0)
    expect(financeStore.arquivos).toEqual([])
    expect(financeStore.transacoes).toEqual([])
  })

  describe('exclusões com duas abas', () => {
    const first = ['a.csv', nubank + '\n01/08/2025,-10.00,a,Pix enviado - Loja Alfa'] as [string, string]
    const second = ['b.csv', nubank + '\n02/08/2025,-15.00,b,Pix enviado - Loja Beta'] as [string, string]
    const group = { kind: 'counterparty', id: 'cp:loja alfa' } as const

    async function openTab() {
      const tab = createFinanceStore()
      await vi.waitFor(() => expect(tab.loading).toBe(false))
      return tab
    }

    async function expectBlocked(tab: typeof financeStore, fileId?: string) {
      const before = await Promise.all(db.tables.map(table => table.toArray()))
      expect(tab.stale).toBe(false)
      expect(await (fileId ? tab.removeFile(fileId) : tab.clearAll())).toBe(false)
      expect(tab.stale).toBe(true)
      expect(tab.error).toContain('Recarregue')
      expect(await Promise.all(db.tables.map(table => table.toArray()))).toEqual(before)
    }

    it.each(['individual', 'padrão'])('protege a classificação nova do tipo %s', async kind => {
      await financeStore.processUpload(files(first))
      const other = await openTab()
      const target = kind === 'padrão' ? group : { kind: 'transaction' as const, id: other.transactions[0].id }
      await financeStore.updateClassification(target, { category: 'Casa', tags: ['Feira'] })
      await expectBlocked(other, other.arquivos[0].id)
    })

    it.each(['extrato', 'base'])('detecta uma troca de etiqueta sem mudar a contagem ao excluir %s', async scope => {
      await financeStore.processUpload(files(first))
      await financeStore.updateClassification(group, { category: 'Casa', tags: ['Feira'] })
      const other = await openTab()
      await financeStore.updateClassification(group, { category: 'Casa', tags: ['Mercado'] })
      await expectBlocked(other, scope === 'extrato' ? other.arquivos[0].id : undefined)
    })

    it('protege uma exceção alterada sem mudança de chave', async () => {
      await financeStore.processUpload(files(first))
      const tx = { kind: 'transaction', id: financeStore.transactions[0].id } as const
      await financeStore.updateClassification(tx, { category: null, excludedTags: ['A'] })
      const other = await openTab()
      await financeStore.updateClassification(tx, { category: null, excludedTags: ['B'] })
      await expectBlocked(other, other.arquivos[0].id)
    })

    it('não limpa extratos recém-importados ou substituídos com a mesma contagem', async () => {
      await financeStore.processUpload(files(first))
      const a = await openTab()
      const b = await openTab()
      await financeStore.processUpload(files(second))
      await expectBlocked(a)
      await financeStore.removeFile(b.arquivos[0].id)
      await expectBlocked(b)
    })

    it('protege o padrão que perderia o último vínculo após remoção em outra aba', async () => {
      await financeStore.processUpload(files(first, ['b.csv', second[1].replace('Beta', 'Alfa')]))
      await financeStore.updateClassification(group, { tags: ['Casa'] })
      const other = await openTab()
      await financeStore.removeFile(other.arquivos[0].id)
      await expectBlocked(other, other.arquivos[1].id)
    })

    it('permite remover um extrato independente de mudanças em outro', async () => {
      await financeStore.processUpload(files(first))
      const other = await openTab()
      await financeStore.processUpload(files(second))
      await financeStore.updateClassification({ kind: 'counterparty', id: 'cp:loja beta' }, { tags: ['Feira'] })
      expect(await other.removeFile(other.arquivos[0].id)).toBe(true)
      expect(other.stale).toBe(false)
      expect(other.transactions).toMatchObject([{ tags: ['Feira'] }])
    })
  })

  it('avisa sobre uma base legada sem apresentar totais parciais ou alterar registros', async () => {
    const legacy = {
      id: 'legacy', amount: 4.50, dateTs: Date.UTC(2025, 7, 1), direction: 'out', fingerprint: 'legacy',
    }
    await db.transactions.add(legacy as unknown as Transaction)

    await financeStore.processUpload(files(['teste.csv', `${nubank}\n01/08/2025,1.00,bank-a,Teste`]))

    expect(financeStore.dataError).toMatch(/1 lançamento.*formato monetário incompatível/)
    expect(financeStore.transacoes).toEqual([])
    expect(financeStore.arquivos).toHaveLength(1)
    expect(await db.transactions.get('legacy')).toEqual(legacy)
    expect(await db.transactions.count()).toBe(2)
  })

  it('alimenta analytics (Pessoas e Padrões) e exportação CSV com transações reais do Dexie', async () => {
    await financeStore.processUpload(files(
      ['nu.csv', [
        nubank,
        '05/08/2025,-32.50,id-1,Pix enviado - Padaria Sintetica',
        '12/08/2025,-17.50,id-2,Pix enviado - Padaria Sintetica',
        '15/08/2025,4500.00,id-3,Pix recebido - Empresa Alfa',
      ].join('\n')],
      ['inter.csv', [
        inter,
        '20/08/2025;Pix enviado;=Formula Maliciosa;-10,00;100,00',
      ].join('\n')],
    ))

    expect(financeStore.transactions).toHaveLength(4)

    const pessoas = buildCounterpartyAnalytics(financeStore.transactions)
    expect(pessoas.recurringCount).toBe(1)
    const padaria = pessoas.counterparties.find(c => c.displayName === 'Padaria Sintetica')
    expect(padaria).toMatchObject({
      transactionCount: 2,
      sentUnits: 5000n,
      receivedUnits: 0n,
    })

    const padroes = buildInsightsAnalytics(financeStore.transactions)
    expect(padroes.recurringExpenses[0]).toMatchObject({
      label: 'Padaria Sintetica',
      count: 2,
      amountUnits: 5000n,
    })

    const csv = serializeTransactionsToCsv(financeStore.transactions)
    expect(csv).toContain("'=Formula Maliciosa")
    expect(csv).toContain('2025-08-15,in,450000,4500.00,BRL,Nubank,nubank,Empresa Alfa')
  })

  it('preserva as linhas importadas, herda padrões e mantém exceções após reimportação e recarga', async () => {
    const lines = [
      '01/08/2025,-12.30,nu-a,Pix enviado - Café Alfa',
      '02/08/2025,-23.40,nu-b,Pix enviado - Café Alfa',
    ]
    await financeStore.processUpload(files(['primeiro.csv', [nubank, ...lines].join('\n')]))
    const originals = await db.transactions.toArray()
    const originalCsv = serializeTransactionsToCsv(originals)
    const group = { kind: 'counterparty', id: 'cp:cafe alfa' } as const
    const target = { kind: 'transaction', id: financeStore.transactions[0].id } as const
    const general = { category: 'Alimentação', tags: ['Família'] }
    await financeStore.updateClassification(group, general)
    expect(financeStore.transacoes.map(tx => tx.category)).toEqual(['Alimentação', 'Alimentação'])
    expect(financeStore.classificationDraft(target).inherited).toEqual(general)
    await financeStore.updateClassification(target, { category: null, tags: ['Viagem'], excludedTags: ['família'] })
    expect(serializeTransactionsToCsv(financeStore.transactions)).toEqual(originalCsv)
    expect(await db.transactions.toArray()).toEqual(originals)

    const overlap = [nubank, lines[1], '03/08/2025,5.00,nu-c,Pix recebido - Café Alfa']
    await financeStore.processUpload(files(['segundo.csv', overlap.join('\n')]))
    const reopened = createFinanceStore()
    await vi.waitFor(() => expect(reopened.initialLoading).toBe(false))
    expect(reopened.transacoes).toMatchObject([
      { ...general, valorEmCentavos: 500 },
      { category: undefined, tags: ['Viagem'], valorEmCentavos: -2340 },
      { ...general, valorEmCentavos: -1230 },
    ])
    await reopened.updateClassification(target, {})
    expect(reopened.transacoes[1]).toMatchObject(general)
    await reopened.clearAll()
    expect(reopened.classifications.counterparties.size).toBe(0)
    expect(reopened.classifications.transactions.size).toBe(0)
  })

  it('oferece o padrão do grupo inteiro sem misturar as exceções do lançamento', async () => {
    await financeStore.processUpload(files(['escopos.csv', [
      nubank,
      '01/08/2025,-12.30,a,Pix enviado - Café Alfa',
      '02/09/2025,23.40,b,Pix recebido - Cafe Alfa',
      '03/09/2025,-5.00,c,Pix enviado - Café Alfa Sul',
      '04/09/2025,-1.00,d,Pix enviado - Não identificado',
    ].join('\n')]))
    const target = { kind: 'transaction', id: financeStore.transactions[3].id } as const
    const unknown = { ...target, id: financeStore.transactions[0].id }
    expect(financeStore.classificationDraft(unknown).group).toBeUndefined()
    const exception = { category: null, tags: ['Local'], excludedTags: ['Casa'] }
    await financeStore.updateClassification(target, exception)
    const { group } = financeStore.classificationDraft(target)
    expect(group).toEqual({ count: 2, target: { kind: 'counterparty', id: 'cp:cafe alfa' } })
    if (!group) throw new Error('Grupo ausente')
    expect(financeStore.classificationDraft(group.target).rule).toEqual({})
    const standard = { category: 'Mercado', tags: ['Casa', 'Centro'] }
    await financeStore.updateClassification(group.target, standard)
    expect(financeStore.classificationDraft(target)).toMatchObject({ rule: exception, inherited: standard })
    expect(financeStore.classificationDraft(group.target)).toMatchObject({ rule: standard, group: undefined })
    expect(financeStore.transactions[3]).toMatchObject({ category: undefined, tags: ['Centro', 'Local'] })
    expect(financeStore.transactions[2]).toMatchObject(standard)
    expect(financeStore.transactions[1].category).toBeUndefined()
  })

  it('protege o padrão editado por outra aba mesmo após reler o store com um rascunho aberto', async () => {
    await financeStore.processUpload(files(['nu.csv', nubank + '\n01/01/2026,-10.10,nu-1,Pix enviado - Loja']))
    const target = { kind: 'counterparty', id: 'cp:loja' } as const
    await financeStore.updateClassification(target, { category: 'Casa' })
    const original = financeStore.classificationDraft(target).rule
    const other = createFinanceStore()
    await vi.waitFor(() => expect(other.loading).toBe(false))
    await other.updateClassification(target, { category: 'Mercado' })
    await financeStore.processUpload(files(['novo.csv', nubank + '\n02/01/2026,-2.10,nu-2,Pix enviado - Loja']))
    expect(financeStore.classificationDraft(target).rule).toEqual({ category: 'Mercado' })
    await expect(financeStore.updateClassification(target, {}, original)).rejects.toThrow('Recarregue')
    expect(financeStore.loading).toBe(false)
    expect(financeStore.classificationDraft(target).rule).toEqual({ category: 'Mercado' })
    const reopened = createFinanceStore()
    await vi.waitFor(() => expect(reopened.loading).toBe(false))
    expect(reopened.classificationDraft(target).rule).toEqual({ category: 'Mercado' })
  })

  it('não recria uma exceção que outra aba já removeu', async () => {
    await financeStore.processUpload(files(['nu.csv', nubank + '\n01/01/2026,-10.10,nu-1,Loja']))
    const target = { kind: 'transaction', id: financeStore.transactions[0].id } as const
    await financeStore.updateClassification(target, { category: null, excludedTags: ['Casa'] })
    const other = createFinanceStore()
    await vi.waitFor(() => expect(other.loading).toBe(false))
    await other.updateClassification(target, {})
    await expect(financeStore.updateClassification(target, { tags: ['Viagem'] })).rejects.toThrow('outra aba')
    expect(await db.settings.toCollection().primaryKeys()).toEqual([generationKey])
  })

  it('não mostra uma classificação se a gravação falhar e permite tentar de novo', async () => {
    await financeStore.processUpload(files(['nu.csv', nubank + '\n01/01/2026,-10.10,nu-1,Loja Modelo']))
    const target = { kind: 'transaction', id: financeStore.transactions[0].id } as const
    const rule = { category: 'Casa' }
    vi.spyOn(db.settings, 'put').mockRejectedValueOnce(new Error('Falha sintética'))
    await expect(financeStore.updateClassification(target, rule)).rejects.toThrow('Falha sintética')
    expect(financeStore.loading).toBe(false)
    expect(financeStore.transacoes[0].category).toBeUndefined()
    expect(await db.settings.toCollection().primaryKeys()).toEqual([generationKey])
    await financeStore.updateClassification(target, rule)
    expect(financeStore.transacoes[0].category).toBe('Casa')
  })
})
