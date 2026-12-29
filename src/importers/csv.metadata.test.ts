import { describe, expect, it } from 'vitest'
import { inspectCsv } from './csv.inspection'
import { signedTemplate, splitTemplate } from './generic.fixtures'
import { suggestMapping } from './generic.mapping'
import { parseGenericCsv, previewGenericCsv } from './generic.parser'
import { parseInterCsv } from './inter.parser'
import { parseNubankCsv } from './nubank.parser'

const signed = { ...signedTemplate, descriptionColumn: 'Histórico' }
const split = { ...splitTemplate, descriptionColumn: 'Histórico' }
const separateValues = 'Data;Histórico;Crédito;Débito'
const nubank = 'Data,Valor,Identificador,Descrição'
const inter = 'Data Lançamento;Histórico;Descrição;Valor;Saldo'

describe('conferência de informações financeiras adicionais', () => {
  it('não usa o sinal do primeiro Pix para inverter o segundo nem aceita a convenção oposta', () => {
    const csv = 'Data;Histórico;Valor;Sinal\n17/08/2026;Pix recebido;154,25;C\n18/08/2026;Pix enviado;54,25;D'
    expect(suggestMapping(inspectCsv(csv)).amountColumn.suggested).toBeUndefined()
    expect(suggestMapping(inspectCsv(csv)).mappingIssue).toMatchObject({ code: 'direction', line: 3, column: 'Sinal' })
    for (const negativeMeansOutflow of [true, false]) {
      const config = { ...signed, negativeMeansOutflow }
      expect(previewGenericCsv(csv, config).errors).toMatchObject([
        { code: 'direction', line: negativeMeansOutflow ? 3 : 2, column: 'Sinal' },
      ])
      expect(() => parseGenericCsv(csv, config)).toThrow(/direção/)
    }
  })

  it.each(['Documento', 'Agência', 'Número da conta', 'CPF/CNPJ', 'NSU', 'Saldo'])(
    'não sugere nem permite mapear %s como valor', column => {
      const csv = 'Data;Histórico;Documento;Saldo\n17/08/2026;Pagamento;51002;10,00'
      const text = column === 'Saldo' ? csv : csv.replace('Documento', column)
      const config = { ...signed, amountColumn: column }
      expect(suggestMapping(inspectCsv(text)).amountColumn.candidates).toEqual([])
      expect(previewGenericCsv(text, config).errors).toMatchObject([{ code: 'config', column }])
      expect(() => parseGenericCsv(text, config)).toThrow(/Linha 1/)
    })

  it('preserva um cabeçalho explicitamente monetário como Crédito em conta', () => {
    const csv = 'Data;Histórico;Crédito em conta;Débito\n17/08/2026;Pix;13,40;'
    expect(parseGenericCsv(csv, { ...split, creditColumn: 'Crédito em conta' }))
      .toMatchObject([{ direction: 'in', amount: '13.40' }])
  })

  it('confere a divisa mesmo com créditos e débitos separados', () => {
    const csv = separateValues + ';Divisa\n17/08/2026;Pagamento;;123,45;USD'
    expect(suggestMapping(inspectCsv(csv)).debitColumn.suggested).toBeUndefined()
    expect(suggestMapping(inspectCsv(csv)).mappingIssue).toMatchObject({ code: 'currency', line: 2, column: 'Divisa' })
    expect(previewGenericCsv(csv, split).errors).toMatchObject([{ code: 'currency', line: 2, column: 'Divisa' }])
    expect(() => parseGenericCsv(csv, split)).toThrow(/BRL/)
  })

  it('confere sinal e divisa por coluna e preserva a descrição livre', () => {
    const csv = 'Data;Histórico;Valor;Sinal do lançamento;Divisa da conta\n' +
      '17/08/2026;Sinal de compra;154,25;C;BRL\n18/08/2026;Divisa USD;-54,25;D;R$'
    expect(parseGenericCsv(csv, signed)).toMatchObject([
      { direction: 'in', amount: '154.25' }, { direction: 'out', amount: '54.25' },
    ])
    expect(() => parseGenericCsv(csv.replace(';D;R$', ';C;R$'), signed)).toThrow(/Linha 3.*direção/)
    expect(() => parseGenericCsv(csv.replace(';D;R$', ';D;EUR'), signed)).toThrow(/Linha 3.*BRL/)
  })

  it('recusa divergência além da amostra de 30 linhas', () => {
    const csv = 'Data;Histórico;Valor;SINAL\n' + '17/08/2026;Teste;10,00;C\n'.repeat(30) + '18/08/2026;Pix;10,00;D'
    expect(() => parseGenericCsv(csv, signed)).toThrow(/Linha 32.*direção/)
  })

  it('impede leitura automática de USD pelo Nubank', () => {
    const csv = nubank + ',Divisa\n17/08/2026,-123.45,x,Compra,USD'
    expect(() => parseNubankCsv(csv)).toThrow(/Linha 2.*BRL/)
    expect(parseNubankCsv(csv.replace('USD', 'BRL'))).toMatchObject([{ amount: '-123.45' }])
  })

  it('impede leitura automática de USD pelo Inter', () => {
    const csv = inter + ';Divisa\n17/08/2026;Compra;Loja;-123,45;80,00;USD'
    expect(() => parseInterCsv(csv)).toThrow(/Linha 2.*BRL/)
    expect(parseInterCsv(csv.replace('USD', 'BRL'))).toMatchObject([{ amount: '-123.45' }])
  })

  it('recusa sinal contraditório no Nubank', () => {
    const csv = nubank + ',Sinal\n17/08/2026,154.25,x,Pix recebido,C\n18/08/2026,54.25,y,Pix enviado,D'
    expect(() => parseNubankCsv(csv)).toThrow(/Linha 3.*direção/)
    expect(parseNubankCsv(csv.replace(',54.25', ',-54.25'))).toHaveLength(2)
  })
})

