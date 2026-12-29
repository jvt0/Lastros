import { describe, expect, it } from 'vitest'
import { inspectCsv } from './csv.inspection'
import { identifyFormat } from './detector'
import { identifiedHeader, identifiedTemplate, signedHeader, signedTemplate, splitTemplate } from './generic.fixtures'
import { suggestMapping, validateGenericTemplate } from './generic.mapping'
import { GenericCsvError, parseGenericCsv, previewGenericCsv } from './generic.parser'
import { parseInterCsv } from './inter.parser'
import { parseNubankCsv } from './nubank.parser'

describe('unidade monetária e agregados', () => {
  it.each([
    'Valor_em_centavos', 'amountInCents', 'Amount (minor units)', 'Montante em milhares',
    'Valor [EUR]', 'Amount GBP', 'Valor (US$)', 'Montante em dólares', 'Preço €', 'Valor (AR$)',
    'Sub-total do dia', 'Total acumulado', 'Soma', 'Totais', 'Running balance',
  ])('exclui %s da inferência e do mapeamento manual', column => {
    const input = `Data;Descrição;${column}\n30/09/2024;Teste;501`
    const mapping = { ...signedTemplate, amountColumn: column }
    const inspection = inspectCsv(input)
    expect(suggestMapping(inspection).amountColumn.candidates).toEqual([])
    expect(validateGenericTemplate(mapping)).toContainEqual(expect.objectContaining({ column, code: 'config' }))
    expect(() => parseGenericCsv(input, mapping)).toThrow(GenericCsvError)
  })

  it.each(['Crédito em centavos', 'Crédito (CAD)', 'Crédito total'])('valida a escala também no modo separado com %s', column => {
    const input = `Data;Descrição;${column};Débito\n30/09/2024;Teste;1234;`
    expect(suggestMapping(inspectCsv(input)).creditColumn.suggested).toBeUndefined()
    expect(() => parseGenericCsv(input, { ...splitTemplate, creditColumn: column })).toThrow(GenericCsvError)
  })

  it.each(['Currency Code', 'Código da moeda', 'CCY_transação'])('valida todas as linhas da coluna %s', field => {
    const input = signedHeader + ';' + field + '\n01/02/2024;Teste;10;BRL\n02/02/2024;Teste;1;EUR'
    expect(suggestMapping(inspectCsv(input)).amountColumn.suggested).toBeUndefined()
    expect(previewGenericCsv(input, signedTemplate).errors).toMatchObject([{ line: 3, column: field, code: 'currency' }])
    expect(() => parseGenericCsv(input, signedTemplate)).toThrow(GenericCsvError)
  })

  it('mantém agregados auxiliares fora da conferência da movimentação e bloqueia linha de resumo', () => {
    const input = signedHeader + ';Débito acumulado\n01/02/2024;Teste;-1,00;900,00'
    expect(parseGenericCsv(input, signedTemplate)).toMatchObject([{ amount: '1.00', direction: 'out' }])
    expect(() => parseGenericCsv(input + '\n01/02/2024;Sub-total do dia;-1,00;900,00', signedTemplate)).toThrow(/Linha 3/)
  })
})

describe('conciliação de direção e valor na mesma linha', () => {
  it.each(['C - Crédito', 'CRÉD.', 'D - Crédito', 'X', ''])('bloqueia indicador incompatível ou ambíguo %j', indicator => {
    const input = signedHeader + ';C / D\n01/02/2024;Teste;-1,00;' + indicator
    expect(suggestMapping(inspectCsv(input)).amountColumn.suggested).toBeUndefined()
    expect(previewGenericCsv(input, signedTemplate).errors).toMatchObject([{ code: 'direction', line: 2 }])
  })

  it.each(['-1;1;', '1;2;', '1;1;1', '-1;;inválido', '-1;0;0'])('bloqueia redundância incompatível %s nos dois modos', values => {
    const input = signedHeader + ';Crédito;Débito\n01/02/2024;Teste;' + values
    for (const template of [signedTemplate, splitTemplate]) {
      expect(() => parseGenericCsv(input, template)).toThrow(/Linha 2/)
    }
  })

  it('aceita colunas concordantes, inclusive com zero no lado inativo', () => {
    const input = signedHeader + ';Crédito;Débito;D / C;Tipo\n01/02/2024;Teste;-1,23;0;1,23;D - Débito;Pix'
    for (const template of [signedTemplate, splitTemplate]) {
      expect(parseGenericCsv(input, template)).toMatchObject([{ amount: '1.23', direction: 'out' }])
    }
    expect(parseGenericCsv(input.replace('-1,23', '1,23'), { ...signedTemplate, negativeMeansOutflow: false }))
      .toMatchObject([{ amount: '1.23', direction: 'out' }])
  })
})

