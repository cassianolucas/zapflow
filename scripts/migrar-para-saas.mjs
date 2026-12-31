// Leva uma instalação em SQLite (data/rede.sqlite, data/crm.sqlite, data/unidades/*.sqlite) para o
// PostgreSQL multi-tenant. Tudo o que existe vira UMA organização: o tenant padrão.
//
//   DATABASE_URL=postgres://... node scripts/migrar-para-saas.mjs [--dados=pasta] [--orfaos=quarentena] [--simular]
//
// - Os arquivos de origem nunca são alterados: há um backup conferido e o trabalho é numa cópia.
// - A importação é uma transação só: ou entra tudo, ou nada.
// - Pode rodar de novo: se já migrou, avisa e sai sem fazer nada.
// Passo a passo, volta atrás e riscos: docs/MULTI-TENANT.md
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { slugDe } from '../server/tenancy/esquema.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opcao = (nome) => args.find((a) => a.startsWith(`--${nome}=`))?.slice(nome.length + 3);
const DADOS = path.resolve(opcao('dados') || process.env.ZAPFLOW_DATA_DIR || path.join(RAIZ, 'data'));
const QUARENTENA = opcao('orfaos') === 'quarentena';
const SIMULAR = args.includes('--simular');
const URL_PG = process.env.DATABASE_URL;

const dizer = (m) => console.log(`[migração] ${m}`);
class Parar extends Error {}
const parar = (m) => {
  throw new Parar(m);
};
const uid = (p) => `${p}_${crypto.randomBytes(6).toString('hex')}`;
const aspas = (n) => `"${String(n).replace(/"/g, '""')}"`;
// Login antigo que morava no banco da unidade (já copiado para a rede) e índice de busca, que é refeito.
const IGNORAR_NA_UNIDADE = /^(auth_users|auth_sessions|auth_audit_log|sqlite_\w+|consult_fts\w*)$/;
const IGNORAR_NA_REDE = /^(auth_users|auth_sessions|auth_audit_log|tenants|tenant_users|tenant_settings|sqlite_\w+)$/;

function arquivosDeOrigem() {
  const lista = ['rede.sqlite', 'crm.sqlite'].filter((f) => fs.existsSync(path.join(DADOS, f)));
  const unidades = path.join(DADOS, 'unidades');
  if (fs.existsSync(unidades)) for (const f of fs.readdirSync(unidades)) if (f.endsWith('.sqlite')) lista.push(path.join('unidades', f));
  return lista;
}

/** Cópia consistente de cada banco (mesmo com o servidor ligado), conferida, e das chaves de cifra. */
function fazerBackup(arquivos) {
  const destino = path.join(DADOS, 'backups', `antes-do-saas-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(path.join(destino, 'unidades'), { recursive: true, mode: 0o700 });
  for (const f of arquivos) {
    const origem = new DatabaseSync(path.join(DADOS, f));
    const alvo = path.join(destino, f);
    origem.exec(`VACUUM INTO '${alvo.replace(/'/g, "''")}'`);
    origem.close();
    const copia = new DatabaseSync(alvo, { readOnly: true });
    const estado = copia.prepare('PRAGMA integrity_check').get();
    copia.close();
    if (Object.values(estado)[0] !== 'ok') parar(`O backup de ${f} não passou na conferência (${Object.values(estado)[0]}).`);
  }
  for (const k of ['.secret.key', '.chat.key']) if (fs.existsSync(path.join(DADOS, k))) fs.copyFileSync(path.join(DADOS, k), path.join(destino, k));
  return destino;
}

/** Sobe o servidor só para criar o que falta no banco, e sai. */
function prepararEsquema(env, onde) {
  const r = spawnSync(process.execPath, [path.join(RAIZ, 'server/index.mjs')], { cwd: RAIZ, env: { ...process.env, ZAPFLOW_TEST_MEMORY: '', ZAPFLOW_SO_ESQUEMA: '1', ...env }, encoding: 'utf8' });
  if (r.status !== 0) parar(`Não foi possível preparar o esquema (${onde}):\n${(r.stderr || r.stdout || '').slice(-2000)}`);
}

