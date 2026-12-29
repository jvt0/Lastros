import { describe, expect, it } from 'vitest'
import { inspectCsv } from './csv.inspection'
import { signedTemplate, signedHeader, splitHeader, identifiedTemplate, statement } from './generic.fixtures'
import { suggestMapping, validateGenericTemplate, type GenericImportTemplate } from './generic.mapping'

describe('sugestões para confirmação', () => {
  it('usa nomes e amostras e nunca confirma identidade, saldo ou sinal', () => {
    const csv = inspectCsv('Data;Descrição;Débito;Crédito;Contraparte;Saldo;ID\n29/02/2024;Pix;1.234,56;;X;10,00;05')
    const result = suggestMapping(csv)
    expect(result).toMatchObject({
      dateColumn: { suggested: 'Data' }, descriptionColumn: { suggested: 'Descrição' },
      debitColumn: { suggested: 'Débito' }, creditColumn: { suggested: 'Crédito' },
      amountColumn: { candidates: [] }, counterpartyColumn: { suggested: 'Contraparte' },
      idColumn: { candidates: ['ID'], suggested: undefined },
      dateFormat: { suggested: 'dd/MM/yyyy' }, decimalSeparator: { suggested: ',' }, thousandsSeparator: '.',
    })
    expect(result).not.toHaveProperty('negativeMeansOutflow')
  })

  it('sugere colunas com base em dados mesmo sem conhecer seus nomes', () => {
    const csv = inspectCsv('x\ty\tz\tRunning Balance\nAlpha\t02/29/2024\t-1,000.01\t99.99')
    expect(suggestMapping(csv)).toMatchObject({
      dateColumn: { suggested: 'y' }, dateFormat: { suggested: 'MM/dd/yyyy' },
      descriptionColumn: { suggested: 'x' }, amountColumn: { suggested: 'z' },
      decimalSeparator: { suggested: '.' }, thousandsSeparator: ',',
    })
  })

  it('mantém datas ambíguas, inteiros e descrições concorrentes pendentes', () => {
    const csv = inspectCsv('Data;Histórico;Descrição;Valor\n01/02/2024;X;Y;10')
    expect(suggestMapping(csv)).toMatchObject({
      dateFormat: { candidates: ['dd/MM/yyyy', 'MM/dd/yyyy'], suggested: undefined },
      descriptionColumn: { candidates: ['Histórico', 'Descrição'], suggested: undefined },
      decimalSeparator: { candidates: [',', '.'], suggested: undefined },
    })
  })

  it('não decide entre colunas e modos concorrentes', () => {
    const result = suggestMapping(inspectCsv('Data;Date;Valor;Débito;Crédito\n2024-03-01;2024-03-02;2;2;0'))
    for (const field of [result.dateColumn, result.dateFormat, result.amountColumn, result.debitColumn,
      result.creditColumn, result.decimalSeparator]) expect(field.suggested).toBeUndefined()
  })

  it.each([['1.234'], ['1,234'], ['1,20', '2.00'], ['0,0001']])(
    'não infere separadores de amostras ambíguas ou incompatíveis %s', (...amounts) => {
      expect(suggestMapping(inspectCsv(statement(...amounts))).decimalSeparator.suggested).toBeUndefined()
    })

  it('uma data adicional pode resolver a ambiguidade, sem aceitar datas inexistentes', () => {
    const partial = signedHeader + '\n01/02/2024;A;10'
    expect(suggestMapping(inspectCsv(partial + '\n12/31/2024;B;12')).dateFormat.suggested).toBe('MM/dd/yyyy')
    expect(suggestMapping(inspectCsv(partial + '\n31/02/2024;B;12')).dateFormat.candidates).toEqual([])
  })
})

describe('validação antes de importar', () => {
  const csv = inspectCsv(statement('1,00'))
  it('aceita um mapeamento explícito consistente', () => {
    expect(validateGenericTemplate(signedTemplate, csv)).toEqual([])
    expect(validateGenericTemplate(identifiedTemplate)).toEqual([])
    expect(validateGenericTemplate({}, csv).length).toBeGreaterThan(1)
  })

  const invalid: Partial<GenericImportTemplate>[] = [
    { bankName: '  ' }, { headerRowIndex: -1 }, { headerRowIndex: 1.5 }, { headerRowIndex: 2 },
    { delimiter: ',' }, { decimalSeparator: '.' }, { thousandsSeparator: undefined },
    { negativeMeansOutflow: undefined }, { dateFormat: undefined }, { dateColumn: '' },
    { descriptionColumn: 'Outra' }, { counterpartyColumn: 'Valor' }, { amountColumn: undefined },
    { amountColumn: undefined, creditColumn: 'Valor' }, { debitColumn: 'Valor' },
    { trustedBankId: { ...identifiedTemplate.trustedBankId!, accountId: ' ' } },
    { trustedBankId: { ...identifiedTemplate.trustedBankId!, institutionId: '' } },
  ]
  it.each(invalid)('recusa mapeamento parcial ou inconsistente %j', changes => {
    expect(validateGenericTemplate({ ...signedTemplate, ...changes }, csv)).toContainEqual(expect.objectContaining({ code: 'config' }))
  })

  it('recusa saldo, crédito isolado ou colunas de direção trocadas', () => {
    const split = inspectCsv(splitHeader + '\n12/03/2024;A;10;;10')
    for (const override of [
      { amountColumn: 'Saldo' }, { amountColumn: 'Crédito' },
      { amountColumn: undefined, creditColumn: 'Débito', debitColumn: 'Crédito' },
      { amountColumn: undefined, creditColumn: 'Crédito', debitColumn: 'Débito', negativeMeansOutflow: false },
    ]) {
      expect(validateGenericTemplate({ ...signedTemplate, ...override }, split).length).toBeGreaterThan(0)
    }
  })

  it('exige escopo confiável mesmo que a coluna ID exista', () => {
    for (const accountId of ['', '  ', 'N/A', '000']) {
      expect(validateGenericTemplate({
        ...identifiedTemplate, trustedBankId: { ...identifiedTemplate.trustedBankId!, accountId },
      }).length).toBeGreaterThan(0)
    }
  })
})
