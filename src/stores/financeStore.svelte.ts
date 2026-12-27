import { nanoid } from 'nanoid'
import { AlreadyImportedError, runImportPipeline, type ImportPipelineInput } from '../pipeline/import.pipeline'
import { findInterHeader, parseInterCsv } from '../importers/inter.parser'
import { parseNubankCsv } from '../importers/nubank.parser'
import { normalizeFingerprintText } from '../domain/fingerprint'
import { clearAll as dbClearAll } from '../db/repositories/transactions.repo'
import { deleteFile } from '../db/repositories/files.repo'
import { db } from '../db/db'
import type { ImportedFile, SourceType, Transaction } from '../domain/types'

export interface TransacaoView {
  id: string
  data: string
  tipo: 'entrada' | 'saida'
  destinatario: string
  descricao: string
  valorEmCentavos: number
  banco_origem: string
  propria: boolean
}

export interface ArquivoView {
  id: string
  nome: string
  meta: string
  status: 'ok' | 'warn' | 'err'
}

async function sha256(text: string): Promise<string> {
  const data = new TextEncoder().encode(text)
  const buf = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(buf), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function detectSource(csvText: string): SourceType | null {
  const lines = csvText.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)
  const firstLine = lines.find(line => line.trim()) ?? ''
  const cells = normalizeFingerprintText(firstLine).split(',').map(cell => cell.trim().replace(/^"|"$/g, ''))
  const nubankColumns = ['data', 'valor', 'identificador', 'descricao']
  if (nubankColumns.filter(column => cells.includes(column)).length >= 2) return 'nubank'
  if (findInterHeader(lines) !== -1) return 'inter'
  return null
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
  }
}

function fileToView(file: ImportedFile): ArquivoView {
  const source = file.sourceType === 'inter' ? 'Inter' : file.sourceType === 'nubank' ? 'Nubank' : 'Genérico'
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
  let transacoes = $state<TransacaoView[]>([])
  let rawTransactions = $state<Transaction[]>([])
  let arquivos = $state<ArquivoView[]>([])
  let falhasDeImportacao = $state<ArquivoView[]>([])
  let loading = $state(true)
  let initialLoading = $state(true)
  let dataError = $state<string | null>(null)
  let error = $state<string | null>(null)

  async function loadData(): Promise<void> {
    try {
      const [txs, files] = await db.transaction('r', [db.transactions, db.files], () =>
        Promise.all([db.transactions.toArray(), db.files.toArray()])
      )
      const incompatibleCount = txs.filter(tx => !hasCompatibleAmount(tx)).length
      arquivos = files.map(fileToView)
      if (incompatibleCount > 0) {
        transacoes = []
        rawTransactions = []
        dataError = `A base contém ${incompatibleCount} lançamento(s) com formato monetário incompatível. Os saldos e lançamentos estão indisponíveis. Os dados continuam armazenados.`
        return
      }
      const ordered = txs.sort((a, b) => b.dateTs - a.dateTs)
      rawTransactions = ordered
      transacoes = ordered.map(txToView)
      dataError = null
    } catch (cause) {
      dataError = `Não foi possível ler a base local. ${errorMessage(cause)}`
    }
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
          const source = detectSource(text)
          if (!source) throw new Error('Linha 1 — cabeçalho não reconhecido. Selecione um CSV do Inter ou Nubank.')

          const parse = source === 'inter' ? parseInterCsv : parseNubankCsv
          const transactions = parse(text, file.name)
          if (transactions.length === 0) throw new Error('O arquivo não contém lançamentos.')

          const importedFile: ImportPipelineInput['file'] = {
            id: nanoid(),
            name: file.name,
            sourceType: source,
            hash: await sha256(text.replace(/^\uFEFF/, '').replace(/\r/g, '')),
            uploadedAt: new Date().toISOString(),
          }

          saving = true
          const result = await runImportPipeline({
            file: importedFile,
            transactions,
            options: { dateFormat: 'dd/MM/yyyy' },
          })
          // O resultado pode ser exibido mesmo se a releitura da base falhar.
          arquivos = [...arquivos, fileToView({
            ...importedFile,
            rowCount: result.totalCount,
            validRowCount: result.newCount,
            ignoredRowCount: result.duplicateCount,
            possibleDuplicateCount: result.possibleDuplicateCount,
          })]
        } catch (cause) {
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
      loading = false
    }
  }

  async function removeFile(id: string): Promise<boolean> {
    if (loading) return false
    loading = true
    error = null
    try {
      await deleteFile(id)
      arquivos = arquivos.filter(file => file.id !== id)
      await loadData()
      return true
    } catch (cause) {
      error = `Não foi possível remover o arquivo. ${errorMessage(cause)}`
      return false
    } finally {
      loading = false
    }
  }

  async function clearAll(): Promise<boolean> {
    if (loading) return false
    loading = true
    error = null
    try {
      await dbClearAll()
      transacoes = []
      rawTransactions = []
      arquivos = []
      falhasDeImportacao = []
      dataError = null
      return true
    } catch (cause) {
      error = `Não foi possível limpar a base local. ${errorMessage(cause)}`
      return false
    } finally {
      loading = false
    }
  }

  void loadData().finally(() => {
    initialLoading = false
    loading = false
  })

  return {
    get transacoes() { return transacoes },
    get transactions() { return rawTransactions },
    get arquivos() { return arquivos },
    get falhasDeImportacao() { return falhasDeImportacao },
    get loading() { return loading },
    get initialLoading() { return initialLoading },
    get dataError() { return dataError },
    get error() { return error },
    processUpload,
    removeFile,
    clearAll,
  }
}

export const financeStore = createFinanceStore()
