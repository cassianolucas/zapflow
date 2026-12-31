// Onde os dados ficam.
//
// Com DATABASE_URL: PostgreSQL, um banco e um schema (public) para todos os clientes do SaaS.
//   O isolamento é por registro: tenant_id (e unidade_id nas tabelas de negócio).
// Sem ela: SQLite, para uso local e desenvolvimento. Um arquivo por unidade e um tenant só.
import { DatabaseSync } from 'node:sqlite';
import { PgDatabaseSync, fecharConexoes } from './pg/database.mjs';

const URL_DO_BANCO = process.env.DATABASE_URL || '';
export const USA_POSTGRES = Boolean(URL_DO_BANCO);

export function abrirSqlite(arquivo) {
  return new DatabaseSync(arquivo);
}

/** @param {{ tipo: 'unidade'|'tenant'|'sistema', tenantId?: string, unidadeId?: string }} escopo */
export function abrirPostgres(escopo) {
  return new PgDatabaseSync(URL_DO_BANCO, escopo);
}

export function encerrarPostgres() {
  if (USA_POSTGRES) fecharConexoes(URL_DO_BANCO);
}
