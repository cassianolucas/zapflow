// Roda cada scripts/test-*.mjs num processo próprio, alguns ao mesmo tempo.
// Uso: npm test                      (SQLite em memória)
//      npm run test:pg               (PostgreSQL: cada arquivo num banco novo)
//      node scripts/run-tests.mjs [--pg] [filtro]
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { iniciarPostgres } from './lib/pg-de-teste.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const comPg = args.includes('--pg');
const filtro = new RegExp(args.find((a) => !a.startsWith('--')) || '.');
// Têm casos que dependem de dados de uma base local (o contato "Fernanda"); a base em memória não tem.
const SKIP = new Set(['test-consult-2.1.mjs', 'test-consult-3.0.mjs']);
// Só existem no PostgreSQL (vários tenants) ou só no SQLite (arquivos de banco e sessão local).
const SO_PG = /^test-(tenant|migracao-saas)/;
const LIMITE_MS = 180_000;
const files = readdirSync(dir)
  .filter((f) => /^test-.+\.mjs$/.test(f) && !SKIP.has(f) && filtro.test(f) && (comPg || !SO_PG.test(f)))
  .sort();

const pg = comPg ? await iniciarPostgres() : null;
if (pg) {
  // O esquema é criado uma vez, do zero, por uma subida normal do servidor; os testes de tenant usam banco vazio.
  const url = await pg.criarBanco({ vazio: true });
  const r = spawnSync(process.execPath, [path.join(dir, '../server/index.mjs')], { env: { ...process.env, DATABASE_URL: url, ZAPFLOW_SO_ESQUEMA: '1', NODE_ENV: 'test', ZAPFLOW_TEST_MEMORY: '1' }, encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(`O esquema não subiu no PostgreSQL:\n${r.stderr}`);
    await pg.parar();
    process.exit(1);
  }
  process.env.ZAPFLOW_PG_MODELO = pg.usarComoModelo(url);
}
const failed = [];
const fila = [...files];

async function rodar(f) {
  const env = { ...process.env, NODE_ENV: 'test', ZAPFLOW_TEST_MEMORY: '1' };
  delete env.DATABASE_URL;
  if (pg) Object.assign(env, { DATABASE_URL: await pg.criarBanco({ vazio: SO_PG.test(f) }), ZAPFLOW_PG_TESTE: pg.admin });
  // Os testes antigos usam as URLs públicas de uma instalação só, sem ?u=.
  if (pg && !SO_PG.test(f)) env.ZAPFLOW_UNIDADE_PUBLICA = 'principal';
  let saida = '';
  const code = await new Promise((ok) => {
    const p = spawn(process.execPath, [path.join(dir, f)], { env });
    const relogio = setTimeout(() => {
      saida += '\n[tempo esgotado]';
      p.kill();
    }, LIMITE_MS);
    p.stdout.on('data', (d) => (saida += d));
    p.stderr.on('data', (d) => (saida += d));
    p.on('close', (c) => {
      clearTimeout(relogio);
      ok(c);
    });
  });
  console.log(`\n${code === 0 ? '✓' : '✗'} ${f}\n${saida.trimEnd()}`);
  if (code !== 0) failed.push(f);
}

const aoMesmoTempo = Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)));
try {
  await Promise.all(Array.from({ length: aoMesmoTempo }, async () => { while (fila.length) await rodar(fila.shift()); }));
} finally {
  await pg?.parar();
}

console.log(`\n${files.length - failed.length}/${files.length} arquivos de teste passaram${comPg ? ' (PostgreSQL)' : ' (SQLite)'}.`);
if (failed.length) {
  console.log(`Falharam: ${failed.sort().join(', ')}`);
  process.exit(1);
}