describe('identificadores e rastreabilidade', () => {
  it('normaliza apenas os marcadores completos e preserva diferenças significativas entre IDs', () => {
    const ids = ['A-01', 'a-01', 'Á-01', 'A  01', 'A 01', 's/id-001', 'Não informado 42', 'TOTAL-101', 'Saldo-123']
    const markers = ['NÃO   FORNECIDO', 'Sem referência', 'S / IDENTIFICAÇÃO', 'indisponível']
    const input = [identifiedHeader, ...[...ids, ...markers].map(id => '01/02/2024;Teste;-1;Loja;' + id)].join('\n')
    const transactions = parseGenericCsv(input, identifiedTemplate)
    expect(transactions.slice(0, ids.length).map(tx => JSON.parse(tx.bankTransactionId!)[3])).toEqual(ids)
    expect(transactions.slice(ids.length).every(tx => !tx.bankTransactionId)).toBe(true)
  })

  it('bloqueia movimentação multilinha anterior a um cabeçalho físico reordenado', () => {
    const input = 'Extrato\r\n-3,20;"A\r\nB";2024-03-01\r\nValor;Descrição;Data\r\n1;Teste;2024-03-02'
    const config = { ...signedTemplate, headerRowIndex: 3, dateFormat: 'yyyy-MM-dd' } as const
    expect(previewGenericCsv(input, config).errors).toMatchObject([{ code: 'before_header', line: 2, endLine: 3 }])
    expect(() => parseGenericCsv(input, config)).toThrow(/Linha 2/)
  })

  it('distingue um cabeçalho Inter real de texto citado em metadados multilinha', () => {
    const input = 'Tipo;Moeda;Conta\n"Resumo\nData Lançamento;Histórico;Descrição;Valor\nFim";BRL;123\n' +
      'Valor;Descrição;Histórico;Data Lançamento\n-1,23;Exemplo;Pix;01/02/2024'
    const csv = inspectCsv(input)
    expect(csv.errors).toEqual([])
    expect(identifyFormat(csv).sourceType).toBe('inter')
    expect(parseInterCsv(input)).toMatchObject([{ sourceLine: 6, amount: '-1.23' }])
  })

  it('propaga erros de inspeção em ambos os parsers mesmo após linha válida com quebra interna', () => {
    const inter = 'Data Lançamento;Histórico;Descrição;Valor\n01/03/2024;Pix;"A\nB";1\n02/03/2024;Pix;X"Y;2'
    const nubank = 'Data,Valor,Identificador,Descrição\n01/03/2024,1,id,"A\nB"\n02/03/2024,2,id2,X"Y'
    expect(() => parseInterCsv(inter)).toThrow(/Linha 4.*malformado/)
    expect(() => parseNubankCsv(nubank)).toThrow(/Linha 4.*malformado/)
  })

  it('a inspeção impede que o Inter descarte um registro anterior ao cabeçalho', () => {
    const input = '01/03/2024;Pix;Teste;1\nData Lançamento;Histórico;Descrição;Valor\n02/03/2024;Pix;Teste;2'
    expect(() => parseInterCsv(input)).toThrow(/Linha 1.*movimentação/)
  })
})

describe('informações auxiliares em arquivos com assinatura nativa', () => {
  it('recusa moeda incompatível mesmo com todas as colunas do Nubank', () => {
    const input = 'Data,Valor,Identificador,Descrição,Currency code\n12/03/2024,10.01,0001,Teste,JPY'
    expect(() => parseNubankCsv(input)).toThrow(/Linha 2.*BRL/)
  })

  it('mantém a convenção do Inter ao conferir o indicador de débito', () => {
    const input = 'Data Lançamento;Histórico;Descrição;Valor;D/C\n12/03/2024;Pix;Teste;10,01;D'
    expect(() => parseInterCsv(input)).toThrow(/Linha 2.*direção/)
    expect(parseInterCsv(input.replace('10,01', '-10,01'))[0].direction).toBe('out')
  })
})
