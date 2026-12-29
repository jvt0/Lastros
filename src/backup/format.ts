import { generationKey } from '../db/generation'
import { version } from '../../package.json'
import { UNSCOPED, conflictsWithHash, FileHashConflictError, validateStoredBankScope, validateFileScope } from '../domain/scope'
import type { Account, Institution, AppSetting, ImportedFile, ImportTemplate, Transaction } from '../domain/types'
import { buildBankFingerprint, buildPossibleDuplicateKey, buildTransactionFingerprint } from '../domain/fingerprint'
import { normalizeCounterparty } from '../normalization/counterparty'
import { normalizeDescription } from '../normalization/description'
import { classificationGroup, normalizeRule, type ClassificationRule } from '../analytics/classification'
import { sourcePositions } from '../overlap/detection'
import { attachOrigins, buildLedger, decisionsKey, parseDecisions, sameAmounts } from '../overlap/ledger'
import { trustedId } from '../normalization/bankId'
import { classificationIndex, classificationPrefixes as prefixes } from '../db/repositories/classification.repo'

export interface BackupData {
  institutions: Institution[]
  accounts: Account[]
  files: ImportedFile[]
  transactions: Transaction[]
  templates: ImportTemplate[]
  settings: AppSetting[]
}

const format = 'lastros-backup'
export function hasOverlapData(data: BackupData) {
  return data.settings.some(s => s.key === decisionsKey) || data.files.some(f => f.linkedRowCount !== undefined || f.linkedRows !== undefined)
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fields(value: unknown, allowed: string[], label: string) {
  check(record(value) && Object.keys(value).every(k => allowed.includes(k)), label + ' inválido ou incompatível.')
}

function text(value: unknown) {
  return typeof value === 'string' && value.trim().length > 0
}

function count(value: number) {
  return Number.isSafeInteger(value) && value >= 0
}

function timestamp(value: string) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === (value.length === 20 ? value.slice(0, -1) + '.000Z' : value)
}

function unique(keys: Set<string>, key: string) {
  check(text(key) && !keys.has(key), 'Identificador ausente ou duplicado no backup.')
  keys.add(key)
}

function validateTemplate(t: ImportTemplate) {
  const columns = [t.amountColumn, t.creditColumn, t.debitColumn, t.counterpartyColumn]
  check(text(t.name) && count(t.headerRowIndex) && text(t.descriptionColumn) && text(t.dateColumn)
    && columns.every(v => v === undefined || text(v))
    && (t.amountColumn || (t.creditColumn && t.debitColumn))
    && [',', ';', '\t'].includes(t.delimiter) && [',', '.'].includes(t.decimalSeparator)
    && ['dd/MM/yyyy', 'yyyy-MM-dd', 'MM/dd/yyyy'].includes(t.dateFormat)
    && typeof t.negativeMeansOutflow === 'boolean', 'Modelo de importação inválido.')
}

const transactionFields = [
  'id', 'fileId', 'source', 'date', 'dateTs', 'amountInUnits', 'currency', 'precision', 'direction',
  'description', 'descriptionNormalized', 'sourceRowId', 'bankTransactionId', 'counterparty',
  'counterpartyNormalized', 'bankName', 'ownTransfer', 'category', 'tags', 'fingerprint', 'possibleDuplicateKey', 'raw',
]

function validateTransaction(tx: Transaction, file: ImportedFile | undefined) {
  check(file && file.sourceType === tx.source, 'Transação sem extrato correspondente.')
  check(Number.isSafeInteger(tx.amountInUnits) && tx.amountInUnits > 0 && tx.currency === 'BRL'
    && tx.precision === 2 && ['in', 'out'].includes(tx.direction), 'Valor monetário ou direção inválidos.')
  check(typeof tx.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(tx.date)
    && Date.parse(tx.date) === tx.dateTs && new Date(tx.dateTs).toISOString().slice(0, 10) === tx.date,
    'Data de lançamento inválida.')
  check(typeof tx.description === 'string' && normalizeDescription(tx.description) === tx.descriptionNormalized
    && text(tx.sourceRowId) && (tx.bankTransactionId === undefined || text(tx.bankTransactionId))
    && [tx.counterparty, tx.bankName].every(v => v === undefined || typeof v === 'string')
    && normalizeCounterparty(tx.counterparty) === tx.counterpartyNormalized
    && (tx.ownTransfer === undefined || typeof tx.ownTransfer === 'boolean')
    && (tx.raw === undefined || (record(tx.raw) && Object.values(tx.raw).every(v => typeof v === 'string'))),
    'Dados do lançamento inválidos.')
  if (tx.raw) validateJson(tx.raw)
  check(tx.category !== null, 'Categoria inválida.')
  normalizeRule({ category: tx.category, tags: tx.tags })
  const expected = tx.bankTransactionId
    ? buildBankFingerprint(tx.source, tx.bankTransactionId) : buildTransactionFingerprint(tx)
  check(tx.id === tx.fingerprint && tx.fingerprint === expected
    && (tx.possibleDuplicateKey === undefined || tx.possibleDuplicateKey === buildPossibleDuplicateKey(tx)),
    'Identidade de lançamento inconsistente.')
}