const tabelasDe = (banco) => banco.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((x) => x.name);

/** Linhas que apontam para um registro que não existe. Rodado de novo até não sobrar (uma puxa a outra). */
function separarOrfaos(banco, ignorar, onde) {
  const achados = [];
  for (;;) {
    const linhas = banco.prepare('PRAGMA foreign_key_check').all().filter((x) => !ignorar.test(x.table) && x.rowid !== null);
    if (!linhas.length) return achados;
    const vistos = new Set();
    for (const x of linhas) {
      const chave = `${x.table}|${x.rowid}`;
      if (vistos.has(chave)) continue;
      vistos.add(chave);
      const linha = banco.prepare(`SELECT * FROM ${aspas(x.table)} WHERE rowid = ?`).get(x.rowid);
      achados.push({ tabela: x.table, linha, motivo: `aponta para ${x.parent} que não existe`, onde });
    }
    if (!QUARENTENA) return achados;
    banco.exec('PRAGMA foreign_keys = OFF');
    for (const chave of vistos) {
      const i = chave.lastIndexOf('|');
      banco.prepare(`DELETE FROM ${aspas(chave.slice(0, i))} WHERE rowid = ?`).run(Number(chave.slice(i + 1))); // só na cópia de trabalho
    }
  }
}

async function main() {
  if (!URL_PG) parar('Defina DATABASE_URL com o PostgreSQL de destino.');
  const arquivos = arquivosDeOrigem();
  if (!arquivos.includes('crm.sqlite') || !arquivos.includes('rede.sqlite')) parar(`Não achei crm.sqlite e rede.sqlite em ${DADOS}. Abra a versão atual do Faluzap CRM uma vez antes de migrar.`);

  const c = new pg.Client({ connectionString: URL_PG });
  await c.connect();
  const abertos = []; // cópias SQLite abertas: fechar antes de apagar a pasta (no Windows ela fica presa)
  const abrirCopia = (f) => {
    const d = new DatabaseSync(path.join(trabalho, f));
    abertos.push(d);
    return d;
  };
  const trabalho = fs.mkdtempSync(path.join(os.tmpdir(), 'faluzap-migracao-'));
  const ler = async (sql, v) => (await c.query(sql, v)).rows;
  const contexto = (escopo, tenant = '', unidade = '', local = true) => c.query("SELECT set_config('app.escopo', $1, $4), set_config('app.tenant_id', $2, $4), set_config('app.unidade_id', $3, $4)", [escopo, tenant, unidade, local]);
  try {
    if (!(await ler('SELECT pg_try_advisory_lock(727276) AS ok'))[0].ok) parar('Outra migração está rodando neste banco.');
    // Já migrou? A unidade principal de origem já está no destino.
    const rede0 = new DatabaseSync(path.join(DADOS, 'rede.sqlite'), { readOnly: true });
    const idPrincipal = rede0.prepare('SELECT id FROM rede_unidades WHERE principal = 1').get()?.id;
    rede0.close();
    if (!idPrincipal) parar('A origem não tem unidade principal. Abra a versão atual do Faluzap CRM uma vez antes de migrar.');
    await contexto('sistema', '', '', false);
    if ((await ler("SELECT to_regclass('public.rede_unidades') AS t"))[0].t) {
      const ja = await ler('SELECT t.id, t.name FROM rede_unidades u JOIN tenants t ON t.id = u.tenant_id WHERE u.id = $1', [idPrincipal]);
      if (ja.length) {
        dizer(`Esta instalação já foi migrada para a organização "${ja[0].name}" (${ja[0].id}). Nada a fazer.`);
        return;
      }
      if ((await ler('SELECT 1 FROM tenant_users LIMIT 1')).length) parar('O PostgreSQL de destino já está em uso por outras contas. A migração precisa de um banco novo.');
    }

    dizer(`Origem: ${DADOS} (${arquivos.length} bancos)`);
    const backup = fazerBackup(arquivos);
    dizer(`Backup conferido: ${backup}`);

    // Cópia de trabalho, atualizada para o esquema desta versão.
    fs.cpSync(backup, trabalho, { recursive: true });
    prepararEsquema({ ZAPFLOW_DATA_DIR: trabalho, DATABASE_URL: '' }, 'cópia do SQLite');
    prepararEsquema({ ZAPFLOW_DATA_DIR: trabalho, DATABASE_URL: URL_PG }, 'PostgreSQL');

    const colunas = new Map();
    for (const x of await ler("SELECT table_name::text AS tabela, column_name::text AS coluna, data_type::text AS tipo, is_nullable = 'YES' AS nulo FROM information_schema.columns WHERE table_schema = 'public'")) {
      if (!colunas.has(x.tabela)) colunas.set(x.tabela, new Map());
      colunas.get(x.tabela).set(x.coluna, x);
    }
    const rede = abrirCopia('rede.sqlite');
    const unidades = rede.prepare('SELECT * FROM rede_unidades ORDER BY principal DESC, criado_em').all();
    const bancos = [{ onde: 'rede', banco: rede, ignorar: IGNORAR_NA_REDE, unidade: null }];
    for (const u of unidades) {
      const f = u.principal ? 'crm.sqlite' : path.join('unidades', u.arquivo || `${u.id}.sqlite`);
      if (!fs.existsSync(path.join(trabalho, f))) {
        dizer(`A unidade "${u.nome}" nunca foi aberta (sem ${f}): entra vazia.`);
        continue;
      }
      bancos.push({ onde: `unidade ${u.nome}`, banco: abrirCopia(f), ignorar: IGNORAR_NA_UNIDADE, unidade: u.id });
    }

    // Tudo o que existe na origem precisa ter lugar no destino. Nada some em silêncio.
    const semLugar = [];
    for (const b of bancos)
      for (const t of tabelasDe(b.banco).filter((x) => !b.ignorar.test(x))) {
        const n = b.banco.prepare(`SELECT COUNT(*) n FROM ${aspas(t)}`).get().n;
        if (!n) continue;
        if (!colunas.has(t)) semLugar.push(`${b.onde}: tabela ${t} (${n} linhas)`);
        else for (const k of b.banco.prepare(`PRAGMA table_info(${aspas(t)})`).all()) if (!colunas.get(t).has(k.name)) semLugar.push(`${b.onde}: ${t}.${k.name}`);
      }
    if (semLugar.length) parar(`Há dados sem lugar no PostgreSQL:\n  ${semLugar.join('\n  ')}`);

    const orfaos = bancos.flatMap((b) => separarOrfaos(b.banco, b.ignorar, b.onde).map((o) => ({ ...o, unidade: b.unidade })));
    if (orfaos.length) {
      const porTipo = Object.entries(Object.groupBy(orfaos, (o) => `${o.onde}: ${o.tabela} ${o.motivo}`)).map(([k, v]) => `${k} (${v.length})`);
      if (!QUARENTENA) parar(`Há registros órfãos na origem:\n  ${porTipo.join('\n  ')}\nCorrija na origem, ou rode com --orfaos=quarentena para guardá-los à parte (tabela migracao_quarentena).`);
      dizer(`${orfaos.length} registro(s) órfão(s) vão para a quarentena:\n  ${porTipo.join('\n  ')}`);
    }

    // ─── Importação: uma transação ──────────────────────────────────────
    const ajustes = { vazios: 0, nulos: 0 };
    const converter = (v, col, onde) => {
      if (v === null || v === undefined) return null;
      if (col.tipo === 'bytea') return Buffer.from(v);
      if (col.tipo === 'text') {
        const s = typeof v === 'string' ? v : v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : String(v);
        if (!s.includes('\0')) return s;
        ajustes.nulos += 1; // o PostgreSQL não guarda o caractere nulo em texto
        return s.replaceAll('\0', '');
      }
      if (v === '') {
        ajustes.vazios += 1; // o SQLite aceita texto vazio em coluna de número
        return col.nulo ? null : 0;
      }
      if (typeof v === 'string' && !Number.isFinite(Number(v))) parar(`${onde}: "${String(v).slice(0, 40)}" não é número.`);
      return v;
    };
    const inserir = async (tabela, nomes, linhas, fixos = {}) => {
      const cols = [...Object.keys(fixos), ...nomes];
      const tipos = colunas.get(tabela);
      const porVez = Math.max(1, Math.min(500, Math.floor(60000 / cols.length)));
      for (let i = 0; i < linhas.length; i += porVez) {
        const lote = linhas.slice(i, i + porVez);
        const valores = [];
        const grupos = lote.map((l) => `(${cols.map((k) => `$${valores.push(k in fixos ? fixos[k] : converter(l[k], tipos.get(k), `${tabela}.${k}`))}`).join(', ')})`);
        await c.query(`INSERT INTO public.${aspas(tabela)} (${cols.map(aspas).join(', ')}) VALUES ${grupos.join(', ')}`, valores);
      }
    };
    const agora = new Date().toISOString();
    const tenantId = uid('ten');
    const nome = rede.prepare('SELECT e.nome FROM rede_empresas e JOIN rede_unidades u ON u.empresa_id = e.id WHERE u.principal = 1').get()?.nome || 'Minha Empresa';
    const resumo = [];
    await c.query('BEGIN');
    try {
      await c.query('SET CONSTRAINTS ALL DEFERRED');
      await contexto('sistema');
      // O tenant padrão que o banco novo criou está vazio: sai de cena (arquivado, sem apagar) e o migrado assume.
      await c.query("UPDATE tenants SET padrao = 0, status = 'arquivado', updated_at = $1 WHERE padrao = 1", [agora]);
      await c.query("INSERT INTO tenants (id, name, slug, status, padrao, created_at, updated_at) VALUES ($1, $2, $3, 'ativo', 1, $4, $4)", [tenantId, nome, `${slugDe(nome)}-${tenantId.slice(4, 8)}`, agora]);

      const pessoas = rede.prepare('SELECT * FROM auth_users').all();
      const cols = ['id', 'name', 'email', 'role', 'password_hash', 'created_at', 'updated_at'];
      await inserir('auth_users', cols, pessoas, { dono: 0, ativo: 1 }); // dono e ativo passam a ser do vínculo
      await inserir('tenant_users', ['user_id', 'role', 'status', 'created_at'], pessoas.map((p) => ({ user_id: p.id, role: p.dono ? 'admin' : 'membro', status: p.ativo ? 'ativo' : 'inativo', created_at: p.created_at })), { tenant_id: tenantId });
      const acessos = rede.prepare('SELECT * FROM auth_audit_log').all();
      await inserir('auth_audit_log', ['id', 'event', 'email', 'ip', 'user_agent', 'detail', 'created_at'], acessos, { tenant_id: tenantId });
      resumo.push(['login', 'pessoas', pessoas.length], ['login', 'registro de acessos', acessos.length]);

      for (const b of bancos) {
        await contexto(b.unidade ? 'unidade' : 'tenant', tenantId, b.unidade || '');
        const fixos = b.unidade ? { tenant_id: tenantId, unidade_id: b.unidade } : { tenant_id: tenantId };
        for (const t of tabelasDe(b.banco).filter((x) => !b.ignorar.test(x) && colunas.has(x)).sort()) {
          const nomes = b.banco.prepare(`PRAGMA table_info(${aspas(t)})`).all().map((k) => k.name).filter((k) => !(k in fixos));
          // Na ordem do rowid: o código usa essa ordem para desempatar.
          const total = Number(b.banco.prepare(`SELECT COUNT(*) n FROM ${aspas(t)}`).get().n);
          let lote = [];
          for (const linha of b.banco.prepare(`SELECT ${nomes.map(aspas).join(', ')} FROM ${aspas(t)} ORDER BY rowid`).iterate()) {
            lote.push(linha);
            if (lote.length === 2000) {
              await inserir(t, nomes, lote, fixos);
              lote = [];
            }
          }
          if (lote.length) await inserir(t, nomes, lote, fixos);
          const la = (await ler(`SELECT COUNT(*)::int AS n FROM public.${aspas(t)} WHERE tenant_id = $1${b.unidade ? ' AND unidade_id = $2' : ''}`, b.unidade ? [tenantId, b.unidade] : [tenantId]))[0].n;
          if (la !== total) parar(`${b.onde}: ${t} tinha ${total} linhas e chegaram ${la}.`);
          if (total) resumo.push([b.onde, t, total]);
        }
      }

      await contexto('tenant', tenantId);
      await inserir('migracao_quarentena', ['id', 'unidade_id', 'tabela', 'linha_json', 'motivo', 'criado_em'], orfaos.map((o) => ({ id: uid('orf'), unidade_id: o.unidade, tabela: o.tabela, linha_json: JSON.stringify(o.linha), motivo: o.motivo, criado_em: agora })), { tenant_id: tenantId });
      await inserir('tenant_settings', ['key', 'value', 'updated_at'], [{ key: 'migracao_sqlite', value: JSON.stringify({ em: agora, unidades: unidades.length, orfaos: orfaos.length }), updated_at: agora }], { tenant_id: tenantId });
      // Contadores (número da auditoria) continuam depois do maior que veio.
      for (const s of await ler("SELECT table_name::text AS t, column_name::text AS k, pg_get_serial_sequence('public.' || quote_ident(table_name), column_name) AS seq FROM information_schema.columns WHERE table_schema = 'public' AND column_name <> 'rowid' AND column_default LIKE 'nextval(%'")) {
        await c.query(`SELECT setval($1, GREATEST((SELECT last_value FROM ${s.seq}), COALESCE((SELECT MAX(${aspas(s.k)}) FROM public.${aspas(s.t)}), 1)))`, [s.seq]);
      }
      // Tabelas cheias de uma vez não têm estatísticas: sem elas a conferência e as primeiras telas ficam lentíssimas.
      for (const t of new Set(resumo.map(([, t]) => t).filter((t) => colunas.has(t)))) await c.query(`ANALYZE public.${aspas(t)}`);
      // Aqui o banco confere todas as chaves estrangeiras de uma vez.
      await c.query('SET CONSTRAINTS ALL IMMEDIATE');
      if (SIMULAR) {
        await c.query('ROLLBACK');
        dizer('Simulação: tudo entraria sem erro. Nada foi gravado na organização (o esquema vazio foi criado).');
      } else await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    }

    const total = resumo.reduce((s, [, , n]) => s + n, 0);
    dizer(`${total} registros em ${resumo.length} tabelas, contagens conferidas.`);
    if (ajustes.vazios) dizer(`${ajustes.vazios} valor(es) vazio(s) em coluna de número viraram nulo ou zero.`);
    if (ajustes.nulos) dizer(`${ajustes.nulos} texto(s) tinham caractere nulo, que o PostgreSQL não guarda: só ele saiu.`);
    if (!SIMULAR) {
      dizer(`Organização "${nome}" (${tenantId}) pronta. As pessoas entram com a mesma senha.`);
      dizer('Para as URLs públicas antigas (sem ?u=) continuarem valendo, suba com ZAPFLOW_UNIDADE_PUBLICA=principal.');
    }
  } finally {
    await c.end().catch(() => {});
    for (const d of abertos) d.close();
    try {
      fs.rmSync(trabalho, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      dizer(`Não consegui apagar a cópia de trabalho ${trabalho} (${err.code}). Ela contém dados: apague à mão.`);
    }
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(`[migração] PAROU: ${err instanceof Parar ? err.message : err.stack || err}\n[migração] A origem não foi alterada e nada foi importado.`);
    process.exit(1);
  }
);
