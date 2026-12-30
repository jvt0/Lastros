import { normalizeFingerprintText as norm } from '../domain/fingerprint'
import { normalizeTransactionDate } from '../normalization/date'
import type { CsvInspection } from './csv.inspection'

// Assinatura de colunas, sem inferir instituição, conta ou identidade bancária.
export function detailedStatement(headers: string[]) {
  const names = headers.map(norm)
  return names.length === 6 && names[0] === 'data' && names[1] === 'lancamento' &&
    names[2] === 'detalhes' && /^(?:numero do|n[°º]) documento$/.test(names[3]) &&
    names[4] === 'valor' && /^(?:tipo de lancamento|tipo lancamento)$/.test(names[5])
}

const operations = new Map([
  ['pix enviado', 'Pix enviado'], ['pix recebido', 'Pix recebido'],
  ['compra com cartao', 'Compra com cartão'], ['compra', 'Compra'],
  ['pagto conta telefone', 'Pagamento de telefone'], ['pagamento de boleto', 'Pagamento de boleto'],
])
const knownNames = new Map([
  ['CAIXA ECONOMICA FEDERAL', 'Caixa Econômica Federal'],
  ['CLARO S.A.', 'Claro S.A.'],
])

function operation(value: string) {
  return operations.get(norm(value).replace(/\s*[-–]\s*/, ' '))
}

const timestamp = /^(\d{2}\/\d{2})\s+((?:[01]\d|2[0-3]):[0-5]\d)(?:\s+|$)/

// Alguns CSVs trazem os dois campos juntos, na grafia da prévia anterior.
// Exija evidência do layout no arquivo antes de separar o texto por linha.
export function joinedStatement(csv: CsvInspection, description: string) {
  const i = csv.headers.indexOf(description)
  return !csv.sheetName && csv.headers.length === 3 && norm(description) === 'descricao' &&
    csv.rows.some(({ cells }) => {
      const [label, details] = (cells[i] ?? '').split(' · ')
      return operation(label) && timestamp.test(details)
    })
}

export function readDetails(label: string, details: string, document = '') {
  const original: Record<string, string> = { lancamento: label, detalhes: details }
  if (document) original.documento = document
  let name = details
  const prefix = timestamp.exec(details)
  if (prefix) {
    try {
      // Ano bissexto para validar apenas dia/mês. Nunca inferir o ano ou alterar a data contábil.
      normalizeTransactionDate(prefix[1] + '/2000', 'dd/MM/yyyy')
      original.dataDetalhe = prefix[1]
      original.horaDetalhe = prefix[2]
      name = details.slice(prefix[0].length).trim()
    } catch {
      name = ''
    }
  }
  const description = operation(label)
  const plausible = description && /\p{L}/u.test(name) && !operation(name) &&
    !/^(?:pix|ted|doc|pagamento|transferencia|compra|tarifa|ajuste|estorno|devolucao|cpf|cnpj|parcela|referencia)\b/.test(norm(name)) &&
    !/^(?:nao (?:informad[oa]|identificad[oa]|disponivel)|sem (?:nome|detalhes|identificacao|contraparte)|diversos|desconhecid[oa]|indefinid[oa]|n\/a)\b/.test(norm(name)) &&
    !/\d[/:]\d|[\n\r·]|\s-\s/.test(name)
  return {
    description: description ?? (details ? label + ' · ' + details : label),
    counterparty: plausible ? knownNames.get(name) ?? name : undefined,
    original,
  }
}
