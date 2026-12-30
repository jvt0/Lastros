import { expect, it } from 'vitest'
import { draftTemplate, initialFields, nextQuestion } from '../components/csvDraft'
import { buildCategorySummary } from '../analytics/categorySummary'
import { classificationGroup, classifyTransaction, emptyClassifications } from '../analytics/classification'
import { buildCounterpartyAnalytics } from '../analytics/counterparties'
import { buildInsightsAnalytics } from '../analytics/insights'
import { buildSummaryAnalytics } from '../analytics/summary'
import { detectPossibleRecurringCharges } from '../analytics/recurringCharges'
import { detectOverlaps } from '../overlap/detection'
import { db } from '../db/db'
import { clearAll } from '../db/repositories/transactions.repo'
import { detectOwnTransfer } from '../normalization/counterparty'
import { runImportPipeline, type StructuredImportTransaction } from '../pipeline/import.pipeline'
import { inspectCsv } from './csv.inspection'
import { identifyFormat } from './detector'
import { suggestMapping } from './generic.mapping'
import { parseGenericCsv, previewGenericCsv } from './generic.parser'
import { parseNubankCsv } from './nubank.parser'
import { readDetails } from './statementDetails'

const header = 'Data;Lançamento;Detalhes;Número do documento;Valor;Tipo de lançamento'
const rows = [
  '30/11/2026;Saldo Anterior;;;200,00;',
  '04/12/2026;Pix - Enviado;03/12 19:58 CAIXA ECONOMICA FEDERAL;000123;-20,00;D',
  '04/12/2026;Pix - Enviado;03/12 19:59 CAIXA ECONOMICA FEDERAL;000123;-20,00;D',
  '07/12/2026;Compra com Cartão;06/12 19:05 Disney Plus;000125;-30,50;Débito',
  '07/12/2026;Pagto conta telefone;CLARO S.A.;000126;-28,99;Saída',
  '07/12/2026;Pix - Recebido;07/12 10:20 Loja 123;000127;10,00;Crédito',
  '07/12/2026;S A L D O;;;110,51;',
]
const statement = [header, ...rows].join('\n')

function inspect(input: string) {
  const csv = inspectCsv(input)
  const suggestions = suggestMapping(csv)
  const fields = initialFields(suggestions)
  const question = nextQuestion(csv, suggestions, fields)
  const { template } = draftTemplate(csv, fields, 'banco', 'conta')
  return { csv, fields, question, template }
}

async function persist(transactions: StructuredImportTransaction[], sourceType: 'generic' | 'nubank' = 'generic') {
  await clearAll()
  const file = { id: 'teste', name: 'sintetico.csv', hash: '1'.repeat(64), sourceType, uploadedAt: '2026-12-30T12:00:00Z' }
  await runImportPipeline({ file, transactions, options: sourceType === 'nubank' ? { dateFormat: 'dd/MM/yyyy' } : {} })
  return db.transactions.orderBy('dateTs').toArray()
}

it('identifica a estrutura sem escolher banco, concilia e mantém a posição, o nome e o documento', async () => {
  const { csv, question, template } = inspect(statement)
  expect(identifyFormat(csv).sourceType).toBe('generic')
  expect(question).toBeNull()
  expect(template).toMatchObject({ descriptionColumn: 'Lançamento', dateFormat: 'dd/MM/yyyy', extractDetails: true })
  const mapping = { ...template!, bankName: 'Banco Alfa' }
  const preview = previewGenericCsv(statement, mapping)
  expect(preview).toMatchObject({ errors: [], checked: 1, totals: { incomingUnits: 1000n, outgoingUnits: 9949n } })
  const items = parseGenericCsv(statement, mapping)
  expect(items.map(t => [t.description, t.counterparty])).toEqual([
    ['Pix enviado', 'Caixa Econômica Federal'], ['Pix enviado', 'Caixa Econômica Federal'],
    ['Compra com cartão', 'Disney Plus'], ['Pagamento de telefone', 'Claro S.A.'], ['Pix recebido', 'Loja 123'],
  ])
  expect(items[0]).toMatchObject({ date: '2026-12-04', raw: {
    linhaOriginal: rows[1], indexNoArquivo: '3', dataDetalhe: '03/12', horaDetalhe: '19:58', documento: '000123',
  } })
  const tx = await persist(items)
  expect(tx).toHaveLength(5)
  expect(tx.every(t => !t.bankTransactionId && t.bankName === 'Banco Alfa')).toBe(true)
  expect(tx[0].id).not.toBe(tx[1].id)
  expect(buildCounterpartyAnalytics(tx).counterparties).toContainEqual(expect.objectContaining({
    displayName: 'Caixa Econômica Federal', transactionCount: 2, sentUnits: 4000n,
  }))
  const rules = emptyClassifications()
  rules.counterparties.set(classificationGroup(tx[0])!, { category: 'Comum' })
  rules.transactions.set(tx[1].id, { category: 'Individual' })
  expect(tx.map(t => classifyTransaction(t, rules).category)).toEqual(['Comum', 'Individual', undefined, undefined, undefined])
})

