import { ZipWriter, Uint8ArrayWriter, TextReader } from '@zip.js/zip.js'
import { expect, it } from 'vitest'
import { signedTemplate, splitTemplate } from './generic.fixtures'
import { readWorkbook } from './xlsx.reader'
import { inspectSheet, letter, prepareSheet, previewSheet, sheetSign, suggestSheet } from './xlsx'
import matrix from './xlsx.fixture.json'
import { db } from '../db/db'
import { runImportPipeline } from '../pipeline/import.pipeline'
import { buildSummaryAnalytics } from '../analytics/summary'
import { decodeBackup } from '../backup/format'
import { exportBackup } from '../db/repositories/backup.repo'
import { draftTemplate, initialFields, nextQuestion } from '../components/csvDraft'

type Grid = (string | number | null)[][]
const mapping = { ...signedTemplate, descriptionColumn: 'Lançamento' }
const generic = [
  ['Data', 'Descrição', 'Valor'],
  ['17/03/2025', 'Pix para Saldo Serviços', '-1,20'],
]
async function binary(
  grid: Grid,
  transform = (s: string) => s,
  tabs = ['Extrato Conta'],
  epoch = false,
  metadata?: { body: string; path?: string; mode?: string; shared?: boolean },
) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  const add = (name: string, text: string) => writer.add(name, new TextReader(text))
  const path = (i: number) => 'worksheets/sheet' + (i + 1) + '.xml'
  const prefix = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
  const links = (body: string) =>
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    body +
    '</Relationships>'
  await add(
    '_rels/.rels',
    links(`<Relationship Id="r" Type="${rel}/officeDocument" Target="xl/workbook.xml"/>`),
  )
  await add(
    '[Content_Types].xml',
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="${prefix}sheet.main+xml"/>${tabs.map((_, i) => `<Override PartName="/xl/${path(i)}" ContentType="${prefix}worksheet+xml"/>`).join('')}</Types>`,
  )
  await add(
    'xl/workbook.xml',
    `<workbook ${ns} xmlns:r="${rel}"><workbookPr date1904="${Number(epoch)}"/><sheets>${tabs.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="r${i}" state="${i === 2 ? 'hidden' : 'visible'}"/>`).join('')}</sheets></workbook>`,
  )
  let extra = ''
  if (metadata) {
    const target = metadata.path ?? 'styles.xml'
    extra = `<Relationship Id="styles" Target="${target}" Type="${rel}/styles" ${metadata.mode ?? ''}/>`
    await add('xl/' + target, `<styleSheet ${ns}>${metadata.body}</styleSheet>`)
    if (metadata.shared) {
      extra += `<Relationship Id="strings" Target="/xl/strings.xml" Type="${rel}/sharedStrings"/>`
      await add('xl/strings.xml', `<sst ${ns}><si><t>Pagamento</t></si></sst>`)
    }
  }
  await add(
    'xl/_rels/workbook.xml.rels',
    links(
      extra +
        tabs.map((_, i) => `<Relationship Id="r${i}" Target="${path(i)}" Type="${rel}/worksheet"/>`).join(''),
    ),
  )
  const rows = grid
    .map(
      (row, i) =>
        `<row r="${i + 1}">${row
          .map((v, j) => {
            const ref = letter(j) + (i + 1)
            return v === null
              ? ''
              : typeof v === 'number'
                ? `<c r="${ref}"><v>${v}</v></c>`
                : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${v}</t></is></c>`
          })
          .join('')}</row>`,
    )
    .join('')
  for (const i of tabs.keys())
    await add(
      'xl/' + path(i),
      transform(
        `<worksheet ${ns}><dimension ref="A1:XFD1048576"/><sheetData>${rows}</sheetData></worksheet>`,
      ),
    )
  return (await writer.close()).slice().buffer
}
async function load(...args: Parameters<typeof binary>) {
  return (await readWorkbook(await binary(...args))).sheets[0]
}
it('lê a matriz textual inteira, reconcilia antes do pipeline e preserva a posição no backup', async () => {
  const sheet = await load(matrix)
  expect(sheet.rows.map((r) => r.row.map((c) => c.value))).toEqual(matrix)
  const csv = inspectSheet(sheet)
  const suggestion = suggestSheet(sheet, csv)
  expect(suggestion.descriptionColumn.suggested).toBe('Lançamento')
  const p = previewSheet(sheet, csv, mapping)
  expect(p.errors).toEqual([])
  expect(p.rows).toHaveLength(21)
  expect(p.checked).toBe(6)
  expect(p.balances.map((b) => b.line)).toEqual([2, 5, 9, 12, 22, 25, 29])
  expect(p.balances[0].units).toBe(180000)
  expect(p.balances[6].units).toBe(-142958)
  expect(p.totals).toEqual({
    incomingCount: 2,
    outgoingCount: 19,
    incomingUnits: 138050n,
    outgoingUnits: 461008n,
  })
  expect(p.totals.incomingUnits - p.totals.outgoingUnits).toBe(-322958n)
  expect(p.rows.filter((r) => [3, 4, 11, 27].includes(r.sourceLine)).map((r) => r.date)).toEqual([
    '2025-03-17',
    '2025-03-17',
    '2025-03-19',
    '2025-03-24',
  ])
  expect(p.rows.every((r) => !r.time && !r.bankTransactionId && !r.counterparty)).toBe(true)
  expect(p.rows.find((r) => r.sourceLine === 26)).toMatchObject({
    description: 'Prestação',
    direction: 'out',
  })
  const { transactions, hash } = await prepareSheet(sheet, mapping)
  const file = {
    id: 'sheet1',
    name: 'folha.xlsx',
    hash,
    sourceType: 'generic' as const,
    uploadedAt: new Date().toISOString(),
  }
  await runImportPipeline({ file, transactions })
  await expect(
    runImportPipeline({ file: { ...file, id: 'sheet2', name: 'outro.xlsx' }, transactions }),
  ).rejects.toThrow()
  expect(buildSummaryAnalytics(await db.transactions.toArray())).toMatchObject({
    incomingUnits: 138050n,
    outgoingUnits: 461008n,
  })
  const json = await exportBackup(async () => {})
  expect(json).toContain('00012345678901')
  expect(decodeBackup(json).data.transactions).toHaveLength(21)
})
it.each(['centavo', 'remoção', 'direção', 'controle'])('bloqueia %s isoladamente', async (kind) => {
  const grid = structuredClone(matrix)
  if (kind === 'centavo') grid[21][4] = '-57,28'
  if (kind === 'remoção') grid.splice(3, 1)
  if (kind === 'direção') grid[2][5] = 'Entrada'
  if (kind === 'controle') grid[4][3] = '001'
  const sheet = await load(grid)
  const p = previewSheet(sheet, inspectSheet(sheet), mapping)
  expect(p.errors.length).toBeGreaterThan(0)
  if (kind === 'centavo')
    expect(p.errors[0]).toMatchObject({
      line: 22,
      column: 'Valor',
      message: expect.stringContaining('1 centavo'),
    })
  await expect(prepareSheet(sheet, mapping)).rejects.toThrow()
})
it('aceita colunas reordenadas e ordem inversa inequívoca', async () => {
  const sheet = await load(
    [matrix[0], ...matrix.slice(1).reverse()].map((row) => row.slice().reverse()),
    undefined,
    ['Março'],
  )
  expect(previewSheet(sheet, inspectSheet(sheet), mapping)).toMatchObject({ checked: 6, errors: [] })
})
it.each([true, false])(
  'calendário 1904 %s, metadados, débito e crédito numéricos esparsos',
  async (epoch) => {
    const sheet = await load(
      [
        ['Resumo'],
        ['Descrição', 'Crédito', 'Data', 'Débito'],
        ['A', null, epoch ? 0 : 1462, 10.2],
        ['B', 2, epoch ? 1 : 1463, null],
      ],
      undefined,
      ['Outra'],
      epoch,
    )
    const csv = inspectSheet(sheet)
    expect(suggestSheet(sheet, csv).dateFormat.suggested).toBe('yyyy-MM-dd')
    const p = previewSheet(sheet, csv, { ...splitTemplate, headerRowIndex: 1 })
    expect(p.errors).toEqual([])
    expect(p.rows.map((r) => [r.date, r.direction, r.amountInUnits])).toEqual([
      ['1904-01-01', 'out', 1020],
      ['1904-01-02', 'in', 200],
    ])
  },
)
it('aba isolada, sem saldos e sem identificação por nome', async () => {
  const { sheets, hidden } = await readWorkbook(await binary(generic, undefined, ['A', 'B', 'C']))
  expect(hidden).toEqual(['C'])
  expect(sheets.length).toBe(2)
  const [a, b] = await Promise.all(sheets.map((s) => prepareSheet(s, signedTemplate)))
  expect(a.hash).not.toEqual(b.hash)
  expect(a.transactions).toHaveLength(1)
})
it.each([
  [60, 1],
  [45000, 1.234],
  [45000, 90071992547410],
  ['31/02/2025', 1],
  ['17/03/2025', null],
])('recusa data %s ou valor %s após amostra', async (date, value) => {
  const sheet = await load([generic[0], ...Array(31).fill(generic[1]), [date, 'Teste', value]])
  expect(previewSheet(sheet, inspectSheet(sheet), signedTemplate).errors[0].line).toBe(33)
})
it.each(['linha', 'coluna', 'fórmula', 'erro', 'mescla'])('bloqueia %s na aba', async (kind) => {
  const sheet = await load(matrix, (xml) => {
    if (kind === 'linha') return xml.replace('<row r="3"', '<row hidden="1" r="3"')
    if (kind === 'coluna')
      return xml.replace('<sheetData>', '<cols><col min="5" max="5" hidden="1"/></cols><sheetData>')
    if (kind === 'mescla')
      return xml.replace('</worksheet>', '<mergeCells><mergeCell ref="B3:C3"/></mergeCells></worksheet>')
    return xml.replace(
      /<c r="E22".*?<\/c>/,
      kind === 'erro' ? '<c r="E22" t="e"><v>#REF!</v></c>' : '<c r="E22"><f>1+1</f><v>-57.29</v></c>',
    )
  })
  expect(inspectSheet(sheet).errors.length).toBeGreaterThan(0)
})
it('recusa pacotes inválidos, vazios e limites sem confiar na dimensão', async () => {
  await expect(readWorkbook(new ArrayBuffer(6))).rejects.toThrow(/XLSX/)
  await expect(readWorkbook(new ArrayBuffer(8 * 1024 ** 2 + 1))).rejects.toThrow(/grande/)
  await expect(load([])).rejects.toThrow(/visível/)
  await expect(load(generic, (s) => s.replace('r="C2"', 'r="XFD2"'))).rejects.toThrow(/grande/)
  await expect(load(generic, (s) => s.replace('row r="2"', 'row r="25001"'))).rejects.toThrow(/grande/)
})
it('aceita metadados mesclados, preserva data de texto junto a serial e dispensa tipo vazio', async () => {
  const sheet = await load([['Conta'], matrix[0], [45733, 'Venda', null, '0001', 1, ''], matrix[2]], (s) =>
    s.replace('</worksheet>', '<mergeCells><mergeCell ref="A1:F1"/></mergeCells></worksheet>'),
  )
  const csv = inspectSheet(sheet)
  expect(csv.headerRowIndex).toBe(1)
  expect(suggestSheet(sheet, csv).dateFormat.suggested).toBe('dd/MM/yyyy')
  const p = previewSheet(sheet, csv, { ...mapping, headerRowIndex: 1 })
  expect(p.errors).toEqual([])
  expect(p.rows.map((r) => r.date)).toEqual(['2025-03-17', '2025-03-17'])
})
it.each([
  ['30/11/2026', 'dd/MM/yyyy', '2026-06-05'],
  ['11/30/2026', 'MM/dd/yyyy', '2026-05-06'],
] as const)('usa a data %s do controle de saldo após a amostra', async (date, format, transactionDate) => {
  const sheet = await load([
    generic[0], ...Array(31).fill(['05/06/2026', 'Pix', 1]), [date, 'Saldo do dia', 31],
  ])
  const csv = inspectSheet(sheet)
  const suggestions = suggestSheet(sheet, csv)
  const fields = initialFields(suggestions)
  expect(fields.format).toBe(format)
  expect(nextQuestion(csv, suggestions, fields)?.key).toBe('sign')
  fields.sign = 'expense'
  const { template } = draftTemplate(csv, fields, 'banco', 'conta', suggestions.dateFormat)
  const preview = previewSheet(sheet, csv, template!)
  expect(preview.errors).toEqual([])
  expect(preview.rows).toHaveLength(31)
  expect(preview.rows[0].date).toBe(transactionDate)
  expect(preview.balances[0]).toMatchObject({ line: 33, date: '2026-11-30' })
})

it('pergunta pela data ambígua do saldo e preserva a data numérica do lançamento', async () => {
  const sheet = await load([generic[0], [45733, 'Pix', 1], ['05/06/2026', 'Saldo do dia', 1]])
  const csv = inspectSheet(sheet)
  const suggestions = suggestSheet(sheet, csv)
  const fields = initialFields(suggestions)
  expect(nextQuestion(csv, suggestions, fields)).toMatchObject({ key: 'format', title: 'Como ler 05/06/2026?', options: [
    ['dd/MM/yyyy', '5 de junho de 2026', 'Dia primeiro'],
    ['MM/dd/yyyy', '6 de maio de 2026', 'Mês primeiro'],
  ] })
  for (const [format, date] of [['dd/MM/yyyy', '2026-06-05'], ['MM/dd/yyyy', '2026-05-06']] as const) {
    Object.assign(fields, { format, sign: 'expense' })
    const { template } = draftTemplate(csv, fields, 'banco', 'conta', suggestions.dateFormat)
    const preview = previewSheet(sheet, csv, template!)
    expect(preview.errors).toEqual([])
    expect(preview.rows[0].date).toBe('2025-03-17')
    expect(preview.balances[0].date).toBe(date)
  }
})

it.each([
  ['31/02/2026', 'Data inválida'],
  [60, 'Data inválida'],
  ['11/30/2026', 'Formato de data incompatível'],
] as const)('bloqueia a data %s no controle de saldo', async (date, message) => {
  const sheet = await load([generic[0], ['30/11/2026', 'Pix', 1], [date, 'Saldo do dia', 1]])
  const csv = inspectSheet(sheet)
  const suggestions = suggestSheet(sheet, csv)
  expect(suggestions.dateFormat).toMatchObject({ candidates: [], issue: {
    code: 'date', line: 3, column: 'Data', message: expect.stringContaining(message),
  } })
  expect(nextQuestion(csv, suggestions, initialFields(suggestions))).toBeNull()
  await expect(prepareSheet(sheet, signedTemplate)).rejects.toThrow(/Data do saldo inválida/)
})

it.each(['Saldo disponível', 'Limite total', 'Total', 'Subtotal'])(
  'agregado %s não é movimentação',
  async (label) => {
    const sheet = await load([generic[0], ['17/03/2025', label, '1,00']])
    await expect(prepareSheet(sheet, signedTemplate)).rejects.toThrow()
  },
)
it('não esconde movimentação ao corrigir cabeçalho e não ignora títulos repetidos', async () => {
  const sheet = await load([generic[1], generic[0], generic[1], generic[0]])
  expect(inspectSheet(sheet, 1).errors.map((e) => e.line)).toEqual([1, 4])
})
it('preserva escopo do ID confirmado e recusa documento e ID numérico', async () => {
  const trustedBankId = { column: 'ID', institutionId: 'b', accountId: 'a' }
  const sheet = await load([
    ['Data', 'Descrição', 'Valor', 'ID', 'Nº documento'],
    ['17/03/2025', 'Pix', '-5,00', '0008', '0009'],
  ])
  const prepared = await prepareSheet(sheet, { ...signedTemplate, trustedBankId })
  expect(prepared.transactions[0].bankTransactionId).toBe('["generic:v1","b","a","0008"]')
  await expect(
    prepareSheet(sheet, { ...signedTemplate, trustedBankId: { ...trustedBankId, column: 'Nº documento' } }),
  ).rejects.toThrow()
  const numeric = await load([
    ['Data', 'Descrição', 'Valor', 'ID'],
    ['17/03/2025', 'Pix', '-5,00', 1234567890123456],
  ])
  await expect(prepareSheet(numeric, { ...signedTemplate, trustedBankId })).rejects.toThrow()
})
it('não chama o parser nativo mesmo com cabeçalho Nubank e preserva texto inerte', async () => {
  const sheet = await load([
    ['Data', 'Valor', 'Identificador', 'Descrição'],
    ['17/03/2025', 1, '001', '=texto'],
  ])
  const p = await prepareSheet(sheet, signedTemplate)
  expect(p.transactions[0]).toMatchObject({ description: '=texto', bankTransactionId: undefined })
})
it('não supõe ordem de saldos empatados sem abertura', async () => {
  const sheet = await load([matrix[0], matrix[4], matrix[2], matrix[4]])
  const p = previewSheet(sheet, inspectSheet(sheet), mapping)
  expect(p.checked).toBe(0)
  expect(p.errors).toEqual([])
})
it('recusa macros, diretório excessivo e expansão declarada acima do limite', async () => {
  const bytes = await binary(generic)
  const tamper = (from: string, to: string) => {
    const altered = bytes.slice(0),
      data = new Uint8Array(altered)
    const index = new TextDecoder('latin1').decode(data).lastIndexOf(from)
    expect(index).toBeGreaterThan(0)
    data.set(new TextEncoder().encode(to), index)
    return altered
  }
  await expect(readWorkbook(tamper('xl/worksheets/sheet1.xml', 'xl/vbaProject.bin'))).rejects.toThrow(
    /Macros/,
  )
  const large = bytes.slice(0)
  const view = new DataView(large)
  const directory = view.getUint32(large.byteLength - 6, true)
  view.setUint32(directory + 24, 33 * 1024 ** 2, true)
  await expect(readWorkbook(large)).rejects.toThrow(/grande/)
  const many = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
  for (let i = 0; i < 257; i++) await many.add(i + '/', undefined, { directory: true })
  await expect(readWorkbook((await many.close()).slice().buffer)).rejects.toThrow(/grande/)
})

const payment = [generic[0], ['17/03/2025', 'Pagamento', 123.45]]
function style(id: number, code?: string) {
  return (
    (code ? `<numFmts><numFmt numFmtId="${id}" formatCode="${code}"/></numFmts>` : '') +
    `<cellXfs><xf numFmtId="${id}"/></cellXfs>`
  )
}
it('A mantém pais de estilos irmãos em múltiplas abas', async () => {
  const body = '<cellXfs>' + '<xf numFmtId="0"/>'.repeat(80) + '<xf numFmtId="7"/></cellXfs>'
  const { sheets } = await readWorkbook(
    await binary(payment, (x) => x.replace('r="C2"', 'r="C2" s="80"'), ['A', 'B'], false, { body }),
  )
  expect(sheets.map((s) => s.rows[1].row[2].format)).toEqual(['#7', '#7'])
})
it('A limita profundidade real', async () => {
  await expect(
    load(payment, undefined, undefined, false, { body: '<x>'.repeat(48) + '</x>'.repeat(48) }),
  ).rejects.toThrow(/grande/)
})
it.each([5, 6, 7, 8, 42, 44, 9, 10, 14, 22, 27, 36, 45, 46, 47, 50, 58])(
  'B/C bloqueia interno %i',
  async (id) => {
    const sheet = await load(payment, undefined, undefined, false, { body: style(id) })
    await expect(prepareSheet(sheet, signedTemplate)).rejects.toThrow()
  },
)
it.each(['yyyy', 'mm', 'dd', 'hhmmss', '[h]', '0.0%', '0,,&quot;M&quot;', '0.00,', '[$USD-409]0.00'])(
  'C bloqueia %s',
  async (code) => {
    const sheet = await load([payment[0], ['17/03/2025', 'Pagamento', 45678]], undefined, undefined, false, {
      body: style(164, code),
    })
    await expect(prepareSheet(sheet, signedTemplate)).rejects.toThrow()
  },
)
it('D segue estilos alternativos no índice zero', async () => {
  const sheet = await load(payment, undefined, undefined, false, {
    path: 'style-alt.xml',
    body: style(164, '[$USD-409]0.00'),
  })
  await expect(prepareSheet(sheet, signedTemplate)).rejects.toThrow()
})
it('D segue strings compartilhadas alternativas', async () => {
  const sheet = await load(
    payment,
    (x) => x.replace('t="inlineStr"><is><t xml:space="preserve">Pagamento</t></is>', 't="s"><v>0</v>'),
    undefined,
    false,
    { body: style(0), shared: true },
  )
  expect(sheet.rows[1].row[1].value).toBe('Pagamento')
})
it.each([{ body: style(164) }, { body: style(0), mode: 'TargetMode="External"' }])(
  'D rejeita metadados incompatíveis %o',
  async (meta) => {
    await expect(load(payment, undefined, undefined, false, meta)).rejects.toThrow()
  },
)
it('E respeita a convenção invertida e bloqueia conflitos', async () => {
  const sheet = await load([
    [...generic[0], 'Tipo de lançamento'],
    ['17/03/2025', 'Pagamento', 100, 'Saída'],
    ['18/03/2025', 'Recebimento', -50, 'Entrada'],
  ])
  const csv = inspectSheet(sheet)
  expect(sheetSign(csv, 'Valor', 'Descrição')).toBe('income')
  const result = previewSheet(sheet, csv, { ...signedTemplate, negativeMeansOutflow: false })
  expect(result.errors).toEqual([])
  expect(result.totals).toMatchObject({ incomingUnits: 5000n, outgoingUnits: 10000n })
  expect(previewSheet(sheet, csv, signedTemplate).errors.filter((e) => e.code === 'direction')).toHaveLength(
    2,
  )
})
it.each([
  0,
  1,
  2,
  3,
  4,
  37,
  38,
  39,
  40,
  41,
  43,
  48,
  '#,##0.00',
  '[$R$-416]#,##0.00',
  '&quot;BRL&quot; 0.00',
  '[Red]0.00;[Blue](0.00)',
  '&quot;R$&quot; #,##0.00',
])('preserva formato numérico ou BRL %s', async (fmt) => {
  const body = typeof fmt === 'number' ? style(fmt) : style(164, fmt)
  const sheet = await load(payment, undefined, undefined, false, { body })
  const result = previewSheet(sheet, inspectSheet(sheet), signedTemplate)
  expect(result.errors).toEqual([])
  expect(result.totals.incomingUnits).toBe(12345n)
})
it.each(['linha', 'coluna'])('D valida estilo da %s quando a célula não declara estilo', async (kind) => {
  const body = '<cellXfs><xf numFmtId="0"/><xf numFmtId="7"/></cellXfs>'
  const sheet = await load(
    payment,
    (x) =>
      kind === 'linha'
        ? x.replace('<row r="2"', '<row r="2" s="1" customFormat="1"')
        : x.replace('<sheetData>', '<cols><col min="3" max="3" style="1"/></cols><sheetData>'),
    undefined,
    false,
    { body },
  )
  await expect(prepareSheet(sheet, signedTemplate)).rejects.toThrow()
})
it.each(['Pix', '', 'Entrada'])(
  'E pede confirmação para indicador ausente, ambíguo ou inconsistente "%s"',
  async (label) => {
    const sheet = await load([
      [...generic[0], 'Tipo de lançamento'],
      ['17/03/2025', 'Pagamento', 100, 'Saída'],
      ['18/03/2025', 'Outro', 50, label],
    ])
    expect(sheetSign(inspectSheet(sheet), 'Valor', 'Descrição')).toBe('')
  },
)

it('reconhece lançamentos e detalhes sem atribuir instituição ou ID no XLSX', async () => {
  const sheet = await load([
    ['Data', 'Lançamento', 'Detalhes', 'Número do documento', 'Valor', 'Tipo de lançamento'],
    ['30/11/2026', 'Saldo Anterior', '', '', 200, ''],
    ['04/12/2026', 'Pix - Enviado', '03/12 19:58 CAIXA ECONOMICA FEDERAL', '001', -50, 'D'],
    ['04/12/2026', 'Pix - Enviado', '03/12 19:59 CAIXA ECONOMICA FEDERAL', '001', -50, 'D'],
    ['07/12/2026', 'Compra com Cartão', '06/12 19:05 Disney Plus', '002', -0.01, 'Saída'],
    ['07/12/2026', 'Pagto conta telefone', 'CLARO S.A.', '003', -10.2, 'D'],
    ['07/12/2026', 'Saldo do dia', '', '', 89.79, ''],
  ])
  const csv = inspectSheet(sheet)
  const s = suggestSheet(sheet, csv)
  const f = initialFields(s)
  expect(nextQuestion(csv, s, f)).toBeNull()
  const { template } = draftTemplate(csv, f, 'b', 'c', s.dateFormat)
  expect(previewSheet(sheet, csv, template!)).toMatchObject({ checked: 1, errors: [], totals: { outgoingUnits: 11021n } })
  const { transactions } = await prepareSheet(sheet, { ...template!, bankName: 'Outro banco' })
  expect(transactions.map(t => t.counterparty)).toEqual([
    'Caixa Econômica Federal', 'Caixa Econômica Federal', 'Disney Plus', 'Claro S.A.',
  ])
  expect(transactions.every(t => t.bankName === 'Outro banco' && !t.bankTransactionId)).toBe(true)
  expect(transactions[0]).toMatchObject({ date: '2026-12-04', raw: { horaDetalhe: '19:58', documento: '001' } })
  expect(transactions[1].id).not.toBe(transactions[0].id)
  expect(transactions[2]).toMatchObject({ date: '2026-12-07', amount: '0.01', description: 'Compra com cartão' })
  expect(previewSheet(sheet, csv, { ...template!, extractDetails: false }).rows[0].counterparty).toBeUndefined()
})

it.each(['2024-02-29', '2024-02-29T23:59:00', '2026-02-29'])('valida o dia civil de célula nativa d, %s', async value => {
  const sheet = await load([generic[0], [1, 'Loja', -10.05], ['11/30/2026', 'Pix', 50]],
    xml => xml.replace('<c r="A2"><v>1</v>', '<c r="A2" t="d"><v>' + value + '</v>'))
  const csv = inspectSheet(sheet)
  const s = suggestSheet(sheet, csv)
  if (value.startsWith('2026')) {
    expect(s.dateFormat.issue?.line).toBe(2)
    await expect(prepareSheet(sheet, signedTemplate)).rejects.toThrow()
  } else {
    expect(s.dateFormat.suggested).toBe('MM/dd/yyyy')
    const preview = previewSheet(sheet, csv, { ...signedTemplate, dateFormat: 'MM/dd/yyyy' })
    expect(preview.errors).toEqual([])
    expect(preview.rows.map(r => r.date)).toEqual(['2024-02-29', '2026-11-30'])
  }
})
