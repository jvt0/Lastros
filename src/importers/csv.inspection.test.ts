import { describe, expect, it } from 'vitest'
import { detectEncoding } from '../utils/encoding'
import { detectImporter } from './detector'
import { inspectCsv } from './csv.inspection'
import { parseInterCsv } from './inter.parser'
import { parseNubankCsv } from './nubank.parser'

describe('detecção de layouts', () => {
  it('exige as quatro colunas do Nubank e preserva BOM, reordenação e aspas', () => {
    const csv = '\uFEFF\r\n"Identificador","DESCRIÇÃO",Extra,Data,Valor\r\n01,Exemplo,X,29/02/2024,-0.01'
    expect(detectImporter(csv).sourceType).toBe('nubank')
    expect(parseNubankCsv(csv)[0]).toMatchObject({ sourceLine: 3, amount: '-0.01', bankTransactionId: '01' })
  })

  it('preserva o Inter com metadados em várias colunas e com cabeçalho reordenado', () => {
    const csv = 'Conta;Agência;Período\nSaldo;1,01\n\nValor;Histórico;Data Lançamento;Descrição\n1,00;Pix;29/02/2024;Teste'
    expect(detectImporter(csv).sourceType).toBe('inter')
    expect(parseInterCsv(csv)[0]).toMatchObject({ sourceLine: 5, amount: '1.00' })
  })

  it('prioriza o layout completo do Inter sobre uma coluna adicional de identificação', () => {
    const csv = 'De;01/01/2024;31/01/2024\nData Lançamento;Histórico;Descrição;Valor;Identificador\n01/01/2024;Pix;Teste;1,00;1'
    expect(detectImporter(csv).sourceType).toBe('inter')
    expect(parseInterCsv(csv)[0]).toMatchObject({ sourceLine: 3, amount: '1.00' })
  })

  it.each([
    'Data;Descrição;Crédito;Débito;Identificador\n29/02/2024;X;0,01;;01',
    'Data,Valor,Histórico\n29/02/2024,0.01,X',
    'Data,Descrição,Valor\n29/02/2024,X,0.01',
    'Dia;Texto;Crédito;Débito\n2024-02-29;X;1,00;',
    'x\ty\tz\n2024-02-29\tX\t1',
  ])('não atribui instituição a um layout configurável %s', csv => {
    expect(detectImporter(csv).sourceType).toBe('generic')
  })

  it.each([
    'Data,Valor,Identificador,Detalhe\n29/02/2024,0.01,01,X',
    'Data;Valor;Identificador;Descrição\n29/02/2024;0.01;01;X',
    'Data,Valor,Identificador,Descrição,Data\n29/02/2024,0.01,01,X,x',
    'Data Lançamento;Histórico;Valor\n29/02/2024;X;0,01',
    'Data Lançamento,Histórico,Descrição,Valor\n29/02/2024,X,Y,0.01',
  ])('sinaliza assinatura nativa incompleta ou incompatível %s', csv => {
    expect(detectImporter(csv)).toMatchObject({ sourceType: 'unknown', suspectedNative: expect.any(String) })
  })

  it('mantém a identificação nativa para o parser relatar uma linha inválida', () => {
    const csv = 'Data,Valor,Identificador,Descrição\n31/02/2024,"1.2.3",01,"aspas abertas'
    expect(detectImporter(csv).sourceType).toBe('nubank')
    expect(() => parseNubankCsv(csv)).toThrow(/Linha 2.*malformado/)
  })

  it.each(['', '\uFEFF  \r\n', 'um texto livre', 'a,b,c\n1,2,3', 'Data|Valor|Descrição\n29/02/2024|1|X',
    'A,B,C\n29/02/2024,X,Y', 'Data,Valor\n29/02/2024,10', 'Data,Valor,Texto\n29/02/2024,1,"abc', 'Data,Valor,Texto',
  ])('rejeita formato desconhecido, vazio ou incompatível %s', text => {
    expect(detectImporter(text).sourceType).toBe('unknown')
  })
})

