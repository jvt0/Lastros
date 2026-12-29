import type { Account, Institution, AppSetting, ImportTemplate, ImportedFile, Transaction } from '../domain/types';

export const DB_NAME = 'organizador-financas-db';
export const DB_VERSION = 4;

export const DB_STORES_V3 = {
  files: 'id, &hash, name, sourceType, uploadedAt',
  transactions:
    'id, &fingerprint, fileId, source, dateTs, direction, amountInUnits, currency, counterpartyNormalized, [fileId+dateTs], [source+dateTs], [direction+dateTs], [counterpartyNormalized+dateTs]',
  templates: 'id, name',
  settings: '&key',
} as const;

export const DB_STORES = {
  ...DB_STORES_V3,
  files: 'id, hash, &[scopeId+hash], name, sourceType, uploadedAt',
  institutions: 'id',
  accounts: 'id, institutionId',
} as const;

export type StoreName = keyof typeof DB_STORES;

export type DatabaseTables = {
  institutions: Institution;
  accounts: Account;
  files: ImportedFile;
  transactions: Transaction;
  templates: ImportTemplate;
  settings: AppSetting;
};
