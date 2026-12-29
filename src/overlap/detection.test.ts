import { describe, expect, it } from 'vitest'
import type { ImportedFile, Transaction } from '../domain/types'
import { parseInterCsv } from '../importers/inter.parser'
import { parseNubankCsv } from '../importers/nubank.parser'
import { normalizeCounterparty } from '../normalization/counterparty'
import { normalizeDescription } from '../normalization/description'
import { balanceUnits, detectOverlaps, sourceLine, timeOfDay } from './detection'

function file(id: string, scopeId = '', sourceType: ImportedFile['sourceType'] = 'inter'): ImportedFile {
  return {
    id, name: id, scopeId, sourceType, hash: id, uploadedAt: '2025-01-01T00:00:00.000Z',
    rowCount: 0, validRowCount: 0, ignoredRowCount: 0,
  }
}

const files = [file('a'), file('b')]

function statement(fileId: string, items: string[], overrides: Partial<Transaction> = {}): Transaction[] {
  return items.map((description, i) => {
    const id = fileId + i
    return {
      id, fileId, fingerprint: id, sourceRowId: 'row-' + (i + 2), source: 'inter', currency: 'BRL',
      precision: 2, date: '2025-01-01', dateTs: Date.UTC(2025, 0, 1), direction: 'out', amountInUnits: 10000,
      description, descriptionNormalized: normalizeDescription(description),
      counterparty: description, counterpartyNormalized: normalizeCounterparty(description), ...overrides,
    }
  })
}

function compare(left: string[], right: string[]) {
  return detectOverlaps([...statement('a', left), ...statement('b', right)], files)
}

const items = ['Mercado', 'Farmácia', 'João', 'João', 'Uber']

describe('sequências de extratos', () => {
  it('reconhece a sobreposição parcial com duas transferências seguidas e preserva R$ 400', () => {
    const left = statement('a', items)
    const right = statement('b', [...items.slice(1), 'Restaurante'])
    const rows = [...left, ...right]
    const values = [82, 35, 100, 100, 23, 35, 100, 100, 23, 60]
    rows.forEach((tx, i) => { tx.amountInUnits = values[i] * 100 })
    const suggestions = detectOverlaps(rows.slice().reverse(), files)
    expect(suggestions).toEqual(detectOverlaps(rows, files.slice().reverse()))
    expect(suggestions).toEqual([{
      sequence: true, pairs: left.slice(1).map((tx, i) => ({ left: tx, right: right[i] })),
    }])
    const matches = new Set(suggestions[0].pairs.map(pair => pair.right))
    const projected = rows.filter(tx => !matches.has(tx))
    expect(projected.filter(tx => tx.description === 'João')).toHaveLength(2)
    expect(projected.reduce((n, tx) => n + BigInt(tx.amountInUnits), 0n)).toBe(40000n)
  })

  it('reconhece arquivos contidos e ordens opostas, com datas distintas e várias linhas no mesmo dia', () => {
    const left = statement('a', items)
    left[0].dateTs -= 86400000
    left[4].dateTs += 86400000
    const right = left.slice(1).reverse().map((tx, i) => ({
      ...tx, fileId: 'b', id: 'b' + i, sourceRowId: `row-${i + 2}`,
    }))
    const result = detectOverlaps([...left, ...right], files)
    expect(result).toHaveLength(1)
    expect(result[0].sequence).toBe(true)
    expect(result[0].pairs.map(p => p.right.id)).toEqual(['b3', 'b2', 'b1', 'b0'])
  })

  it('preserva multiplicidade para trechos de 1 a 128 pagamentos iguais nos dois sentidos', () => {
    for (let n = 1; n <= 128; n++) {
      const inner = ['Farmácia', ...Array<string>(n).fill('João'), 'Uber']
      const right = n % 2 ? inner.slice().reverse() : inner
      const result = compare(['Mercado', ...inner], [...right, 'Restaurante'])
      expect(result).toHaveLength(1)
      const [{ sequence, pairs }] = result
      expect(sequence).toBe(true)
      expect(new Set(pairs.map(p => p.left.id)).size).toBe(n + 2)
      expect(new Set(pairs.map(p => p.right.id)).size).toBe(n + 2)
      expect(pairs.filter(p => p.left.description === 'João')).toHaveLength(n)
    }
  })

  it('não escolhe um alinhamento entre repetições sem contexto distintivo ou com comprimentos diferentes', () => {
    const repeated = Array<string>(10000).fill('João')
    expect(compare(repeated, repeated)).toEqual([])
    expect(compare([...items, ...items], items)).toEqual([])
    const result = compare(items, ['Mercado', 'Farmácia', 'João', 'João', 'João', 'Uber'])
    expect(result.every(g => !g.sequence && g.pairs.length === 1)).toBe(true)
    expect(result.flatMap(g => g.pairs).map(p => p.left.description)).toEqual(['Mercado', 'Farmácia', 'Uber'])
  })

  it('não transpõe um registro ausente nem um cruzamento de posições no mesmo dia', () => {
    expect(compare(items, ['Mercado', 'Farmácia', 'Uber']).some(g => g.sequence)).toBe(false)
    const reordered = ['Farmácia', 'Mercado', 'João', 'João', 'Uber']
    expect(compare(items, reordered).some(g => g.sequence)).toBe(false)
    const left = statement('a', items)
    left[0].sourceRowId = 'sem-linha'
    const right = statement('b', items)
    expect(detectOverlaps([...left, ...right], files).some(g => g.sequence)).toBe(false)
    left[0].raw = { ordemImportacao: '1' }
    expect(detectOverlaps([...left, ...right], files)[0].sequence).toBe(true)
  })

  it('usa a contraparte mesmo quando descrições variam, sem enfraquecer as chaves financeiras', () => {
    const left = statement('a', items)
    const right = statement('b', items, { description: 'Pix enviado', descriptionNormalized: 'pix enviado' })
    expect(detectOverlaps([...left, ...right], files)[0].pairs).toHaveLength(items.length)
    for (const other of [
      { dateTs: left[0].dateTs + 86400000 }, { amountInUnits: 9999 }, { currency: 'USD' },
      { precision: 0 }, { direction: 'in' as const }, { counterpartyNormalized: 'outro' },
    ]) expect(detectOverlaps([left[0], { ...right[0], ...other }], files)).toEqual([])
    const description = { counterpartyNormalized: undefined, descriptionNormalized: 'pagamento da loja' }
    expect(detectOverlaps([{ ...left[0], ...description }, { ...right[0], ...description }], files))
      .toMatchObject([{ sequence: false }])
  })

  it('usa IDs já reconhecidos como contexto e exclui IDs divergentes das sugestões', () => {
    const left = statement('a', items)
    const right = statement('b', items)
    for (const tx of [left[0], right[0]]) tx.id = tx.bankTransactionId = 'conhecido'
    left[1].bankTransactionId = 'id1'
    right[1].bankTransactionId = 'id2'
    expect(detectOverlaps([...left, ...right], files)).toEqual([
      { sequence: false, pairs: [{ left: left[4], right: right[4] }] },
    ])
    right[1].bankTransactionId = undefined
    const result = detectOverlaps([...left, ...right], files)
    expect(result[0].pairs.map(pair => pair.left)).toEqual(left.slice(1))
  })

  it('considera três extratos em pares e limita o produto de chaves presentes em muitos arquivos', () => {
    const three = [...files, file('c')]
    const result = detectOverlaps(three.flatMap(f => statement(f.id, items)), three)
    expect(result.map(g => g.pairs.length)).toEqual([5, 5, 5])
    const many = Array.from({ length: 1000 }, (_, i) => file(String(i)))
    expect(detectOverlaps(many.flatMap(f => statement(f.id, ['Mercado'])), many)).toEqual([])
  })

  it('isola contas, fontes e instituições e limita sugestões genéricas a origens compatíveis', () => {
    const left = statement('a', items, { source: 'generic', bankName: 'BANCO A' })
    const right = statement('b', items, { source: 'generic', bankName: 'Banco A' })
    const unknown = [file('a', '', 'generic'), file('b', '', 'generic')]
    expect(detectOverlaps([...left, ...right], unknown)[0].sequence).toBe(true)
    expect(detectOverlaps([...left, ...right], [file('a', '1', 'generic'), file('b', '2', 'generic')])).toEqual([])
    expect(detectOverlaps([...left, ...right], [file('a', '1', 'generic'), unknown[1]])).toEqual([])
    expect(detectOverlaps([...left, ...statement('b', items)], [unknown[0], files[1]])).toEqual([])
    for (const tx of right) tx.bankName = 'Banco B'
    expect(detectOverlaps([...left, ...right], unknown)).toEqual([])
    for (const tx of [...left, ...right]) delete tx.bankName
    expect(detectOverlaps([...left, ...right], unknown)).toEqual([])
  })
})