describe('inspeção física do CSV', () => {
  it.each(['\n', '\r\n', '\r'])('preserva posição, aspas escapadas e separadores com %j', newline => {
    const raw = '2024-02-29;"α; ""β""' + newline + '🍎";1,00'
    const csv = ['Instituição sintética', '', 'Dia;Histórico;Valor', raw, ' ', '2024-03-01;X;-0,01'].join(newline)
    const result = inspectCsv(csv)
    expect(result).toMatchObject({ delimiter: ';', headerRowIndex: 2, headers: ['Dia', 'Histórico', 'Valor'], errors: [] })
    expect(result.rows).toMatchObject([
      { line: 4, endLine: 5, raw, cells: ['2024-02-29', 'α; "β"' + newline + '🍎', '1,00'] },
      { line: 7, endLine: 7 },
    ])
  })

  it('localiza a tabela depois de metadados com colunas, datas e várias linhas vazias', () => {
    const preamble = 'Agência;Conta;Titular\nPeríodo;01/01/2024;31/01/2024' + '\n'.repeat(120)
    const csv = preamble + 'Data;Descrição;Valor\n01/01/2024;Exemplo;1'
    const result = inspectCsv(csv)
    expect(result).toMatchObject({ headerRowIndex: 121, errors: [], rows: [{ line: 123 }] })
    expect(detectImporter(csv).sourceType).toBe('generic')
  })

  it('permite escolher uma linha física, sem recortar uma célula multilinha', () => {
    const csv = '"Folha\nTeste"\tX\tY\n\nA\tB\tC\n03/04/2024\t"loja\t☕"\t-1'
    const result = inspectCsv(csv, { headerRowIndex: 3, delimiter: '\t' })
    expect(result.errors).toEqual([])
    expect(result.rows).toMatchObject([{ line: 5, cells: ['03/04/2024', 'loja\t☕', '-1'] }])
    for (const headerRowIndex of [1, 2, 20, -1, 0.3]) {
      expect(inspectCsv(csv, { headerRowIndex, delimiter: '\t' }).errors.length).toBeGreaterThan(0)
    }
  })

  it('não esconde o primeiro bloco de dados ao selecionar cabeçalho repetido', () => {
    const csv = 'Data;Texto;Valor\n2024-03-01;X;1\nData;Texto;Valor\n2024-03-02;Y;2'
    expect(inspectCsv(csv, { headerRowIndex: 2 }).errors).toMatchObject([{ code: 'repeated_header', line: 1 }])
  })

  it.each(['Data;;Valor', 'Data;DATA;Valor', 'Data;Descrição;descricao', 'Data;Valor'])(
    'recusa cabeçalho incompleto ou repetido %s', header => {
      expect(inspectCsv(header + '\n2024-01-01;Exemplo;1').errors[0].code).toBe('header')
    })

  it('relata erros físicos sem descartar o trecho válido', () => {
    const csv = 'Data,Texto,Valor\n2024-01-01,"x\ny",1\n\n2024-01-02,curta\ndata,Texto,VALOR\n2024-01-03,"aberta,2'
    const result = inspectCsv(csv)
    expect(result.rows).toHaveLength(1)
    expect(result.errors).toMatchObject([
      { line: 5, code: 'width' }, { line: 6, code: 'repeated_header' }, { line: 7, code: 'malformed' },
    ])
  })

  it('rejeita aspas soltas em campo não delimitado', () => {
    expect(inspectCsv('Dia;Texto;Valor\n2024-01-01;x"y;1').errors).toMatchObject([{ line: 2, code: 'malformed' }])
  })
})

describe('codificação', () => {
  const encoder = new TextEncoder()
  it.each(['', '\uFEFF'])('preserva UTF-8, inclusive fora do alfabeto latino', bom => {
    const bytes = encoder.encode(bom + 'Data;Descrição;Valor\n2024-02-29;高木 🍎 محمد;1')
    expect(detectEncoding(bytes)).toBe('utf-8')
    expect(inspectCsv(bytes.buffer).rows[0].cells[1]).toBe('高木 🍎 محمد')
  })

  it('exige seleção de Windows-1252 e distingue a pontuação dessa página de código', () => {
    const bytes = Uint8Array.from([...encoder.encode('Dia;Texto;Valor\n2024-03-01;'), 0x93, 0xe9, 0x94, 59, 49])
    expect(detectEncoding(bytes)).toBe('unknown')
    expect(inspectCsv(bytes).errors[0].code).toBe('encoding')
    expect(inspectCsv(bytes, { encoding: 'windows-1252' }).rows[0].cells[1]).toBe('“é”')
  })

  it('rejeita BOM contraditório, UTF-8 truncado, controles e texto já corrompido', () => {
    expect(inspectCsv(encoder.encode('\uFEFFX'), { encoding: 'windows-1252' }).errors[0].code).toBe('encoding')
    for (const value of [new Uint8Array([0xef, 0xbb, 0xbf, 0xc3]), '\0', 'a\ufffdb']) {
      expect(inspectCsv(value).errors[0].code).toBe('encoding')
    }
  })
})
