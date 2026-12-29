import Dexie, { type Table } from 'dexie';

import type { Account, Institution, AppSetting, ImportTemplate, ImportedFile, Transaction } from '../domain/types';
import { UNSCOPED } from '../domain/scope';
import { DB_NAME, DB_STORES_V3, DB_STORES, DB_VERSION } from './schema';

// Uma aba v3 pode reabrir a base já migrada e inserir extratos fora do
// índice composto. Só a ausência do campo no IndexedDB tem essa semântica.
function missingScope(file: ImportedFile) {
  return !Object.prototype.hasOwnProperty.call(file, 'scopeId');
}

// Dentro de uma transação rw sobre files. Não escolher um vencedor quando
// houver colisão: preservar todas as linhas para consulta e revisão.
export async function recoverFileScopes(files: Table<ImportedFile, string>) {
  const [total, indexed] = await Promise.all([files.count(), files.orderBy('[scopeId+hash]').count()]);
  if (total === indexed) return;

  const rows = await files.toCollection().raw().toArray();
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.hash, (counts.get(row.hash) ?? 0) + 1);
  const repairs = rows.filter(row => missingScope(row) && counts.get(row.hash) === 1);
  if (repairs.length) await files.bulkPut(repairs.map(row => ({ ...row, scopeId: UNSCOPED })));
}

export class OrganizadorFinancasDB extends Dexie {
  institutions!: Table<Institution, string>;
  accounts!: Table<Account, string>;
  files!: Table<ImportedFile, string>;
  transactions!: Table<Transaction, string>;
  templates!: Table<ImportTemplate, string>;
  settings!: Table<AppSetting, string>;

  constructor(name = DB_NAME) {
    super(name);

    this.version(3).stores(DB_STORES_V3);
    this.version(DB_VERSION).stores(DB_STORES).upgrade(async tx => {
      // O índice composto ignora chaves ausentes. Preencha todas na própria
      // transação de versão e deixe qualquer falha abortar a mudança de schema.
      await tx.table('files').toCollection().modify(file => {
        if ('scopeId' in file) throw new Error('Escopo inesperado em extrato da versão 3.');
        file.scopeId = UNSCOPED;
      });
    });

    // A leitura cobre também gravações tardias com esta conexão ainda aberta.
    this.files.hook('reading', file =>
      file && missingScope(file) ? { ...file, scopeId: UNSCOPED } : file);
    this.on('ready', database => {
      const files = database.table<ImportedFile, string>('files');
      return database.transaction('rw', files, () => recoverFileScopes(files));
    }, true);
  }
}

export const db = new OrganizadorFinancasDB();
