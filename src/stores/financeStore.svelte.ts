import { indexFileScopes, UNSCOPED } from '../domain/scope'
import { openWorkbook, prepareSheet, type Sheet } from '../importers/xlsx'
import { fileHash } from '../utils/fileHash'
import { decodeCsv } from '../utils/encoding'
import { normalizeFingerprintText } from '../domain/fingerprint'
import { parseGenericCsv } from '../importers/generic.parser'
import type { GenericImportTemplate } from '../importers/generic.mapping'
import { readCatalog } from '../db/repositories/accounts.repo'
import type { BackupData } from '../backup/format'
import { localDecisions, readLocalData } from '../db/repositories/local.repo'
import { readDecisions, saveDecisions } from '../db/repositories/overlap.repo'
import { attachOrigins, buildLedger, localLedger, occurrences, type Decision } from '../overlap/ledger'
import { reviewGroups, samePreview, type ReviewGroup, type HistoryGroup } from '../overlap/review'
import type { Match } from '../overlap/detection'
import { liveQuery } from 'dexie'
import { readGeneration, renewGeneration } from '../db/generation'
import { nanoid } from 'nanoid'
import { AlreadyImportedError, runImportPipeline, type ImportPipelineInput, type ImportResult } from '../pipeline/import.pipeline'
import { parseInterCsv } from '../importers/inter.parser'
import { parseNubankCsv } from '../importers/nubank.parser'
import { inspectCsv } from '../importers/csv.inspection'
import { formatCsvIssues } from '../importers/csv.utils'
import { identifyFormat } from '../importers/detector'
import { clearAll as dbClearAll } from '../db/repositories/transactions.repo'
import { deleteFile } from '../db/repositories/files.repo'
import { classificationIndex, classificationTargetCurrent, readClassifications, saveClassification } from '../db/repositories/classification.repo'
import {
  classifyTransaction, emptyClassifications, classificationGroup, individualRule, inheritedRule, normalizeRule,
  type ClassificationTarget, type ClassificationRule,
} from '../analytics/classification'
import { exportBackup, prepareRestore, type PendingRestore } from '../db/repositories/backup.repo'
import { db } from '../db/db'
import type { Account, ImportedFile, Institution, Transaction } from '../domain/types'

export interface GenericOrigin {
  institution: Institution
  account: Account
  newInstitution: boolean
  newAccount: boolean
}

