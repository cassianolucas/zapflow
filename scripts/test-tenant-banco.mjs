// As duas barreiras por dentro: o escopo no SQL, as chaves e o RLS no PostgreSQL, os helpers e os jobs.
import assert from 'node:assert/strict';
import { abrirBancoInteiro } from './lib/banco-inteiro.mjs';

assert.ok(process.env.DATABASE_URL, 'este teste precisa do PostgreSQL (npm run test:pg)');
process.env.PORT = '0';
await import('../server/index.mjs');
const { BASE, db, naUnidade, noTenant } = await import('../server/db.mjs');
const { idsDasUnidadesAtivas, redeDb } = await import('../server/rede.mjs');
const { abrirPostgres } = await import('../server/banco.mjs');
const { criarOrganizacao } = await import('../server/tenancy/tenants.mjs');
const T = await import('../server/tenancy/contexto.mjs');
const { traduzir } = await import('../server/pg/sql.mjs');
const { rodarRegrasDeTempo, salvarRegra } = await import('../server/regras.mjs');
const { registrarEvento } = await import('../server/rastro.mjs');

const banco = await abrirBancoInteiro(process.env.DATABASE_URL);
const caso = async (nome, fn) => {
  await fn();
  console.log(`  ✓ ${nome}`);
};
const A = { tenantId: BASE.tenantId, unidadeId: BASE.unidadeId };
const B = criarOrganizacao({ nome: 'Empresa B', pessoa: { nome: 'Bia', email: 'bia@b.local', hash: 'x' } });
const t = new Date().toISOString();

await caso('esquema: um schema só; tenant_id obrigatório, na frente das chaves e com FK; RLS forçado', async () => {
  const esquemas = (await banco.ler("SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'")).map((x) => x.nspname);
  assert.deepEqual(esquemas, ['public']);
  const tabelas = await banco.tabelas();
  const colunas = await banco.colunas();
  const GLOBAIS = { tenants: 'id', auth_users: null, auth_sessions: 'tenant_id', auth_audit_log: 'tenant_id', plataforma_admins: null, plataforma_auditoria: null, plataforma_planos: null };
  assert.ok(tabelas.length > 100);
  for (const x of tabelas) {
    assert.ok(x.rls && x.forcado, `${x.tabela} sem RLS forçado`);
    if (x.tabela in GLOBAIS) continue;
    assert.ok(['unidade', 'tenant'].includes(x.escopo), `${x.tabela} sem escopo`);
    for (const c of x.escopo === 'unidade' ? ['tenant_id', 'unidade_id'] : ['tenant_id']) {
      const col = colunas.find((k) => k.tabela === x.tabela && k.coluna === c);
      assert.ok(col && !col.nulo && col.padrao === null, `${x.tabela}.${c} tem de ser obrigatória e sem valor padrão`);
    }
  }
  const chaves = await banco.ler(`SELECT c.relname::text AS tabela, x.relname::text AS indice, i.indisunique AS unica, (SELECT array_agg(a.attname::text ORDER BY k.n) FROM unnest(i.indkey) WITH ORDINALITY k(n1, n) JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.n1) AS colunas
    FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_class x ON x.oid = i.indexrelid WHERE c.relnamespace = 'public'::regnamespace`);
  // Só o id da unidade é único no banco inteiro: é por ele que a URL pública acha a organização.
  const fora = chaves.filter((k) => !(k.tabela in GLOBAIS) && k.colunas?.[0] !== 'tenant_id' && !['idx_unidade_id_global', 'idx_tenant_users_user'].includes(k.indice));
  assert.deepEqual(fora, [], 'índice ou chave sem tenant_id na frente');
  const fks = await banco.ler(`SELECT conrelid::regclass::text AS tabela, confrelid::regclass::text AS alvo FROM pg_constraint WHERE contype = 'f'`);
  for (const x of tabelas.filter((k) => !(k.tabela in GLOBAIS))) {
    assert.ok(fks.some((f) => f.tabela === x.tabela && f.alvo === 'tenants'), `${x.tabela} sem FK para tenants`);
    if (x.escopo === 'unidade') assert.ok(fks.some((f) => f.tabela === x.tabela && f.alvo === 'rede_unidades'), `${x.tabela} sem FK para a unidade`);
  }
});