describe('declaração de moeda ou escala antes do cabeçalho', () => {
  it.each(['Valores em centavos', 'Unidade monetária;CENTAVOS', 'Todos os valores estão em milhares', 'All amounts in cents'])(
    'bloqueia %s na detecção automática e na prévia com linha manual', info => {
      const csv = [info, separateValues, '17/08/2026;Compra;;1050'].join('\n')
      const config = { ...split, headerRowIndex: 1 }
      expect(inspectCsv(csv).errors).toMatchObject([{ line: 1, message: expect.stringMatching(/escala/i) }])
      expect(previewGenericCsv(csv, config).rows).toEqual([])
      expect(() => parseGenericCsv(csv, config)).toThrow(/Linha 1.*escala/i)
    })

  it('bloqueia centavos antes do cabeçalho nativo do Nubank', () => {
    const csv = 'Valores em centavos\n' + nubank + '\n17/08/2026,-1050,x,Compra'
    expect(() => parseNubankCsv(csv)).toThrow(/Linha 1.*escala/i)
  })

  it('valida a unidade mesmo após metadados multilinha do Inter', () => {
    const csv = '"Conta\nTeste"\r\nDivisa;USD\r\n' + inter + '\r\n17/08/2026;Compra;Loja;-10,50;80,00'
    expect(() => parseInterCsv(csv)).toThrow(/Linha 3.*BRL/)
    expect(parseInterCsv(csv.replace('USD', 'BRL'))).toMatchObject([{ amount: '-10.50', sourceLine: 5 }])
  })

  it('preserva nomes de titulares, descrições e unidades compatíveis', () => {
    const csv = ['Moeda;BRL;Titular;Mercado Mil', 'Valores em reais', 'All amounts in BRL',
      separateValues, '17/08/2026;Loja dos Centavos;;10,50'].join('\n')
    expect(parseGenericCsv(csv, { ...split, headerRowIndex: 3 })).toMatchObject([{ direction: 'out', amount: '10.50' }])
  })
})
