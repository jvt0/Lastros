import { indexFileScopes, UNSCOPED } from '../domain/scope'
import { fileHash } from '../utils/fileHash'
import { readCatalog } from '../db/repositories/accounts.repo'
import { liveQuery } from 'dexie'
import { readGeneration, renewGeneration } from '../db/generation'
import { nanoid } from 'nanoid'
import { AlreadyImportedError, runImportPipeline, type ImportPipelineInput } from '../pipeline/import.pipeline'
import { parseInterCsv } from '../importers/inter.parser'
import { parseNubankCsv } from '../importers/nubank.parser'
import { inspectCsv } from '../importers/csv.inspection'
import { formatCsvIssues } from '../importers/csv.utils'
import { identifyFormat } from '../importers/detector'
import { clearAll as dbClearAll } from '../db/repositories/transactions.repo'
import { deleteFile } from '../db/repositories/files.repo'
import { readClassifications, saveClassification } from '../db/repositories/classification.repo'
import {
  classifyTransaction, emptyClassifications, classificationGroup, inheritedRule, normalizeRule,
  type ClassificationTarget, type ClassificationRule,
} from '../analytics/classification'
import { exportBackup, prepareRestore, type PendingRestore } from '../db/repositories/backup.repo'
import { db } from '../db/db'
import type { ImportedFile, Transaction } from '../domain/types'

export interface TransacaoView {
  id: string
  data: string
  tipo: 'entrada' | 'saida'
  destinatario: string
  descricao: string
  valorEmCentavos: number
  banco_origem: string
  propria: boolean
  category?: string
  tags?: string[]
}

export interface ArquivoView {
  id: string
  nome: string
  meta: string
  status: 'ok' | 'warn' | 'err'
}

function hasCompatibleAmount(tx: Transaction): boolean {
  return Number.isSafeInteger(tx.amountInUnits) && tx.amountInUnits > 0 &&
    tx.currency === 'BRL' && tx.precision === 2 &&
    (tx.direction === 'in' || tx.direction === 'out')
}

function txToView(tx: Transaction): TransacaoView {
  return {
    id: tx.id,
    data: tx.date,
    tipo: tx.direction === 'in' ? 'entrada' : 'saida',
    destinatario: tx.counterparty ?? tx.description,
    descricao: tx.description,
    valorEmCentavos: tx.direction === 'in' ? tx.amountInUnits : -tx.amountInUnits,
    banco_origem: tx.bankName ?? tx.source,
    propria: tx.ownTransfer ?? false,
    category: tx.category,
    tags: tx.tags,
  }
}