// Configurações são tipadas como unknown no banco. Não descarte silenciosamente
// campos ou valores que não possam passar pelo JSON sem perda.
function validateJson(value: unknown, depth = 0): void {
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value)) return
  check(depth < 64, 'Dados muito aninhados ou circulares.')
  if (Array.isArray(value)) {
    for (const item of value) validateJson(item, depth + 1)
    return
  }
  check(record(value) && Object.getPrototypeOf(value) === Object.prototype, 'Configuração incompatível com JSON.')
  for (const [key, item] of Object.entries(value)) {
    check(!['__proto__', 'prototype', 'constructor'].includes(key), 'Chave de configuração inválida.')
    validateJson(item, depth + 1)
  }
}

function validateSettings(settings: AppSetting[], ids: Set<string>, groups: Set<string>) {
  const keys = new Set<string>()
  let defaults = 0
  let exceptions = 0
  for (const item of settings) {
    fields(item, ['key', 'value'], 'Registro de configuração')
    unique(keys, item.key)
    check(item.key !== generationKey, 'Identificador local indevido no backup.')
    check('value' in item, 'Configuração incompleta.')
    validateJson(item.value)
    if (!item.key.startsWith('classification:')) continue
    fields(item.value, ['category', 'tags', 'excludedTags'], 'Registro de classificação')
    const value = item.value as ClassificationRule
    const rule = normalizeRule(value)
    check(Object.keys(rule).length && rule.category === value.category
      && JSON.stringify(rule.tags) === JSON.stringify(value.tags)
      && JSON.stringify(rule.excludedTags) === JSON.stringify(value.excludedTags),
      'Classificação vazia ou inconsistente.')
    if (item.key.startsWith(prefixes.transaction)) {
      check(ids.has(item.key.slice(prefixes.transaction.length)), 'Classificação sem lançamento correspondente.')
      exceptions++
    } else {
      check(item.key.startsWith(prefixes.counterparty) && groups.has(item.key.slice(prefixes.counterparty.length))
        && rule.category !== null && !rule.excludedTags, 'Padrão de contraparte inválido ou sem vínculo.')
      defaults++
    }
  }
  return { defaults, exceptions }
}

function validateCatalog(data: BackupData) {
  check(Array.isArray(data.institutions) && Array.isArray(data.accounts), 'Cadastro de contas incompleto.')
  const institutions = new Set<string>()
  const accounts = new Map<string, Account>()
  const validEntry = (item: Institution) => text(item.id) && /^[a-zA-Z0-9_-]{21}$/.test(item.id)
    && text(item.name) && item.name === item.name.trim()
  for (const institution of data.institutions) {
    fields(institution, ['id', 'name'], 'Instituição')
    check(validEntry(institution), 'Instituição inválida.')
    unique(institutions, institution.id)
  }
  for (const account of data.accounts) {
    fields(account, ['id', 'name', 'institutionId'], 'Conta')
    check(validEntry(account) && !accounts.has(account.id) && institutions.has(account.institutionId),
      'Conta inválida, duplicada ou sem instituição correspondente.')
    accounts.set(account.id, account)
  }
  return accounts
}