describe('evidências físicas e opcionais', () => {
  it('preserva os registros originais com aspas multilinha nos dois layouts nativos', () => {
    const first = '01/01/2025;Pix;"Loja; ""Alfa""\r\nLtda";-1,00;1.234,56;12:01'
    const rows = parseInterCsv('Data Lançamento;Histórico;Descrição;Valor;Saldo;Horário\r\n' +
      first + '\r\n\r\n01/01/2025;Pix;Loja;-2,00;-0,01;25:00')
    const [a, b] = statement('a', ['Loja', 'Loja'])
    a.raw = rows[0].raw
    b.raw = rows[1].raw
    expect(a.raw?.linhaOriginal).toBe(first)
    expect([sourceLine(a), sourceLine(b)]).toEqual([2, 5])
    expect([balanceUnits(a), balanceUnits(b)]).toEqual([123456, -1])
    expect([timeOfDay(a), timeOfDay(b)]).toEqual(['12:01', undefined])
    const nuRow = '01/01/2025,-1.00,,"Mercado,\nLtda",23:59:59'
    const [nu] = parseNubankCsv('Data,Valor,Identificador,Descrição,Hora\n' + nuRow)
    expect(nu.raw?.linhaOriginal).toBe(nuRow)
    expect(timeOfDay({ ...a, raw: nu.raw })).toBe('23:59:59')
  })

  it('não sugere o mesmo pagamento com saldo ou horário contraditórios e aceita ausência dos dois', () => {
    const [left] = statement('a', ['João'], { raw: { saldoInter: '0,00', horario: '09:00' } })
    const [right] = statement('b', ['João'])
    expect(detectOverlaps([left, { ...right, raw: { saldoInter: '100,00' } }], files)).toEqual([])
    expect(detectOverlaps([left, { ...right, raw: { horario: '09:01' } }], files)).toEqual([])
    expect(detectOverlaps([left, right], files)).toHaveLength(1)
    expect(detectOverlaps([left, { ...right, raw: { saldoInter: 'indisponível' } }], files)).toHaveLength(1)
  })
})
