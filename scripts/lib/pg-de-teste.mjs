// PostgreSQL de verdade para os testes, sem instalar nada: usa o embedded-postgres num
// diretório temporário. Com ZAPFLOW_PG_TESTE (URL de administrador), usa esse servidor.
//
// O usuário da aplicação (zapflow_app) não é superusuário nem tem BYPASSRLS: é assim que o
// RLS vale, e é assim que deve ser em produção.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

const portaLivre = () =>
  new Promise((ok, erro) => {
    const s = net.createServer();
    s.once('error', erro);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

/** @returns {Promise<{ criarBanco: () => Promise<string>, parar: () => Promise<void> }>} */
export async function iniciarPostgres() {
  let admin = process.env.ZAPFLOW_PG_TESTE;
  let parar = async () => {};
  if (!admin) {
    const { default: EmbeddedPostgres } = await import('embedded-postgres');
    const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'zapflow-pg-'));
    const porta = await portaLivre();
    const senha = crypto.randomBytes(12).toString('hex');
    const servidor = new EmbeddedPostgres({
      databaseDir: path.join(pasta, 'dados'),
      user: 'postgres',
      password: senha,
      port: porta,
      persistent: false,
      initdbFlags: ['--encoding=UTF8', '--locale=C'],
      postgresFlags: ['-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'max_connections=300', '-c', 'listen_addresses=127.0.0.1'],
      onLog: () => {},
      onError: (m) => process.env.ZAPFLOW_PG_LOG && console.error(String(m)),
    });
    await servidor.initialise();
    await servidor.start();
    admin = `postgres://postgres:${senha}@127.0.0.1:${porta}/postgres`;
    parar = async () => {
      await servidor.stop().catch(() => {});
      fs.rmSync(pasta, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    };
  }
  // A mesma para todos os processos de teste deste servidor (cada um abre a própria conexão de administrador).
  const senhaApp = crypto.createHash('sha256').update(`teste:${admin}`).digest('hex').slice(0, 24);
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query('SELECT pg_advisory_lock(727275)'); // dois testes não criam o usuário ao mesmo tempo
  await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zapflow_app') THEN CREATE ROLE zapflow_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$`);
  await c.query(`ALTER ROLE zapflow_app PASSWORD '${senhaApp}'`);
  await c.query('SELECT pg_advisory_unlock(727275)');
  const criados = [];
  let fila = Promise.resolve();
  let modelo = process.env.ZAPFLOW_PG_MODELO || '';
  return {
    admin,
    /** Daqui em diante os bancos novos são cópia deste (já com o esquema): cada teste sobe mais rápido. */
    usarComoModelo(url) {
      modelo = new URL(url).pathname.slice(1);
      return modelo;
    },
    criarBanco({ vazio = false } = {}) {
      const base = vazio ? '' : modelo;
      const nome = `zf_teste_${crypto.randomBytes(5).toString('hex')}`;
      // Uma conexão só aceita um comando por vez.
      fila = fila.then(() => c.query(`CREATE DATABASE ${nome} OWNER zapflow_app TEMPLATE ${base ? `${base} STRATEGY FILE_COPY` : "template0 ENCODING 'UTF8'"}`));
      criados.push(nome);
      return fila.then(() => {
        const u = new URL(admin);
        u.username = 'zapflow_app';
        u.password = senhaApp;
        u.pathname = `/${nome}`;
        return u.href;
      });
    },
    async parar() {
      if (process.env.ZAPFLOW_PG_TESTE) for (const n of criados) await c.query(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`).catch(() => {});
      await c.end().catch(() => {});
      await parar();
    },
  };
}