it.each(['110,52', '110,50'])('bloqueia saldo divergente de um centavo, %s', value => {
  const input = statement.replace('110,51', value)
  expect(() => parseGenericCsv(input, inspect(input).template!)).toThrow(/1 centavo/)
})

it('não infere um banco ou nome por semelhança de cabeçalhos', () => {
  const input = [header.replace('Número do documento', 'Referência'), rows[1]].join('\n')
  const { csv, fields, question } = inspect(input)
  expect(identifyFormat(csv).sourceType).toBe('generic')
  expect(fields.extractDetails).toBe(false)
  expect(question?.key).toBe('desc')
  expect(inspect('Data;Descrição;Documento\n30/11/2026;Pix;123').template).toBeNull()
})

it.each(['', '123456', '03/12 20:31', '03/12 20:31 Pix enviado', '31/02 09:21 Loja',
  '03/12 28:00 Loja', 'Compra com cartão', 'Sem identificação', 'NÃO INFORMADO', 'Parcela 3'])(
  'mantém sem contraparte o detalhe inconclusivo %j', text => {
    expect(readDetails('Pix enviado', text).counterparty).toBeUndefined()
  })

it('conserva grafia, siglas e números de um nome sem correção presumida', () => {
  expect(readDetails('Compra', '03/12 10:10 eShop 1234 BR').counterparty).toBe('eShop 1234 BR')
  expect(readDetails('Tarifa', 'Plano 1234').counterparty).toBeUndefined()
})

it.each(['29/02/2024', '02/29/2024', '2024-02-29'])('aceita o bissexto %s com crédito e débito', date => {
  const input = 'Data;Descrição;Crédito;Débito\n' + date + ';Loja;;0,01'
  expect(parseGenericCsv(input, inspect(input).template!)[0]).toMatchObject({ date: '2024-02-29', amount: '0.01', direction: 'out' })
})

it.each(['29/02/2026', '02/29/2026', '2026-02-29'])('rejeita %s sem perguntar', date => {
  expect(inspect('Data;Descrição;Valor\n' + date + ';Loja;1,00')).toMatchObject({ template: null, question: null })
})

it('usa a evidência do saldo após 30 linhas de CSV, sem tomá-lo como exemplo de saída', () => {
  const input = ['Data;Descrição;Valor', ...Array(31).fill('05/06/2026;Loja;10,00'), '11/30/2026;Saldo;-30,00'].join('\n')
  expect(inspect(input)).toMatchObject({ fields: { format: 'MM/dd/yyyy' }, question: { key: 'sign', title: expect.stringContaining('10,00') } })
})

it('usa a convenção invertida explícita no CSV sem escolher pela primeira linha', () => {
  const input = 'Data;Descrição;Valor;Tipo\n30/11/2026;Loja;10,00;Saída\n01/12/2026;Cliente;-5,00;Entrada'
  expect(previewGenericCsv(input, inspect(input).template!).totals).toMatchObject({ incomingUnits: 500n, outgoingUnits: 1000n })
  expect(inspect(input.replace('-5,00', '5,00')).template).toBeNull()
})