await caso('ids e telefones iguais em organizações diferentes não se misturam', () => {
  for (const [o, nome] of [[A, 'da A'], [B, 'da B']]) naUnidade(o.unidadeId, () => db.prepare('INSERT INTO contacts (id, name, phone, created_at) VALUES (?, ?, ?, ?)').run('mesmo_id', nome, '5531999990000', t));
  naUnidade(B.unidadeId, () => {
    assert.deepEqual(db.prepare('SELECT name FROM contacts WHERE id = ?').all('mesmo_id').map((x) => x.name), ['da B']);
    const meus = db.prepare('SELECT COUNT(*) n FROM contacts').get().n;
    assert.equal(db.prepare("UPDATE contacts SET name = 'mudou' WHERE id = ? OR 1 = 1").run('mesmo_id').changes, meus, 'nem o OR escapa do escopo');
    assert.throws(() => db.prepare('INSERT INTO contacts (id, name, phone, created_at) VALUES (?, ?, ?, ?)').run('outro', 'x', '5531999990000', t), /UNIQUE constraint failed/);
    db.prepare("INSERT INTO messages (id, contact_id, sender, body, created_at) VALUES ('m1', 'mesmo_id', 'client', 'oi', ?)").run(t);
    db.prepare("DELETE FROM contacts WHERE id = 'mesmo_id'").run();
  });
  naUnidade(A.unidadeId, () => assert.equal(db.prepare("SELECT name FROM contacts WHERE id = 'mesmo_id'").get().name, 'da A'));
});

