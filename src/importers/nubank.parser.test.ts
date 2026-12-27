import { describe, it, expect } from 'vitest';
import { parseNubankCsv } from './nubank.parser';

describe('Nubank Parser', () => {
  it('deve extrair transações de um CSV padrão do Nubank', () => {
    const csvNubank = `Data,Valor,Identificador,Descrição
01/08/2025,240.00,id-123,Transferência Recebida - Thiago
01/08/2025,-40.00,id-456,Transferência enviada pelo Pix - Cayo`;

    const result = parseNubankCsv(csvNubank, 'nu_teste.csv');

    expect(result).toHaveLength(2);
    expect(result[0].amount).toBe('240.00');
    expect(result[1].amount).toBe('-40.00');
    expect(result[1].description).toContain('Pix - Cayo');
  });

  it('ignora registros completamente vazios', () => {
    const csvComBuracos = `Data,Valor,Identificador,Descrição
01/08/2025,10.00,id-1,Ok
, , ,
02/08/2025,20.00,id-2,Ok`;

    const result = parseNubankCsv(csvComBuracos);
    expect(result).toHaveLength(2);
  });

  it('retorna array vazio quando CSV contém apenas o cabeçalho sem linhas de dados', () => {
    const csvSoHeader = `Data,Valor,Identificador,Descrição`;
    expect(parseNubankCsv(csvSoHeader, 'vazio.csv')).toHaveLength(0);
  });

  it('rejeita o arquivo quando uma linha tem menos de quatro colunas', () => {
    const csv = `Data,Valor,Identificador,Descrição
01/08/2025,100.00,id-1,Pagamento Completo
01/08/2025,50.00`;
    expect(() => parseNubankCsv(csv)).toThrow(/Linha 3.*4 colunas/);
  });

  it('preserva unicode e emoji na descrição raw', () => {
    const csv = `Data,Valor,Identificador,Descrição
01/08/2025,10.00,id-1,☕ Café da Manhã — Yûko 高木`;
    const result = parseNubankCsv(csv);

    expect(result[0].description).toContain('☕');
    expect(result[0].description).toContain('Café');
    expect(result[0].description).toContain('高木');
  });

  it('define bankName como Nubank em todas as transações', () => {
    const csv = `Data,Valor,Identificador,Descrição
01/08/2025,10.00,id-1,Pagamento A
02/08/2025,20.00,id-2,Pagamento B`;
    const result = parseNubankCsv(csv);

    expect(result.every(r => r.bankName === 'Nubank')).toBe(true);
  });

  it('lida com BOM UTF-8 no início do arquivo (export do Mac/Excel)', () => {
    // \uFEFF é o BOM — stripBom em parseCsvText deve removê-lo antes do parse
    const csv = `\uFEFFData,Valor,Identificador,Descrição
01/08/2025,10.00,id-1,Pagamento`;
    const result = parseNubankCsv(csv, 'bom.csv');

    expect(result).toHaveLength(1);
    expect(result[0].amount).toBe('10.00');
    expect(result[0].description).toBe('Pagamento');
  });

  it('mapeia colunas reordenadas e devolve identificador e direção', () => {
    const csv = 'Identificador,Descrição,Data,Valor\n id-1 ,Café,01/08/2025,-0.01';
    expect(parseNubankCsv(csv)[0]).toMatchObject({
      bankTransactionId: 'id-1', direction: 'out', sourceLine: 2,
    });
  });

  it.each([
    ['Data,Valor,ID,Descrição', /Linha 1.*Identificador/],
    ['Data,Valor,Identificador,Descrição,VALOR', /Linha 1.*repetidas/],
  ])('rejeita cabeçalho inválido %s', (csv, error) => {
    expect(() => parseNubankCsv(csv)).toThrow(error);
  });

  it('reporta malformações na linha física após células com quebra de linha', () => {
    const csv = 'Data,Valor,Identificador,Descrição\r\n' +
      '01/08/2025,1.00,id-1,"Primeira\r\nsegunda"\r\n\r\n' +
      '31/04/2025,-1.234,id-2,Teste\r\n' +
      '01/08/2025,1.00,id-3,"Sem aspas finais';

    expect(() => parseNubankCsv(csv)).toThrow(/Linha 5.*Data inválida.*Valor inválido[\s\S]*Linha 6.*CSV malformado/);
  });

  it.each(['NaN', 'Infinity', '1e3', '--1.00', 'R$ 4.05', '0', '90071992547409.92'])(
    'rejeita o valor %s',
    amount => expect(() => parseNubankCsv(`Data,Valor,Identificador,Descrição\n01/08/2025,${amount},id-1,Teste`))
      .toThrow(/Linha 2/),
  );
});
