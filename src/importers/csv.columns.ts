/// <reference lib="es2022.intl" />
import { normalizeFingerprintText } from '../domain/fingerprint'

const names = {
  dateColumn: ['data', 'dia', 'data lancamento', 'data de lancamento', 'data da transacao', 'date', 'transaction date', 'posting date'],
  descriptionColumn: ['descricao', 'historico', 'lancamento', 'detalhes', 'memo', 'description', 'details', 'narrative'],
  amountColumn: ['valor', 'valor lancamento', 'valor da transacao', 'montante', 'quantia', 'amount', 'transaction amount'],
  creditColumn: ['credito', 'creditos', 'entrada', 'entradas', 'credit', 'deposit'],
  debitColumn: ['debito', 'debitos', 'saida', 'saidas', 'debit', 'withdrawal'],
  counterpartyColumn: ['contraparte', 'favorecido', 'destinatario', 'pagador', 'counterparty', 'payee', 'merchant'],
  directionColumn: ['direcao', 'direction', 'd c', 'c d', 'dc', 'cd', 'debito credito', 'credito debito', 'debit credit', 'credit debit'],
  typeColumn: ['natureza', 'tipo', 'tipo de movimento', 'tipo de transacao', 'type', 'transaction type'],
  idColumn: ['identificador', 'id', 'id transacao', 'transaction id', 'reference', 'referencia'],
}

export type ColumnRole = keyof typeof names | 'currencyColumn'

// A normalização serve para classificar rótulos, nunca para serializar IDs.
function words(header: string) {
  const spaced = header.replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').replace(/([a-z])([A-Z])/g, '$1 $2')
  return normalizeFingerprintText(spaced).replace(/[^a-z0-9]+/g, ' ').trim()
}

export function columnRole(header: string): ColumnRole | undefined {
  const name = words(header.replace(/(^|[^a-z])R\$/gi, '$1')).replace(/ (?:em )?(?:brl|reais)$/, '')
  if (/\b(?:moeda|divisas?|currency|ccy)\b/.test(name)) return 'currencyColumn'
  if (/^(?:sinal|sign)\b|\b(?:d c|c d|debito credito|credito debito)\b/.test(name)) return 'directionColumn'
  const role = (Object.keys(names) as (keyof typeof names)[]).find(key => names[key].includes(name))
  if (role) return role
  if (/^(?:tipo|natureza) (?:d[aeo] )?(?:operacao|movimento|transacao|lancamento)$/.test(name)) return 'typeColumn'
  if (/^(?:valor (?:de )?)?(?:creditos?|credit|entradas?)\b/.test(name)) return 'creditColumn'
  if (/^(?:valor (?:de )?)?(?:debitos?|debit|saidas?)\b/.test(name)) return 'debitColumn'
  if (/^(?:valor|amount)\b/.test(name)) return 'amountColumn'
}

export function isBalanceColumn(header: string) {
  return /\b(?:saldos?|balances?|(?:sub )?(?:total|totais)|subtotals?|subtotais|totaliza(?:cao|dor|do)|soma|sum|acumulad[oa]s?|cumulative|agregad[oa]s?|aggregate|media|average)\b/.test(words(header))
}

export function isAggregateRowMarker(value: string, header: string) {
  const label = normalizeFingerprintText(value).replace(/[_-]+/g, ' ')
  return /\b(?:saldos?|balances?|sub ?totals?|sub ?totais)\b|^[^a-z0-9]*(?:total|totais|totalizacao|soma|sum|acumulado)\b/.test(label)
    && columnRole(header) !== 'idColumn'
}

const currencies = new Set(Intl.supportedValuesOf?.('currency') ??
  ['USD', 'EUR', 'GBP', 'JPY', 'ARS', 'CAD', 'AUD', 'CHF', 'CNY', 'MXN'])
currencies.delete('BRL')

/** Uma amostra numérica não determina moeda, escala ou se a coluna contém totais. */
export function unitIssue(header: string): string | undefined {
  const label = words(header)
  if (/\b(?:centavos?|cents?|centimos?|mil|milhares|milhoes|thousands?|millions?|minor units?|in units|em unidades)\b/.test(label)) {
    return 'Escala monetária incompatível. Informe o valor em reais, sem conversão de escala.'
  }
  if (/\p{Sc}/u.test(header.replace(/(^|[^a-z])R\$/gi, '$1')) ||
      /\b(?:dolares|dolar|dollars?|euros?|libras?|pounds?|pesos?|ienes?|yen|bitcoin|btc|xau|xag|xxx)\b/.test(label) ||
      label.split(' ').some(token => currencies.has(token.toUpperCase()))) {
    return 'Moeda incompatível. Somente valores em BRL são aceitos.'
  }
}

// Um titular chamado “Mercado Mil” não declara escala. Exigir contexto
// monetário, inclusive quando o rótulo e a unidade ocupam células distintas.
export function preambleUnitIssue(cells: string[]) {
  for (const [index, cell] of cells.entries()) {
    const text = normalizeFingerprintText(cell).replace(/_/g, ' ')
    const start = text.search(/\b(?:valor(?:es)?|montantes?|quantias?|amounts?|unidade|units?|escala|moeda|divisa|currency|ccy)\b/)
    if (start === -1) continue
    const declaration = text.slice(start)
    const issue = unitIssue(declaration) ?? unitIssue(cells[index + 1] ?? '')
    if (issue) return issue
  }
}

export function monetaryColumnIssue(header: string): string | undefined {
  if (isBalanceColumn(header)) return 'Saldo, subtotal ou agregado não representa o valor de uma movimentação.'
  const role = columnRole(header)
  if (role && role !== 'amountColumn' && role !== 'creditColumn' && role !== 'debitColumn') {
    return 'Esta coluna não representa um valor monetário.'
  }
  // Uma sequência numérica de documento não é um valor. Preserve rótulos
  // monetários explícitos, como “Crédito em conta”.
  if (!role && /\b(?:doc|documentos?|agencia|conta|codigo|numero|identificador|protocolo|cpf|cnpj|referencia|id|nsu)\b/.test(words(header))) {
    return 'Uma coluna de identificação não pode representar o valor do lançamento.'
  }
  return unitIssue(header)
}

export function isDateSample(value: string) {
  return /^(?:\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})$/.test(value)
}

// Apenas indício para localizar a tabela. A validação financeira exige o formato explícito.
export function isAmountSample(value: string) {
  return /^(?:[+-]?(?:R\$\s*)?|R\$\s*[+-])\d[\d.,]*$/.test(value)
}

export const isBalanceLabel = (s: string) => /^(saldo anterior|saldo do dia|s a l d o|saldo)$/.test(normalizeFingerprintText(s))

// Exceção já aceita em XLSX para nomes como “Pix para Saldo Serviços”.
export function isPaymentToBalanceName(value: string) {
  const label = normalizeFingerprintText(value)
  return /^.+\b(?:para|de|a) saldo .+/.test(label) && !/^(?:saldo|total|subtotal)\b/.test(label)
}