function fileToView(file: ImportedFile, accountNames?: ReadonlyMap<string, string>): ArquivoView {
  const source = file.sourceType === 'inter' ? 'Inter' : file.sourceType === 'nubank' ? 'Nubank'
    : accountNames?.get(file.scopeId) ?? 'Genérico · Conta não confirmada'
  const { rowCount, validRowCount, ignoredRowCount, possibleDuplicateCount } = file
  const lines = `${rowCount} ${rowCount === 1 ? 'linha' : 'linhas'}`
  const accepted = `${validRowCount} ${validRowCount === 1 ? 'nova' : 'novas'}`
  const duplicates = `${ignoredRowCount} ${ignoredRowCount === 1 ? 'duplicata ignorada' : 'duplicatas ignoradas'}`
  const possibleDuplicates = possibleDuplicateCount === undefined ? '' :
    ` · ${possibleDuplicateCount} ${possibleDuplicateCount === 1 ? 'possível duplicata preservada' : 'possíveis duplicatas preservadas'}`
  return {
    id: file.id,
    nome: file.name,
    meta: `${source} · ${lines} · ${accepted} · ${duplicates}${possibleDuplicates}`,
    status: ignoredRowCount > 0 || (possibleDuplicateCount ?? 0) > 0 ? 'warn' : 'ok',
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createFinanceStore() {
  let fileScopes = $state.raw(indexFileScopes([]))
  let catalogSnapshot = $state.raw<Awaited<ReturnType<typeof readCatalog>>>()
  let rawTransactions = $state.raw<Transaction[]>([])
  let classifications = $state.raw(emptyClassifications())
  const transactions = $derived(classifications.transactions.size || classifications.counterparties.size
    ? rawTransactions.map(tx => classifyTransaction(tx, classifications))
    : rawTransactions)
  const transacoes = $derived(transactions.map(txToView))
  let arquivos = $state<ArquivoView[]>([])
  let falhasDeImportacao = $state<ArquivoView[]>([])
  let loading = $state(true)
  let initialLoading = $state(true)
  let dataError = $state<string | null>(null)
  let error = $state<string | null>(null)

  let generation: string | null | undefined
  let stale = $state(false)
  let pendingCheck = false

  function rejectStaleView(): never {
    stale = true
    throw new Error('A base local mudou em outra aba. Recarregue esta página.')
  }

  function assertGeneration(current: string | null) {
    if (stale || current !== generation) rejectStaleView()
  }

  async function assertCurrent() {
    assertGeneration(await readGeneration())
  }

  // As transações aninhadas dos repositórios compartilham a transação Dexie
  // externa. A restauração não pode ocorrer entre a conferência e a escrita.
  function write<T>(operation: () => Promise<T>, allTables = false) {
    const tables = allTables ? db.tables : [db.settings, db.files, db.transactions, db.accounts, db.institutions]
    return db.transaction('rw', tables, async () => {
      await assertCurrent()
      return operation()
    })
  }

  async function verifyView() {
    if (loading) {
      pendingCheck = true
      return
    }
    const expected = generation
    if (expected === undefined || stale) return
    try {
      const current = await readGeneration()
      if (loading) pendingCheck = true
      else if (generation === expected && current !== expected) stale = true
    } catch {
      // A verificação obrigatória de cada gravação continua ativa.
    }
  }

  function finish() {
    loading = false
    if (pendingCheck) {
      pendingCheck = false
      void verifyView()
    }
  }

  function watchGeneration() {
    const subscription = liveQuery(readGeneration).subscribe(current => {
      if (current !== generation) void verifyView()
    })
    const onVisible = () => { if (!document.hidden) void verifyView() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pageshow', onVisible)
    return () => {
      subscription.unsubscribe()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pageshow', onVisible)
    }
  }

  async function loadData(): Promise<void> {
    try {
      const [txs, files, rules, current, catalog] = await db.transaction('r', [db.transactions, db.files, db.settings, db.accounts, db.institutions], () =>
        Promise.all([db.transactions.toArray(), db.files.toArray(), readClassifications(), readGeneration(), readCatalog()])
      )
      if (initialLoading) generation = current
      else assertGeneration(current)
      const incompatibleCount = txs.filter(tx => !hasCompatibleAmount(tx)).length
      catalogSnapshot = catalog
      fileScopes = indexFileScopes(files)
      const institutions = new Map(catalog.institutions.map(item => [item.id, item.name]))
      const accountNames = new Map(catalog.accounts.map(item =>
        [item.id, [institutions.get(item.institutionId), item.name].filter(Boolean).join(' · ')]))
      arquivos = files.map(file => fileToView(file, accountNames))
      if (incompatibleCount > 0) {
        classifications = emptyClassifications()
        rawTransactions = []
        dataError = `A base contém ${incompatibleCount} lançamento(s) com formato monetário incompatível. Os saldos e lançamentos estão indisponíveis. Os dados continuam armazenados.`
        return
      }
      const ordered = txs.sort((a, b) => b.dateTs - a.dateTs)
      rawTransactions = ordered
      classifications = rules
      dataError = null
    } catch (cause) {
      // Uma falha inicial não deve impedir a recuperação por backup se
      // ainda for possível identificar a base. Nenhuma linha foi exibida.
      if (initialLoading && generation === undefined)
        generation = await readGeneration().catch(() => undefined)
      dataError = `Não foi possível ler a base local. ${errorMessage(cause)}`
    }
  }

  function classificationDraft(target: ClassificationTarget) {
    if (target.kind === 'counterparty') {
      return { rule: classifications.counterparties.get(target.id) ?? {}, inherited: {} as ClassificationRule, group: undefined }
    }
    const tx = rawTransactions.find(row => row.id === target.id)
    if (!tx) throw new Error('Lançamento indisponível.')
    const id = classificationGroup(tx)
    const group = id ? {
      target: { kind: 'counterparty', id } as const,
      count: rawTransactions.reduce((n, row) => n + Number(classificationGroup(row) === id), 0),
    } : undefined
    return {
      rule: classifications.transactions.get(tx.id) ?? {},
      inherited: inheritedRule(tx, id ? classifications.counterparties.get(id) : undefined),
      group,
    }
  }

  async function updateClassification(target: ClassificationTarget, rule: ClassificationRule, original?: ClassificationRule) {
    if (loading || dataError) throw new Error('Aguarde a leitura da base local.')
    const clean = normalizeRule(rule)
    const field = target.kind === 'transaction' ? 'transactions' : 'counterparties'
    const expected = original ?? classifications[field].get(target.id) ?? {}
    loading = true
    try {
      await write(() => saveClassification(target, clean, expected))
      // Só refletir a mudança depois do commit, sem reler todos os extratos.
      const rules = new Map(classifications[field])
      if (Object.keys(clean).length) rules.set(target.id, clean)
      else rules.delete(target.id)
      classifications = { ...classifications, [field]: rules }
    } finally {
      finish()
    }
  }

  async function exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (loading) throw new Error('Aguarde a operação em andamento.')
    loading = true
    try {
      return await operation()
    } finally {
      finish()
    }
  }

  function inspectBackup(file: File) {
    return exclusive(async () => {
      const bytes = await file.arrayBuffer()
      const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      return prepareRestore(json, assertCurrent)
    })
  }

  function restoreBackup(restore: PendingRestore) {
    return exclusive(async () => {
      generation = await restore.commit()
      error = null
      falhasDeImportacao = []
      await loadData()
      if (dataError) {
        // A gravação foi confirmada. Não exponha dados da base substituída.
        arquivos = []
        fileScopes = indexFileScopes([])
        catalogSnapshot = undefined
        rawTransactions = []
        classifications = emptyClassifications()
      }
    })
  }

  async function processUpload(fileList: FileList): Promise<void> {
    if (loading) return
    loading = true
    error = null
    falhasDeImportacao = []

    try {
      for (const file of Array.from(fileList)) {
        let saving = false
        try {
          const text = await file.text()
          const csv = inspectCsv(text)
          const { sourceType: source } = identifyFormat(csv)
          if (source !== 'inter' && source !== 'nubank') {
            throw new Error(formatCsvIssues(csv.errors) || 'Linha 1 — cabeçalho não reconhecido. Selecione um CSV do Inter ou Nubank.')
          }

          const parse = source === 'inter' ? parseInterCsv : parseNubankCsv
          const transactions = parse(csv, file.name)
          if (transactions.length === 0) throw new Error('O arquivo não contém lançamentos.')

          const importedFile: ImportPipelineInput['file'] = {
            id: nanoid(),
            name: file.name,
            sourceType: source,
            hash: await fileHash(text),
            uploadedAt: new Date().toISOString(),
          }

          saving = true
          const result = await write(() => runImportPipeline({
            file: importedFile,
            expectedGeneration: generation,
            transactions,
            options: { dateFormat: 'dd/MM/yyyy' },
          }))
          // O resultado pode ser exibido mesmo se a releitura da base falhar.
          arquivos = [...arquivos, fileToView({
            ...importedFile,
            scopeId: UNSCOPED,
            rowCount: result.totalCount,
            validRowCount: result.newCount,
            ignoredRowCount: result.duplicateCount,
            possibleDuplicateCount: result.possibleDuplicateCount,
          })]
        } catch (cause) {
          if (stale) return
          const alreadyImported = cause instanceof AlreadyImportedError
          falhasDeImportacao.push({
            id: nanoid(),
            nome: file.name,
            meta: alreadyImported ? 'Este arquivo já foi importado.' :
              saving ? `Importação não gravada. ${errorMessage(cause)}` : errorMessage(cause),
            status: alreadyImported ? 'warn' : 'err',
          })
        }
      }
      await loadData()
    } finally {
      finish()
    }
  }

  // A decisão de remover um extrato usa a conta e a instituição exibidas.
  // Releia apenas esse vínculo na transação de exclusão.
  async function assertFileCurrent(fileId: string) {
    const file = await db.files.get(fileId)
    const shown = arquivos.find(item => item.id === fileId)
    if (!file || !shown || file.name !== shown.nome || file.scopeId !== fileScopes.get(fileId))
      rejectStaleView()
    if (file.scopeId === UNSCOPED) return

    const previous = catalogSnapshot?.accounts.find(item => item.id === file.scopeId)
    const account = await db.accounts.get(file.scopeId)
    if (!previous || !account || previous.name !== account.name || previous.institutionId !== account.institutionId)
      rejectStaleView()
    const institution = await db.institutions.get(account.institutionId)
    const original = catalogSnapshot?.institutions.find(item => item.id === account.institutionId)
    if (!original || !institution || original.name !== institution.name) rejectStaleView()
  }

  // Executar dentro de write(), sem reler os lançamentos dos CSVs.
  async function assertDeletionCurrent(fileId?: string) {
    const [ids, current] = await Promise.all([db.files.toCollection().primaryKeys(), readClassifications()])
    const persisted = new Set(ids)
    const sameTransaction = (id: string) =>
      JSON.stringify(current.transactions.get(id)) === JSON.stringify(classifications.transactions.get(id))
    const sameGroup = (id: string) =>
      JSON.stringify(current.counterparties.get(id)) === JSON.stringify(classifications.counterparties.get(id))

    if (fileId === undefined) {
      if (JSON.stringify(await readCatalog()) !== JSON.stringify(catalogSnapshot)
        || persisted.size !== arquivos.length || arquivos.some(file => !persisted.has(file.id))
        || current.transactions.size !== classifications.transactions.size
        || current.counterparties.size !== classifications.counterparties.size) rejectStaleView()
      for (const id of current.transactions.keys()) if (!sameTransaction(id)) rejectStaleView()
      for (const id of current.counterparties.keys()) if (!sameGroup(id)) rejectStaleView()
      return
    }

    await assertFileCurrent(fileId)
    if (dataError && (current.transactions.size || current.counterparties.size)) rejectStaleView()

    const groups = new Set<string>()
    for (const tx of rawTransactions) {
      if (tx.fileId !== fileId) continue
      if (!sameTransaction(tx.id)) rejectStaleView()
      const group = classificationGroup(tx)
      if (group) groups.add(group)
    }
    for (const group of groups) if (!sameGroup(group)) rejectStaleView()

    // Outra aba pode ter removido o último extrato que preservaria um padrão compartilhado.
    if (current.counterparties.size && arquivos.some(file => !persisted.has(file.id))) {
      for (const tx of rawTransactions) {
        if (persisted.has(tx.fileId)) continue
        const group = classificationGroup(tx)
        if (group && groups.has(group) && current.counterparties.has(group)) rejectStaleView()
      }
    }
  }

  async function removeFile(id: string): Promise<boolean> {
    if (loading) return false
    loading = true
    error = null
    try {
      await write(async () => {
        await assertDeletionCurrent(id)
        await deleteFile(id)
      })
      arquivos = arquivos.filter(file => file.id !== id)
      await loadData()
      return true
    } catch (cause) {
      error = `Não foi possível remover o arquivo. ${errorMessage(cause)}`
      return false
    } finally {
      finish()
    }
  }

  async function clearAll(): Promise<boolean> {
    if (loading) return false
    loading = true
    error = null
    try {
      generation = await write(async () => {
        await assertDeletionCurrent()
        await dbClearAll()
        return renewGeneration()
      }, true)
      classifications = emptyClassifications()
      rawTransactions = []
      arquivos = []
      fileScopes = indexFileScopes([])
      catalogSnapshot = { institutions: [], accounts: [] }
      falhasDeImportacao = []
      dataError = null
      return true
    } catch (cause) {
      error = `Não foi possível limpar a base local. ${errorMessage(cause)}`
      return false
    } finally {
      finish()
    }
  }

  void loadData().finally(() => {
    initialLoading = false
    finish()
  })

  return {
    watchGeneration,
    get stale() { return stale },
    get transacoes() { return transacoes },
    get transactions() { return transactions },
    get hasCatalog() { return !!catalogSnapshot?.institutions.length || !!catalogSnapshot?.accounts.length },
    get fileScopes() { return fileScopes },
    get classifications() { return classifications },
    classificationDraft,
    updateClassification,
    get arquivos() { return arquivos },
    get falhasDeImportacao() { return falhasDeImportacao },
    get loading() { return loading },
    get initialLoading() { return initialLoading },
    get dataError() { return dataError },
    get error() { return error },
    exportBackup: () => exclusive(() => exportBackup(assertCurrent)),
    inspectBackup,
    restoreBackup,
    processUpload,
    removeFile,
    clearAll,
  }
}

export const financeStore = createFinanceStore()
