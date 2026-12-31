// Todo SQL escrito no servidor tem de passar pelo escopo de tenant e ser aceito pelo PostgreSQL.
// Lê os textos SQL do código (os que não dependem de variável), aplica o escopo e pede o plano
// (EXPLAIN não executa nada). Pega o que nenhum outro teste chega a rodar.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

assert.ok(process.env.DATABASE_URL, 'este teste precisa do PostgreSQL (npm run test:pg)');
await import('../server/index.mjs');
const { abrirPostgres } = await import('../server/banco.mjs');
const { BASE } = await import('../server/db.mjs');
const { traduzir } = await import('../server/pg/sql.mjs');

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../server');
const arquivos = fs.readdirSync(raiz, { recursive: true }).map(String).filter((f) => f.endsWith('.mjs') && !/^(pg|tenancy)[\\/]/.test(f));
// Trechos que só rodam no SQLite (o tenant único da instalação local).
const SO_SQLITE = /INSERT OR IGNORE INTO tenants|INSERT OR IGNORE INTO tenant_users/;
const bancos = {
  unidade: abrirPostgres({ tipo: 'unidade', tenantId: BASE.tenantId, unidadeId: BASE.unidadeId }),
  tenant: abrirPostgres({ tipo: 'tenant', tenantId: BASE.tenantId }),
  sistema: BASE.sistema,
};
const CHAMADA = /\b(\w+)\s*\.\s*prepare\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`)\s*\)/g;
const falhas = [];
let conferidos = 0;
let comVariavel = 0;
for (const f of arquivos) {
  const codigo = fs.readFileSync(path.join(raiz, f), 'utf8');
  for (const m of codigo.matchAll(CHAMADA)) {
    const banco = { db: 'unidade', redeDb: 'tenant', sistemaDb: 'sistema' }[m[1]];
    if (!banco) continue;
    const sql = (m[2] ?? m[3] ?? m[4]).replace(/\\(['"`\\])/g, '$1').replace(/\\n/g, '\n');
    // Trecho montado na hora (nome de coluna, lista de "?"): os testes de rota cobrem.
    if (sql.includes('${')) { comVariavel += 1; continue; }
    if (/^\s*(PRAGMA|BEGIN|COMMIT|ROLLBACK)/i.test(sql) || SO_SQLITE.test(sql)) continue;
    const linha = codigo.slice(0, m.index).split('\n').length;
    try {
      const { texto, params } = traduzir(sql, { escopo: banco, chaveDe: (t) => ({ chave: bancos[banco].cru(`SELECT a.attname::text AS c FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey) WHERE i.indrelid = to_regclass($1) AND i.indisprimary`, [t]).map((r) => r.c) }) });
      if (banco !== 'sistema' && !/__|tenant_id|auth_users|sqlite_master|information_schema|pragma_table_info/.test(texto)) falhas.push(`${f}:${linha} saiu sem escopo: ${texto.slice(0, 120)}`);
      bancos[banco].cru(`EXPLAIN ${texto}`, params.map(() => null));
      conferidos += 1;
    } catch (e) {
      // O índice de busca do SQLite (FTS5) não existe no PostgreSQL; o código cai no LIKE.
      if (/consult_fts/.test(sql)) continue;
      falhas.push(`${f}:${linha} [${banco}] ${e.message.slice(0, 140)}\n      ${sql.replace(/\s+/g, ' ').slice(0, 150)}`);
    }
  }
}
if (falhas.length) {
  console.error(`${falhas.length} consultas com problema:\n  ${falhas.join('\n  ')}`);
  process.exit(1);
}
assert.ok(conferidos > 900, `poucas consultas conferidas (${conferidos})`);
console.log(`✅ ${conferidos} consultas do servidor com escopo de tenant e aceitas pelo PostgreSQL (${comVariavel} montadas em tempo de execução ficam para os testes de rota).`);
process.exit(0);