export interface TransacaoView {
  id: string
  data: string
  tipo: 'entrada' | 'saida'
  destinatario: string
  descricao: string
  original?: string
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
  resumo?: string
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
    original: tx.raw?.lancamento ? [tx.raw.lancamento, tx.raw.detalhes,
      tx.raw.documento && 'Documento ' + tx.raw.documento].filter(Boolean).join(' · ') : undefined,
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
  const linked = file.linkedRowCount ?? 0
  const traced = linked === 1 ? '1 linha vinculada' : `${linked} linhas vinculadas`
  const history = [accepted]
  if (linked) history.push(traced)
  if (ignoredRowCount && !linked) history.push(duplicates)
  if (possibleDuplicateCount) history.push(possibleDuplicateCount === 1 ? '1 coincidência' : `${possibleDuplicateCount} coincidências`)
  return {
    resumo: `${source} · ${lines} · Na importação, ${history.join(' · ')}`,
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
  let sources = $state.raw<ImportedFile[]>([])
  let decisions = $state.raw<Decision[]>([])
  let names = $state.raw(new Map<string, string>())
  const ledger = $derived(localLedger(rawTransactions, sources, decisions, classifications))
  const review = $derived(reviewGroups(rawTransactions, sources, decisions, classifications, names, ledger))
  const financial = $derived(ledger.projected)
  const transactions = $derived(classifications.transactions.size || classifications.counterparties.size
    ? financial.map(tx => classifyTransaction(tx, classifications))
    : financial)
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

  function display(data: BackupData) {
    const { transactions: txs, files, institutions: banks, accounts } = data
    const catalog = { institutions: banks, accounts }
    const rules = classificationIndex(data.settings)
    const saved = localDecisions(data)
    const incompatibleCount = txs.filter(tx => !hasCompatibleAmount(tx)).length
    catalogSnapshot = catalog
    fileScopes = indexFileScopes(files)
    const institutions = new Map(catalog.institutions.map(item => [item.id, item.name]))
    const accountNames = new Map(catalog.accounts.map(item =>
      [item.id, [institutions.get(item.institutionId), item.name].filter(Boolean).join(' · ')]))
    names = accountNames
    sources = files
    arquivos = files.map(file => fileToView(file, accountNames))
    if (incompatibleCount > 0) {
      decisions = []
      classifications = emptyClassifications()
      rawTransactions = []
      dataError = `A base contém ${incompatibleCount} lançamento(s) com formato monetário incompatível. Os saldos e lançamentos estão indisponíveis. Os dados continuam armazenados.`
      return
    }
    rawTransactions = attachOrigins(txs, files)
    decisions = saved
    classifications = rules
    // Valide também a projeção dentro do tratamento de erro de leitura.
    void financial
    dataError = null
  }

  async function loadData(): Promise<void> {
    try {
      const data = await db.transaction('rw', db.tables, async () => {
        const current = await readGeneration()
        if (initialLoading) generation = current
        else assertGeneration(current)
        return readLocalData()
      })
      display(data)
    } catch (cause) {
      decisions = []
      rawTransactions = []
      // Uma falha inicial não deve impedir a recuperação por backup se
      // ainda for possível identificar a base. Nenhuma linha foi exibida.
      if (initialLoading && generation === undefined)
        generation = await readGeneration().catch(() => undefined)
      dataError = `Não foi possível ler a base local. ${errorMessage(cause)}`
    }
  }

  // Só a ocorrência principal de cada ID é persistida em transactions.
  // Reexportações automáticas não mudam por si só o alvo da edição.
  function individualContext(tx: Transaction) {
    const rows = ledger.members(tx.id).map(({ origins, ...row }) => row)
    const files = new Set(rows.map(row => row.fileId))
    const owners = rows.filter(row => classifications.transactions.has(row.id))
    const group = classificationGroup(tx)
    return {
      generation, id: tx.id, rows,
      origins: sources.filter(f => files.has(f.id)).map(({ id, hash, scopeId }) => ({ id, hash, scopeId })),
      group, standard: group ? classifications.counterparties.get(group) : undefined,
      editedIds: owners.length ? owners.map(row => row.id) : [tx.id],
    }
  }

  // A aba pode reler a base entre abrir e salvar. A regra original identifica
  // o rascunho sem acrescentar campos à classificação nem reter editores fechados.
  const drafts = new WeakMap<ClassificationRule, string>()

  function classificationDraft(target: ClassificationTarget) {
    if (target.kind === 'counterparty') {
      return { rule: classifications.counterparties.get(target.id) ?? {}, inherited: {} as ClassificationRule, group: undefined }
    }
    const tx = financial.find(row => row.id === target.id)
    if (!tx) throw new Error('Lançamento indisponível.')
    const context = individualContext(tx)
    const id = context.group
    const group = id ? {
      target: { kind: 'counterparty', id } as const,
      count: financial.reduce((n, row) => n + Number(classificationGroup(row) === id), 0),
    } : undefined
    const rule = { ...individualRule(tx, classifications) }
    drafts.set(rule, JSON.stringify(context))
    return { rule, inherited: inheritedRule(tx, context.standard), group }
  }

  async function updateClassification(target: ClassificationTarget, rule: ClassificationRule, original?: ClassificationRule) {
    if (loading || dataError) throw new Error('Aguarde a leitura da base local.')
    const clean = normalizeRule(rule)
    const field = target.kind === 'transaction' ? 'transactions' : 'counterparties'
    loading = true
    try {
      let edited = [target]
      await write(async () => {
        const saved = await readDecisions()
        if (target.kind === 'transaction') {
          const tx = ledger.payment(target.id)
          if (!tx || tx.id !== target.id) rejectStaleView()
          const context = individualContext(tx)
          const draft = original && drafts.get(original)
          const ids = new Set(context.rows.map(row => row.id))
          const merges = (list: Decision[]) => list.flatMap(d => d.action === 'merge'
            ? d.pairs.filter(([a, b]) => ids.has(a) || ids.has(b)) : [])
          if ((draft && draft !== JSON.stringify(context))
            || JSON.stringify(merges(saved)) !== JSON.stringify(merges(decisions))
            || !await classificationTargetCurrent(context)) rejectStaleView()
          edited = context.editedIds.map(id => ({ kind: 'transaction', id }))
        } else if (JSON.stringify(saved) !== JSON.stringify(decisions)) {
          rejectStaleView()
        }
        const expected = original ?? classifications[field].get(edited[0].id) ?? {}
        for (const item of edited) await saveClassification(item, clean, expected)
      })
      // Só refletir a mudança depois do commit, sem reler todos os extratos.
      const rules = new Map(classifications[field])
      for (const item of edited) {
        if (Object.keys(clean).length) rules.set(item.id, clean)
        else rules.delete(item.id)
      }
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

  // A prévia de revisão inclui o contexto sequencial. Um terceiro arquivo
  // pode mudar a ambiguidade sem alterar nenhuma das duas linhas exibidas.
  async function changeReview(next: Decision[]) {
    return exclusive(async () => {
      await write(async () => {
        const [stored, files, rules, catalog, saved] = await Promise.all([
          db.transactions.toArray(), db.files.toArray(), readClassifications(), readCatalog(), readDecisions(),
        ])
        const rows = attachOrigins(stored, files)
        const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
        const sameRules = (a: Map<string, ClassificationRule>, b: Map<string, ClassificationRule>) =>
          a.size === b.size && [...a].every(([key, rule]) => same(rule, b.get(key)))
        if (!same(files, sources) || !same(catalog, catalogSnapshot) || !same(saved, decisions)
          || !sameRules(rules.transactions, classifications.transactions)
          || !sameRules(rules.counterparties, classifications.counterparties)
          || rows.length !== rawTransactions.length || rows.some((row, i) => !same(row, rawTransactions[i])))
          rejectStaleView()
        buildLedger(rows, files, next, rules)
        await saveDecisions(next)
      })
      decisions = next
    })
  }

  async function undoConflicts() {
    if (!ledger.recovery) return
    error = null
    try {
      await changeReview(ledger.recovery.next)
    } catch (cause) {
      error = errorMessage(cause)
    }
  }

  async function reviewOverlap(group: ReviewGroup, action: Decision['action'], pair?: Match) {
    const current = review.pending.find(g => g.pairs.length === group.pairs.length &&
      g.pairs.every((candidate, i) => samePreview(candidate, group.pairs[i])))
    if (ledger.recovery || dataError || !current || (pair && !current.pairs.some(p => p.left === pair.left && p.right === pair.right)))
      throw new Error('Sugestão desatualizada. Abra a revisão novamente.')
    if (action === 'merge' && current.conflict) throw new Error(current.conflict)
    const decision: Decision = {
      id: nanoid(), action,
      pairs: (pair ? [pair] : group.pairs).map(({ left, right }) => [left.id, right.id, left.fileId, right.fileId]),
    }
    await changeReview([...decisions, decision])
  }

  async function undoOverlap(group: HistoryGroup) {
    if (ledger.recovery || dataError || !review.history.some(d => d.id === group.id)) throw new Error('Decisão desatualizada. Abra a revisão novamente.')
    await changeReview(decisions.filter(d => d.id !== group.id))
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

  function importGeneric(file: File, template: GenericImportTemplate, origin: GenericOrigin, selected?: Pick<Sheet, 'name' | 'binary'>): Promise<ImportResult> {
    return exclusive(async () => {
      if (dataError || !catalogSnapshot) throw new Error('Não foi possível consultar a base local.')
      error = null
      // Fixe o rascunho confirmado antes da leitura assíncrona do arquivo.
      const { newInstitution, newAccount } = origin
      const bank = { id: origin.institution.id, name: origin.institution.name.trim() }
      const account = { id: origin.account.id, name: origin.account.name.trim(), institutionId: origin.account.institutionId }
      const id = template.trustedBankId && { ...template.trustedBankId }
      const mapping = { ...template, trustedBankId: id }
      if (!file.name.trim() || !bank.name || !account.name || bank.name !== mapping.bankName.trim()
        || ![bank.id, account.id].every(key => /^[a-zA-Z0-9_-]{21}$/.test(key))
        || account.institutionId !== bank.id || (newInstitution && !newAccount)
        || (id && (id.institutionId !== bank.id || id.accountId !== account.id))) {
        throw new Error('Confira o banco e a conta de origem do extrato.')
      }

      const expectedGeneration = generation
      const selection = selected && { name: selected.name, binary: selected.binary }
      const bytes = await file.arrayBuffer()
      const sheet = selection && (await openWorkbook(bytes)).sheets.find(s => s.name === selection.name && s.binary === selection.binary)
      if (selection && !sheet) throw new Error('A planilha mudou. Selecione o arquivo novamente.')
      const { transactions, hash } = sheet ? await prepareSheet(sheet, mapping) : {
        transactions: parseGenericCsv(bytes, mapping), hash: await fileHash(decodeCsv(bytes, mapping.encoding)),
      }
      if (!transactions.length) throw new Error('O arquivo não contém lançamentos.')
      const result = await write(async () => {
        if (generation !== expectedGeneration || selection &&
            (selection.name !== sheet?.name || selection.binary !== sheet.binary)) rejectStaleView()
        // Cadastro, extrato e lançamentos compartilham a mesma transação.
        const { institutions, accounts } = await readCatalog()
        const sameName = (a: string, b: string) => normalizeFingerprintText(a) === normalizeFingerprintText(b)
        if (newInstitution) {
          if (institutions.some(row => sameName(row.name, bank.name)))
            throw new Error('Este banco já existe. Selecione-o na lista ou recarregue a página.')
          await db.institutions.add(bank)
        } else if (!institutions.some(row => row.id === bank.id && row.name === bank.name)) {
          rejectStaleView()
        }
        if (newAccount) {
          if (accounts.some(row => row.institutionId === bank.id && sameName(row.name, account.name)))
            throw new Error('Esta conta já existe no banco. Selecione-a na lista ou recarregue a página.')
          await db.accounts.add(account)
        } else if (!accounts.some(row => row.id === account.id && row.institutionId === bank.id && row.name === account.name)) {
          rejectStaleView()
        }
        const name = sheet ? file.name + ' · ' + sheet.name : file.name
        return runImportPipeline({
          file: { id: nanoid(), name, hash, scopeId: account.id, sourceType: 'generic', uploadedAt: new Date().toISOString() },
          expectedGeneration, transactions,
        })
      }, true).catch(cause => {
        if (cause instanceof AlreadyImportedError) throw new AlreadyImportedError('Este arquivo já foi importado nesta conta ou sem conta identificada.')
        throw cause
      })
      await loadData()
      return result
    })
  }

  async function processUpload(fileList: FileList | readonly File[]): Promise<void> {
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
          }), true)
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
    if (!file || !shown || file.name !== shown.nome || file.scopeId !== fileScopes.get(fileId)
      || JSON.stringify(file) !== JSON.stringify(sources.find(row => row.id === fileId)))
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
    if (JSON.stringify(await readDecisions()) !== JSON.stringify(decisions)) rejectStaleView()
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
    const { root } = ledger
    const affected = new Set<string>()
    for (const tx of rawTransactions) {
      if (occurrences(tx).some(row => row.fileId === fileId)) affected.add(root(tx.id))
    }
    for (const tx of rawTransactions) {
      if (!affected.has(root(tx.id))) continue
      if (!sameTransaction(tx.id)) rejectStaleView()
      for (const origin of occurrences(tx)) {
        if (!persisted.has(origin.fileId)) rejectStaleView()
        const group = classificationGroup(origin)
        if (group) groups.add(group)
      }
    }
    for (const group of groups) if (!sameGroup(group)) rejectStaleView()

    // Outra aba pode ter removido o último extrato que preservaria um padrão compartilhado.
    if (current.counterparties.size && arquivos.some(file => !persisted.has(file.id))) {
      for (const tx of rawTransactions) {
        for (const origin of occurrences(tx)) {
          if (persisted.has(origin.fileId)) continue
          const group = classificationGroup(origin)
          if (group && groups.has(group) && current.counterparties.has(group)) rejectStaleView()
        }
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
      decisions = []
      sources = []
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
    get overlaps() { return ledger.recovery ? [] : review.pending },
    get overlapHistory() { return ledger.recovery ? [] : review.history },
    get suspendedPairs() { return ledger.recovery?.count ?? 0 },
    undoConflicts,
    reviewOverlap,
    undoOverlap,
    get stale() { return stale },
    get transacoes() { return transacoes },
    get transactions() { return transactions },
    get hasCatalog() { return !!catalogSnapshot?.institutions.length || !!catalogSnapshot?.accounts.length },
    get catalog() { return catalogSnapshot ?? { institutions: [], accounts: [] } },
    get fileScopes() { return fileScopes },
    get classifications() { return classifications },
    get ownershipConflict() { return ledger.ownershipConflict },
    get manualOwnershipConflict() { return !ledger.recovery && ledger.manualOwnershipConflict },
    classificationDraft,
    updateClassification,
    get arquivos() { return arquivos },
    get falhasDeImportacao() { return falhasDeImportacao },
    get loading() { return loading },
    get initialLoading() { return initialLoading },
    get dataError() { return dataError },
    get error() { return error },
    exportBackup: () => exclusive(() => exportBackup(assertCurrent, display)),
    transactionsForCsv: () => exclusive(async () => {
      await loadData()
      if (dataError) throw new Error(dataError)
      return transactions
    }),
    inspectBackup,
    restoreBackup,
    importGeneric,
    processUpload,
    removeFile,
    clearAll,
  }
}

export const financeStore = createFinanceStore()
