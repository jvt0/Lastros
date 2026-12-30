import { normalizeFingerprintText } from '../domain/fingerprint'
import type { SourceType } from '../domain/types'
import type { CsvInput } from '../utils/encoding'
import { columnRole, isAmountSample, isBalanceColumn, isDateSample } from './csv.columns'
import { inspectCsv, type CsvInspection, type CsvOptions } from './csv.inspection'
import { interHeaders } from './inter.parser'
import { nubankHeaders } from './nubank.parser'

export type DetectionResult = {
  sourceType: SourceType | 'unknown'
  confidence: number
  suspectedNative?: 'nubank' | 'inter'
}

export function identifyFormat(csv: CsvInspection): DetectionResult {
  if (csv.sheetName) return { sourceType: 'generic', confidence: 1 }
  const names = new Set(csv.headers.map(normalizeFingerprintText))
  const matches = (headers: readonly string[]) => headers.filter(h => names.has(normalizeFingerprintText(h))).length
  const inter = matches(interHeaders)
  const nubank = matches(nubankHeaders)
  const valid = !names.has('') && names.size === csv.headers.length
  const unknown = { sourceType: 'unknown', confidence: 0 } as const

  // A assinatura completa tem precedência sobre pistas em colunas adicionais.
  if (valid && csv.delimiter === ';' && inter === interHeaders.length) return { sourceType: 'inter', confidence: 1 }
  if (valid && csv.delimiter === ',' && nubank === nubankHeaders.length) return { sourceType: 'nubank', confidence: 1 }

  // Data, Valor e Descrição por si só não identificam uma instituição.
  if (names.has('identificador') && (nubank === nubankHeaders.length || (csv.delimiter === ',' && nubank >= 3))) {
    return { ...unknown, suspectedNative: 'nubank' }
  }
  if ((names.has('data lancamento') && inter >= 3) ||
      (inter >= 3 && names.has('saldo') && names.has('historico'))) {
    return { ...unknown, suspectedNative: 'inter' }
  }

  if (csv.errors.length || !csv.rows.length) return unknown
  const roles = csv.headers.map(columnRole)
  const known = roles.includes('dateColumn') && roles.some(r =>
    r === 'amountColumn' || r === 'creditColumn' || r === 'debitColumn')
  const numeric = csv.headers.map((h, i) => !isBalanceColumn(h) && roles[i] !== 'idColumn')
  const sample = csv.rows.slice(0, 10).some(({ cells }) => cells.some(isDateSample) &&
    cells.some((value, i) => numeric[i] && isAmountSample(value)))
  return known || sample ? { sourceType: 'generic', confidence: 0.7 } : unknown
}

export function detectImporter(input: CsvInput, options?: CsvOptions): DetectionResult {
  return identifyFormat(inspectCsv(input, options))
}
