import type { GenericImportTemplate } from './generic.mapping'

// Apenas dados sintéticos para os testes do motor e do pipeline.
export const signedTemplate: GenericImportTemplate = {
  bankName: 'Instituição Alfa', delimiter: ';', headerRowIndex: 0,
  dateColumn: 'Data', dateFormat: 'dd/MM/yyyy', descriptionColumn: 'Descrição',
  amountColumn: 'Valor', decimalSeparator: ',', thousandsSeparator: '.', negativeMeansOutflow: true,
}

export const splitTemplate: GenericImportTemplate = {
  ...signedTemplate, amountColumn: undefined, creditColumn: 'Crédito', debitColumn: 'Débito',
}

export const identifiedTemplate: GenericImportTemplate = {
  ...signedTemplate, counterpartyColumn: 'Contraparte',
  trustedBankId: { column: 'ID', institutionId: 'inst:A', accountId: 'conta-01' },
}

export const signedHeader = 'Data;Descrição;Valor'
export const identifiedHeader = signedHeader + ';Contraparte;ID'
export const splitHeader = 'Data;Descrição;Crédito;Débito;Saldo'

export function statement(...values: string[]) {
  return [signedHeader, ...values.map(value => '29/02/2024;Exemplo;' + value)].join('\n')
}