it.each(['POR CONTA PROPRIA', 'CORRETORA POR CONTA PROPRIA LTDA', 'Conta própria investimentos',
  'Aplicação', 'Resgate', 'Banco do Brasil', 'Própria', 'Transferência entre contas de terceiros',
  'Não é a mesma titularidade', 'Empresa Mesma Titularidade S.A.'])('evita falso positivo de titularidade em %s', text => {
  expect(detectOwnTransfer({ description: text })).toBeUndefined()
  expect(detectOwnTransfer({ description: 'Pix enviado', counterparty: text })).toBeUndefined()
})

it('distingue rótulo completo de titularidade e nome truncado pelo parser no Nubank', async () => {
  const items = parseNubankCsv([
    'Data,Valor,Identificador,Descrição',
    '30/11/2026,-100.01,a,Pix enviado - Corretora POR CONTA PROPRIA',
    '30/11/2026,-20.00,b,Pix enviado - Conta própria - Corretora',
    '30/11/2026,-50.00,c,Pix enviado - Maria - mesma titularidade',
  ].join('\n'))
  const tx = await persist(items.map(t => ({ ...t, category: 'Teste' })), 'nubank')
  expect(buildSummaryAnalytics(tx)).toMatchObject({ ownTransferCount: 1, externalOutgoingUnits: 12001n, outgoingUnits: 17001n })
  expect(buildCategorySummary(tx)?.leader).toEqual({ category: 'Teste', amountUnits: 12001n })
  expect(buildInsightsAnalytics(tx).monthlyCashflow[0].outgoingUnits).toBe(12001n)
})

it.each(['19:59', '19:58', ''])('preserva multiplicidade entre arquivos com segundo horário %j', async time => {
  const raw = [header, rows[1], rows[2].replace('03/12 19:59 ', time ? '03/12 ' + time + ' ' : '')].join('\n')
    .split('04/12/2026').join('14/12/2026')
  const tx = await persist(parseGenericCsv(raw, inspect(raw).template!))
  const [file] = await db.files.toArray()
  const copies = tx.map(row => ({ ...row, id: row.id + '-copia', fileId: 'copia' }))
  const files = [file, { ...file, id: 'copia' }]
  const matches = detectOverlaps([...tx, ...copies], files).flatMap(group => group.pairs)
  expect(matches).toHaveLength(time === '19:59' ? 2 : 0)
  expect(tx).toHaveLength(2)
  for (const pair of matches) expect(pair.left.raw?.horaDetalhe).toBe(pair.right.raw?.horaDetalhe)
  expect(detectOverlaps([...tx, ...copies], [file, { ...files[1], scopeId: 'outra' }])).toEqual([])
})

it('reconhece a assinatura mensal da loja e não cria uma para Pix sem identificação', async () => {
  const raw = [header, ...['01', '02', '03'].flatMap((month, i) => [
    '15/' + month + '/2026;Compra com Cartão;14/' + month + ' 10:0' + i + ' Loja 123;001;-5,99;D',
    '15/' + month + '/2026;Pix enviado;Não informado;002;-15,00;D',
  ])].join('\n')
  const tx = await persist(parseGenericCsv(raw, inspect(raw).template!))
  expect(detectPossibleRecurringCharges(tx).charges).toMatchObject([
    { counterparty: 'Loja 123', monthlyUnits: 599n, occurrenceCount: 3 },
  ])
  expect(tx.filter(t => classificationGroup(t) === null)).toHaveLength(3)
})

it('não permite promover o documento da estrutura assistida a ID no CSV', () => {
  expect(() => parseGenericCsv(statement, { ...inspect(statement).template!,
    trustedBankId: { column: 'Número do documento', institutionId: 'a', accountId: 'b' },
  })).toThrow(/documento/)
})

it.each(['Transferência entre contas próprias', 'PIX de mesma titularidade', 'Pix recebido - Conta própria',
  'Transferência enviada - Ana - Mesma titularidade'])('mantém marcador explícito de titularidade %s', description => {
  expect(detectOwnTransfer({ description })).toBe(true)
})

it('pergunta pela data contábil quando duas colunas de data concorrem', () => {
  const { question } = inspect('Data;Dia;Descrição;Valor;Tipo\n30/11/2026;01/12/2026;Loja;-10,00;D')
  expect(question).toMatchObject({ key: 'date', options: [['Data', 'Data', '30/11/2026'], ['Dia', 'Dia', '01/12/2026']] })
})
