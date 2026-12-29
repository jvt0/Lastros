import { describe, expect, it, vi } from 'vitest'
import { db } from '../db/db'
import { inspectCsv } from './csv.inspection'
import { identifiedHeader, identifiedTemplate, signedHeader, signedTemplate, splitHeader, splitTemplate, statement } from './generic.fixtures'
import { GenericCsvError, parseGenericCsv, previewGenericCsv } from './generic.parser'

describe('prévia e conversão para o pipeline', () => {
  it('preserva dados, linhas físicas, sinais e centavos sem acessar IndexedDB', () => {
    const spy = vi.spyOn(db, 'transaction')
    try {
      const raw = '29/02/2024;"🍎; 高木\r\nمحمد";-R$ 1.234,56;São João;0001'
      const csv = ['Relatório', '', identifiedHeader, raw, ' ', '01/03/2024;Pix;R$ +0,01;;0002'].join('\r\n')
      const config = { ...identifiedTemplate, headerRowIndex: 2 }
      expect(inspectCsv(csv).headers).toEqual(identifiedHeader.split(';'))
      const preview = previewGenericCsv(csv, config)
      expect(preview.errors).toEqual([])
      expect(preview.totals).toEqual({ incomingCount: 1, incomingUnits: 1n, outgoingCount: 1, outgoingUnits: 123456n })
      expect(preview.rows).toMatchObject([
        { sourceLine: 4, endLine: 5, raw, description: '🍎; 高木\r\nمحمد', counterparty: 'São João',
          date: '2024-02-29', dateTs: Date.UTC(2024, 1, 29), direction: 'out', amountInUnits: 123456 },
        { sourceLine: 7, counterparty: undefined, amountInUnits: 1, direction: 'in' },
      ])
      expect(parseGenericCsv(csv, config)).toMatchObject([
        { sourceLine: 4, id: 'row-4', amount: '1234.56', direction: 'out', raw: { linhaOriginal: raw, indexNoArquivo: '4' } },
        { sourceLine: 7, id: 'row-7', amount: '0.01', direction: 'in' },
      ])
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('lê bytes Windows-1252 quando escolhidos e rejeita codificação incerta', () => {
    const bytes = Uint8Array.from([...new TextEncoder().encode('Data;Texto;Valor\n01/03/2024;Caf'), 233, 59, 49])
    const config = { ...signedTemplate, descriptionColumn: 'Texto' }
    expect(() => parseGenericCsv(bytes, config)).toThrow(GenericCsvError)
    expect(parseGenericCsv(bytes, { ...config, encoding: 'windows-1252' })[0].description).toBe('Café')
  })

  it('suporta convenção invertida com data americana e agrupamento internacional', () => {
    const csv = 'Date,Description,Amount\n02/29/2024,"Café, chá","-1,234.50"\n12/31/2024,Exemplo,+0.9'
    const result = parseGenericCsv(csv, {
      ...signedTemplate, dateColumn: 'Date', descriptionColumn: 'Description', amountColumn: 'Amount',
      delimiter: ',', dateFormat: 'MM/dd/yyyy', decimalSeparator: '.', thousandsSeparator: ',', negativeMeansOutflow: false,
    })
    expect(result).toMatchObject([
      { date: '2024-02-29', amount: '1234.50', direction: 'in', description: 'Café, chá' },
      { date: '2024-12-31', amount: '0.90', direction: 'out' },
    ])
  })

  it('aceita data ISO, tabulação e ausência de milhar', () => {
    const csv = 'Data\tDescrição\tValor\n2024-02-29\tA\t-030,5'
    const config = { ...signedTemplate, dateFormat: 'yyyy-MM-dd', delimiter: '\t', thousandsSeparator: null } as const
    expect(parseGenericCsv(csv, config)[0]).toMatchObject({ date: '2024-02-29', direction: 'out', amount: '30.50' })
    expect(() => parseGenericCsv(csv.replace('030,5', '1.000,00'), config)).toThrow(GenericCsvError)
  })

  it('só interpreta dia e mês ambíguos conforme a configuração', () => {
    const csv = signedHeader + '\n03/04/2024;Exemplo;-1,00'
    expect(parseGenericCsv(csv, signedTemplate)[0].date).toBe('2024-04-03')
    expect(parseGenericCsv(csv, { ...signedTemplate, dateFormat: 'MM/dd/yyyy' })[0].date).toBe('2024-03-04')
  })

  it('soma exatamente valores que excedem juntos o limite seguro de um lançamento', () => {
    const csv = statement('90.071.992.547.409,91', '90071992547409,91', '-0,01')
    const result = previewGenericCsv(csv, signedTemplate)
    expect(result.rows[0].amountInUnits).toBe(Number.MAX_SAFE_INTEGER)
    expect(result.totals).toEqual({ incomingCount: 2, outgoingCount: 1, incomingUnits: 18014398509481982n, outgoingUnits: 1n })
    expect(parseGenericCsv(csv, signedTemplate)[0].amount).toBe('90071992547409.91')
  })

  it('agrega erros por linha e campo, bloqueando inclusive as linhas válidas', () => {
    const csv = [signedHeader, '29/02/2024;"A\nB";1,20', '', '31/02/2024;  ;1,234', 'curta', ';;',
      signedHeader, '2024-01-01;X;0', '01/01/2024;"aberta;1'].join('\n')
    const preview = previewGenericCsv(csv, signedTemplate)
    expect(preview.rows).toHaveLength(1)
    expect(preview.errors.map(e => [e.line, e.code])).toEqual([
      [5, 'description'], [5, 'date'], [5, 'amount'], [6, 'width'],
      [7, 'description'], [7, 'date'], [7, 'amount'], [8, 'repeated_header'],
      [9, 'date'], [9, 'amount'], [10, 'malformed'],
    ])
    expect(preview.errors[2].column).toBe('Valor')
    expect(() => parseGenericCsv(csv, signedTemplate)).toThrow(expect.objectContaining({ errors: preview.errors }))
  })

  it.each(['', ' ', signedHeader, signedHeader + '\n', 'Data;Descrição;Descrição\n01/02/2024;X;1',
    'Data;;Valor\n01/02/2024;X;1', 'Data;Descrição;Valor\n01/02/2024;X;1;2',
  ])('não retorna lote parcial ou vazio %j', csv => {
    expect(() => parseGenericCsv(csv, signedTemplate)).toThrow(GenericCsvError)
  })

  it.each(['', '0', '-0,00', '0,000', '1,234', 'NaN', '1e4', 'Infinity', '1.23', '2.3.456,78',
    '3 12', '-+1', '−10', '(2)', '1-', 'R$ -+10', 'R$ - 12', 'US$ 2', '10,00 D', '1,2.3',
    '4,56,78', '1,', '1.234.56', '90071992547409,92', '9'.repeat(400),
  ])('rejeita valor sem inferir outra convenção %s', amount => {
    const preview = previewGenericCsv(statement(amount), signedTemplate)
    expect(preview.errors).toMatchObject([{ code: 'amount', line: 2, column: 'Valor' }])
    expect(preview.rows).toHaveLength(0)
  })

  it.each(['1,234.567', '1.234', '1,23', '1.234,56', '1,23,456.78'])(
    'não troca ponto decimal por milhar em %s', amount => {
      expect(() => parseGenericCsv(statement(amount), {
        ...signedTemplate, decimalSeparator: '.', thousandsSeparator: ',',
      })).toThrow(GenericCsvError)
    })

  it.each(['Saldo anterior', ' SALDO DO DIA ', 'Saldo disponível', '*** Saldo Final ***',
    'Opening balance', 'Closing Balance', 'Total de lançamentos',
  ])('sinaliza linha de saldo ou resumo sem ignorá-la %s', text => {
    const csv = signedHeader + '\n01/03/2024;' + text + ';50,00'
    expect(previewGenericCsv(csv, signedTemplate).errors).toMatchObject([{ code: 'balance', line: 2 }])
    expect(() => parseGenericCsv(csv, signedTemplate)).toThrow(GenericCsvError)
  })

  it('bloqueia moeda estrangeira e conflitos de direção em colunas auxiliares', () => {
    const csv = [
      signedHeader + ';Moeda;D/C',
      '01/03/2024;Exemplo;10,00;BRL;C',
      '02/03/2024;Exemplo;10,00;USD;C',
      '03/03/2024;Exemplo;10,00;BRL;D',
      '04/03/2024;Exemplo;-10,00;BRL;Crédito',
    ].join('\n')
    expect(previewGenericCsv(csv, signedTemplate).errors).toMatchObject([
      { code: 'currency', line: 3, column: 'Moeda' },
      { code: 'direction', line: 4, column: 'D/C' },
      { code: 'direction', line: 5, column: 'D/C' },
    ])
    expect(() => parseGenericCsv(csv, signedTemplate)).toThrow(GenericCsvError)
  })

  it('rejeita saldos marcados em uma coluna auxiliar', () => {
    const csv = signedHeader + ';Tipo\n01/03/2024;Exemplo;50,00;Saldo Inicial'
    expect(previewGenericCsv(csv, signedTemplate).errors).toMatchObject([{ column: 'Tipo', code: 'balance' }])
  })

  it.each([
    'Data,Valor,Identificador,Descrição\n01/03/2024,10,01,Exemplo',
    'Data,Valor,Identificador,Descrição,Descrição\n01/03/2024,10,01,Exemplo,X',
    'Data,Valor,Identificador,Texto\n01/03/2024,10,01,Exemplo',
  ])('não reinterpreta layouts nativos %s', text => {
    expect(previewGenericCsv(text, { ...signedTemplate, delimiter: ',' }).errors)
      .toContainEqual(expect.objectContaining({ code: 'native' }))
  })
})

describe('crédito e débito', () => {
  it('interpreta magnitudes com lado inativo vazio ou zerado e ignora a coluna de saldo', () => {
    const csv = [splitHeader, '01/02/2024;A;10;;10', '02/02/2024;B;0,00;0,10;9,90', '03/02/2024;C;;2,01;7,89'].join('\n')
    const result = previewGenericCsv(csv, splitTemplate)
    expect(result.errors).toEqual([])
    expect(result.totals).toEqual({ incomingCount: 1, outgoingCount: 2, incomingUnits: 1000n, outgoingUnits: 211n })
    expect(parseGenericCsv(csv, splitTemplate).map(tx => tx.direction)).toEqual(['in', 'out', 'out'])
  })

  it.each(['10;20', '-1;', ';-1', '0;0', ';', '2;abc', '1,2,3;0', '0;NaN'])(
    'rejeita combinação inconsistente %s', pair => {
      const csv = splitHeader + '\n01/02/2024;A;' + pair + ';99'
      expect(() => parseGenericCsv(csv, splitTemplate)).toThrow(GenericCsvError)
    })
})