await caso('RLS: sem o filtro no SQL, o banco segura do mesmo jeito', () => {
  naUnidade(B.unidadeId, () => {
    // cru() é o SQL do PostgreSQL direto, como se o escopo da aplicação tivesse falhado.
    assert.equal(db.cru('SELECT * FROM contacts').filter((c) => c.tenant_id !== B.tenantId).length, 0);
    assert.equal(db.cru(`UPDATE contacts SET name = 'x' WHERE tenant_id = '${A.tenantId}' RETURNING id`).length, 0);
    assert.equal(db.cru(`DELETE FROM contacts WHERE tenant_id = '${A.tenantId}' RETURNING id`).length, 0);
    assert.throws(() => db.cru('INSERT INTO contacts (tenant_id, unidade_id, id, name, phone, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [A.tenantId, A.unidadeId, 'z', 'z', 'z', t]), /row-level security/);
    assert.deepEqual(db.cru('SELECT id FROM tenants').map((x) => x.id), [B.tenantId]);
    assert.deepEqual(db.cru('SELECT email FROM auth_users').map((x) => x.email), ['bia@b.local']);
    assert.equal(db.cru('SELECT 1 FROM auth_sessions').length, 0);
    assert.throws(() => db.cru("INSERT INTO plataforma_admins (user_id, created_at) SELECT id, 'x' FROM auth_users LIMIT 1"), /row-level security/, 'uma organização não cria admin da plataforma');
  });
  // Nem o módulo de login enxerga tabela de negócio.
  assert.equal(BASE.sistema.cru('SELECT 1 FROM contacts').length, 0);
});

await caso('o SQL do código não informa nem contorna o tenant', () => {
  const recusa = (sql, re) => assert.throws(() => traduzir(sql, { escopo: 'unidade' }), re, sql);
  recusa("INSERT INTO contacts (tenant_id, id) VALUES ('x', 'y')", /preenchida pelo servidor/);
  recusa("UPDATE contacts SET unidade_id = 'x'", /preenchida pelo servidor/);
  recusa("UPDATE contacts SET name = 'a', tenant_id = 'x' WHERE id = 1", /preenchida pelo servidor/);
  recusa("INSERT INTO contacts (id) VALUES (1) ON CONFLICT(id) DO UPDATE SET tenant_id = 'x'", /preenchida pelo servidor/);
  recusa('SELECT * FROM public.contacts', /esquema explícito/);
  recusa('SELECT * FROM contacts WHERE id = @__tenant', /reservado/);
  recusa('INSERT INTO contacts VALUES (1, 2)', /lista de colunas/);
  recusa('WITH x AS (DELETE FROM contacts RETURNING *) SELECT * FROM x', /WITH/);
  recusa('SELECT * FROM (contacts JOIN orders ON 1 = 1)', /parênteses/);
  recusa('SELECT * FROM contacts c JOIN orders o ON 1 = 1, products p', /vírgula/);
  recusa('TRUNCATE contacts', /não é aceito/);
  for (const sql of ['SELECT * FROM contacts, orders', 'SELECT (SELECT COUNT(*) FROM orders o WHERE o.contact_id = c.id) FROM contacts c', 'SELECT 1 FROM contacts UNION SELECT 1 FROM orders', 'SELECT * FROM (SELECT * FROM contacts) x JOIN orders o ON o.contact_id = x.id', 'WITH k AS (SELECT * FROM contacts) SELECT * FROM k JOIN orders o ON o.contact_id = k.id', 'DELETE FROM contacts WHERE id IN (SELECT contact_id FROM orders)']) {
    const { texto } = traduzir(sql, { escopo: 'unidade' });
    assert.equal((texto.match(/unidade_id = \$\d+/g) || []).length, 2, `as duas tabelas filtradas em: ${texto}`);
  }
});

await caso('helpers: contexto, exigência, acesso e filtro', () => {
  assert.throws(() => T.requireTenant(), (e) => e.status === 403 && e.code === 'SEM_TENANT');
  assert.throws(() => db.prepare('SELECT 1 FROM contacts').get(), (e) => e.code === 'SEM_UNIDADE', 'sem contexto não há unidade "padrão"');
  assert.throws(() => redeDb.prepare('SELECT 1 FROM rede_unidades').get(), (e) => e.code === 'SEM_TENANT');
  naUnidade(B.unidadeId, () => {
    const c = T.getTenantContext();
    assert.equal(c.tenantId, B.tenantId);
    assert.equal(c.unidadeId, B.unidadeId);
    assert.match(c.empresaId, /^emp_/);
    assert.equal(T.assertTenantAccess({ unidadeId: B.unidadeId }).tenantId, B.tenantId);
    assert.throws(() => T.assertTenantAccess({ unidadeId: A.unidadeId }), (e) => e.status === 404);
    assert.throws(() => T.assertTenantAccess({ tenantId: A.tenantId }), (e) => e.status === 404);
    assert.throws(() => T.assertTenantAccess({}), (e) => e.status === 404);
    assert.throws(() => naUnidade(A.unidadeId, () => {}), (e) => e.code === 'TENANT_DIFERENTE', 'de dentro da B não se abre a A');
    assert.throws(() => noTenant(A.tenantId, () => {}), (e) => e.code === 'TENANT_DIFERENTE');
    assert.deepEqual(T.tenantWhere('u'), { sql: 'u.tenant_id = ?', params: [B.tenantId] });
    assert.equal(T.withTenantQuery((banco2) => banco2.prepare('SELECT COUNT(*) n FROM rede_unidades').get().n, { rede: true }), 1);
    assert.deepEqual(idsDasUnidadesAtivas(), [B.unidadeId], 'dentro de um pedido: só as da organização');
  });
});

await caso('jobs: a rodada passa por todas as organizações e grava em cada uma o que é dela', async () => {
  for (const [o, nome] of [[A, 'Cli A'], [B, 'Cli B']])
    naUnidade(o.unidadeId, () => {
      db.prepare('INSERT INTO contacts (id, name, phone, created_at) VALUES (?, ?, ?, ?)').run('cli_job', nome, '5531888880000', t);
      db.prepare("INSERT INTO orders (id, contact_id, customer_name, item_name, total_amount, op_stage, created_at) VALUES ('ped_job', 'cli_job', ?, 'x', 10, 'novo', '2025-01-01T10:00:00.000Z')").run(nome);
      salvarRegra(null, { nome: `Regra ${nome}`, gatilho: { tipo: 'cliente.sem_comprar', dias: 30 }, acoes: [{ tipo: 'atividade', texto: `Ligar para {cliente}` }] });
      salvarRegra(null, { nome: `Evento ${nome}`, gatilho: { tipo: 'proposta.aceita' }, acoes: [{ tipo: 'atividade', texto: `Evento de {cliente}` }] });
    });
  const ids = idsDasUnidadesAtivas();
  assert.deepEqual([...ids].sort(), [A.unidadeId, B.unidadeId].sort());
  for (const id of ids) await naUnidade(id, () => rodarRegrasDeTempo()); // o mesmo laço de iniciarRodadaDeRegras
  const exec = await banco.ler("SELECT tenant_id, resumo FROM regras_execucoes WHERE cliente_id = 'cli_job' ORDER BY resumo");
  assert.deepEqual(exec.map((x) => [x.tenant_id, /Cli (.)/.exec(x.resumo)[1]]), [[A.tenantId, 'A'], [B.tenantId, 'B']]);
  // Evento assíncrono (setImmediate): termina depois do pedido e continua na organização dele.
  naUnidade(B.unidadeId, () => registrarEvento({ clienteId: 'cli_job', entidade: { tipo: 'proposta', id: 'p1' }, tipo: 'proposta.aceita', resumo: 'x', autor: { autorNome: 'Teste' } }));
  await new Promise((ok) => setTimeout(ok, 600));
  const ev = await banco.ler("SELECT DISTINCT tenant_id FROM regras_execucoes WHERE chave LIKE 'ev:%'");
  assert.deepEqual(ev.map((x) => x.tenant_id), [B.tenantId]);
});

await caso('transação que falha no meio não deixa rastro, e a conexão não troca de dono', () => {
  naUnidade(B.unidadeId, () => {
    db.exec('BEGIN');
    db.prepare("INSERT INTO contacts (id, name, phone, created_at) VALUES ('tx', 'tx', 'tx', ?)").run(t);
    assert.throws(() => db.prepare("INSERT INTO contacts (id, name, phone, created_at) VALUES ('tx', 'tx', 'tx2', ?)").run(t));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM contacts WHERE id = 'tx'").get().n, 1, 'o erro não derruba a transação, como no SQLite');
    db.exec('ROLLBACK');
    assert.equal(db.prepare("SELECT COUNT(*) n FROM contacts WHERE id = 'tx'").get().n, 0);
  });
  assert.throws(() => abrirPostgres({ tipo: 'unidade', tenantId: A.tenantId }), /sem a unidade/);
  assert.throws(() => abrirPostgres({ tipo: 'tenant' }), /sem o tenant/);
  assert.throws(() => abrirPostgres({}), /sem escopo/);
  // Tenant de um com unidade de outro: o banco não deixa gravar.
  const torto = abrirPostgres({ tipo: 'unidade', tenantId: B.tenantId, unidadeId: A.unidadeId });
  assert.throws(() => torto.prepare("INSERT INTO contacts (id, name, phone, created_at) VALUES ('t', 't', 't', 't')").run(), /foreign key/);
});

await banco.fechar();
console.log('✅ Escopo no SQL, chaves, RLS, helpers e jobs isolam as organizações.');
process.exit(0);