export function validateData(data: BackupData, formatVersion: number) {
  const legacy = formatVersion === 1
  const traced = formatVersion === 3
  const tables = ['files', 'transactions', 'templates', 'settings']
  if (!legacy) tables.push('institutions', 'accounts')
  fields(data, tables, 'Conjunto de dados')
  check([data.files, data.transactions, data.templates, data.settings].every(Array.isArray), 'Backup incompleto.')
  const accounts = legacy ? new Map<string, Account>() : validateCatalog(data)
  const templates = new Set<string>()
  for (const t of data.templates) {
    fields(t, ['id', 'name', 'delimiter', 'headerRowIndex', 'dateColumn', 'amountColumn', 'creditColumn',
      'debitColumn', 'descriptionColumn', 'counterpartyColumn', 'dateFormat', 'decimalSeparator', 'negativeMeansOutflow'], 'Modelo')
    unique(templates, t.id)
    validateTemplate(t)
  }
  const files = new Map<string, ImportedFile>()
  const hashes = new Map<string, Set<string>>()
  const counts = new Map<string, number>()
  const fileFields = ['id', 'name', 'sourceType', 'hash', 'uploadedAt', 'rowCount', 'validRowCount',
    'ignoredRowCount', 'possibleDuplicateCount', 'templateId', 'notes']
  if (!legacy) fileFields.push('scopeId')
  if (traced) fileFields.push('linkedRowCount', 'linkedRows')
  for (const f of data.files) {
    fields(f, fileFields, 'Extrato')
    check(typeof f.hash === 'string' && /^[0-9a-f]{64}$/.test(f.hash), 'Hash SHA-256 do extrato inválido.')
    const scope = legacy ? UNSCOPED : f.scopeId
    if (!legacy) validateFileScope(f, accounts.get(scope))
    const used = hashes.get(f.hash) ?? new Set<string>()
    if (conflictsWithHash(used, scope)) throw new FileHashConflictError()
    used.add(scope)
    hashes.set(f.hash, used)
    check(text(f.id) && !files.has(f.id) && text(f.name) && timestamp(f.uploadedAt)
      && ['generic', 'inter', 'nubank'].includes(f.sourceType)
      && [f.rowCount, f.validRowCount, f.ignoredRowCount].every(count)
      && (f.linkedRowCount === undefined || (count(f.linkedRowCount) && f.linkedRowCount <= f.ignoredRowCount))
      && f.rowCount === f.validRowCount + f.ignoredRowCount
      && (f.possibleDuplicateCount === undefined || (count(f.possibleDuplicateCount) && f.possibleDuplicateCount <= f.validRowCount))
      && (f.templateId === undefined || templates.has(f.templateId))
      && (f.notes === undefined || typeof f.notes === 'string'), 'Extrato inválido, duplicado ou sem modelo correspondente.')
    files.set(f.id, f)
  }
  const ids = new Set<string>()
  const groups = new Set<string>()
  let first = ''
  let last = ''
  const byId = new Map<string, Transaction>()
  const positions = new Set<string>()
  const bankRows = new Map<string, number>()
  function recordOrigin(tx: Transaction) {
    counts.set(tx.fileId, (counts.get(tx.fileId) ?? 0) + 1)
    const group = classificationGroup(tx)
    if (group) groups.add(group)
    if (traced) {
      const { index, row, ordinal } = sourcePositions(tx)
      check(tx.raw?.indexNoArquivo === undefined || index !== undefined, 'Índice de linha inválido no extrato.')
      // Os parsers nativos usam row-N como linha física. Um ID genérico
      // ou histórico pode ser opaco, mesmo quando contém apenas dígitos.
      const nativeRow = tx.source === 'generic' ? undefined : row
      check(index === undefined || nativeRow === undefined || index === nativeRow,
        'Linha de origem incompatível com o índice no extrato.')
      const key = JSON.stringify([tx.fileId, index ?? nativeRow ?? tx.sourceRowId])
      check(!positions.has(key), 'Linha vinculada mais de uma vez no extrato.')
      positions.add(key)
      // Sem linha física, o motor estruturado registra a ordem recebida.
      // A primeira transação não é necessariamente a primeira linha do CSV.
      if (tx.raw?.ordemImportacao !== undefined) {
        const orderKey = JSON.stringify([tx.fileId, 'ordem', ordinal])
        check(ordinal !== undefined && !positions.has(orderKey), 'Ordem de importação inválida ou repetida no extrato.')
        positions.add(orderKey)
      }
    }
  }
  for (const tx of data.transactions) {
    fields(tx, transactionFields, 'Lançamento')
    unique(ids, tx.id)
    const file = files.get(tx.fileId)
    validateTransaction(tx, file)
    if (!legacy && file?.sourceType === 'generic' && tx.bankTransactionId)
      validateStoredBankScope(file.scopeId, tx.bankTransactionId, accounts)
    recordOrigin(tx)
    if (tx.bankTransactionId && trustedId(tx.bankTransactionId) === tx.bankTransactionId &&
      (tx.source !== 'generic' || file?.scopeId)) bankRows.set(tx.fileId, (bankRows.get(tx.fileId) ?? 0) + 1)
    byId.set(tx.id, tx)
    if (!first || tx.date < first) first = tx.date
    if (tx.date > last) last = tx.date
  }
  for (const f of files.values()) {
    if (f.linkedRows !== undefined) {
      check(Array.isArray(f.linkedRows) && f.linkedRows.length && f.linkedRows.length <= (f.linkedRowCount ?? 0),
        'Contagem de vínculos inválida.')
      const linked = new Set<string>()
      for (const origin of f.linkedRows) {
        fields(origin, transactionFields, 'Origem')
        validateTransaction(origin, f)
        const tx = byId.get(origin.id)
        check(origin.fileId === f.id && tx && tx.fileId !== f.id && !linked.has(tx.id) && sameAmounts(tx, origin)
          && files.get(tx.fileId)?.scopeId === f.scopeId && (tx.source !== 'generic' || f.scopeId)
          && tx.bankTransactionId && trustedId(tx.bankTransactionId) === tx.bankTransactionId,
          'Origem duplicada ou incompatível com o lançamento.')
        linked.add(tx.id)
        recordOrigin(origin)
      }
    }
    const promoted = (f.linkedRowCount ?? 0) - (f.linkedRows?.length ?? 0)
    check(promoted <= (bankRows.get(f.id) ?? 0), 'Origem promovida sem identificação bancária.')
    check((counts.get(f.id) ?? 0) === f.validRowCount + (f.linkedRowCount ?? 0), 'Quantidade de lançamentos incompatível com o extrato.')
  }
  const stats = validateSettings(data.settings, ids, groups)
  const entry = data.settings.find(s => s.key === decisionsKey)
  check(!entry || traced, 'Decisões incompatíveis com a versão do backup.')
  const transactions = entry ? buildLedger(attachOrigins(data.transactions, data.files), data.files, parseDecisions(entry.value),
    classificationIndex(data.settings)).projected.length : ids.size
  return { files: files.size, transactions, first, last, ...stats }
}

