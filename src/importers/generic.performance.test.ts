import { expect, it } from 'vitest'
import { inspectCsv } from './csv.inspection'
import { identifyFormat } from './detector'
import { identifiedHeader, identifiedTemplate } from './generic.fixtures'
import { suggestMapping } from './generic.mapping'
import { parseGenericCsv, previewGenericCsv } from './generic.parser'

it.each([10_000, 50_000])('processa %i lançamentos sintéticos sem perder linhas ou centavos', count => {
  const lines = Array.from({ length: count }, (_, i) =>
    `29/02/2024;"Compra; item ${i}";${i % 2 ? '-0,01' : '1.234,56'};Loja ☕;id-${i}`)
  const bytes = new TextEncoder().encode(['Extrato sintético', identifiedHeader, ...lines].join('\r\n'))
  const template = { ...identifiedTemplate, headerRowIndex: 1 }
  const start = performance.now()
  const inspection = inspectCsv(bytes)
  const detected = identifyFormat(inspection)
  const mapping = suggestMapping(inspection)
  const inspected = performance.now()
  const preview = previewGenericCsv(bytes, template)
  const previewed = performance.now()
  const transactions = parseGenericCsv(bytes, template)
  const parsed = performance.now()

  expect(detected.sourceType).toBe('generic')
  expect(mapping.amountColumn.suggested).toBe('Valor')
  expect(preview.errors).toEqual([])
  expect(preview.totals).toEqual({
    incomingCount: count / 2, incomingUnits: BigInt(count / 2) * 123456n,
    outgoingCount: count / 2, outgoingUnits: BigInt(count / 2),
  })
  expect(transactions).toHaveLength(count)
  expect(transactions[count - 1]).toMatchObject({ sourceLine: count + 2, direction: 'out', amount: '0.01' })
  console.info({ count, bytes: bytes.length, inspectionMs: Math.round(inspected - start),
    previewMs: Math.round(previewed - inspected), parseMs: Math.round(parsed - previewed) })
}, 30_000)