// Adler-32 sobre o JSON UTF-8 detecta corrupção acidental, sem autenticar a origem.
function checksum(value: unknown) {
  let a = 1
  let b = 0
  for (const byte of new TextEncoder().encode(JSON.stringify(value))) {
    a = (a + byte) % 65521
    b = (b + a) % 65521
  }
  return (b * 65536 + a).toString(16).padStart(8, '0')
}

export function encodeBackup(data: BackupData) {
  const formatVersion = hasOverlapData(data) ? 3 : 2
  validateData(data, formatVersion)
  const payload = { format, formatVersion, appVersion: version, generatedAt: new Date().toISOString(), data }
  return JSON.stringify({ ...payload, checksum: checksum(payload) })
}

export function decodeBackup(json: string) {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new Error('JSON inválido ou corrompido. Selecione um backup do Lastros.')
  }
  check(record(parsed) && parsed.format === format, 'O arquivo não é um backup do Lastros.')
  check(parsed.formatVersion === 1 || parsed.formatVersion === 2 || parsed.formatVersion === 3, 'Versão de backup incompatível com este Lastros.')
  fields(parsed, ['format', 'formatVersion', 'appVersion', 'generatedAt', 'data', 'checksum'], 'Backup')
  const { checksum: saved, ...payload } = parsed
  const { generatedAt, appVersion } = payload
  check(typeof generatedAt === 'string' && timestamp(generatedAt) && text(appVersion), 'Metadados de backup inválidos.')
  const data = payload.data as BackupData
  const legacy = parsed.formatVersion === 1
  const summary = validateData(data, parsed.formatVersion)
  check(saved === checksum(payload), 'Backup alterado ou corrompido. Selecione o arquivo original.')
  // Não modificar os dados v1 antes de validar os campos, hashes globais e checksum originais.
  const converted: BackupData = legacy
    ? { ...data, institutions: [], accounts: [], files: data.files.map(file => ({ ...file, scopeId: UNSCOPED })) }
    : data
  const preview = {
    generatedAt, ...summary, institutions: converted.institutions.length, accounts: converted.accounts.length,
  }
  return { data: converted, preview }
}
