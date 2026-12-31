// Faluzap CRM Rede: o banco central (rede.sqlite) e a escolha da unidade de cada requisição.
//
// O rede.sqlite guarda só o que é da conta inteira: empresas, unidades, pessoas,
// sessões e quem acessa o quê. Os dados de negócio (clientes, pedidos, conversas,
// financeiro...) ficam no banco de cada unidade, aberto por db.mjs.
import { AsyncResource } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BANCO_EM_MEMORIA,
  BASE,
  ErroDeTenant,
  bancoPrincipal,
  configurarUnidades,
  contextoAtual,
  entrarNoContexto,
  getSetting,
  naUnidade,
  noTenant,
  prepararBancoDeUnidade,
  tenantAtualId,
  tenantDaUnidade,
  uid,
} from './db.mjs';
import { USA_POSTGRES, abrirPostgres, abrirSqlite } from './banco.mjs';
import { DDL_LOGIN, COLUNAS_LOGIN, DDL_REDE, DDL_TENANTS } from './tenancy/esquema.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
import { DATA_DIR } from './pastas.mjs';
const UNIDADES_DIR = path.join(DATA_DIR, 'unidades');

export const COOKIE_UNIDADE = 'zapflow_unidade';
export const HEADER_UNIDADE = 'x-zapflow-unidade';

// ─── Banco da rede ──────────────────────────────────────────────────────────
// `redeDb` guarda o que é da organização (tenant) inteira. No PostgreSQL ele é sempre o do tenant
// atendido agora: quem é "dono" ou "pessoa" ali é dono ou pessoa DESTE tenant.
// `sistemaDb` é o do login e do cadastro de tenants, que existem antes de haver um tenant.
// Use só em autenticação, escolha de tenant e rotinas do servidor.
export const TENANT_PADRAO = BASE?.tenantId || 'local';
const redeSqlite = USA_POSTGRES ? null : abrirSqlite(BANCO_EM_MEMORIA ? ':memory:' : path.join(DATA_DIR, 'rede.sqlite'));
export const sistemaDb = USA_POSTGRES ? BASE.sistema : redeSqlite;

const bancosDeTenant = new Map();
const tenantsPreparados = new Set(USA_POSTGRES ? [TENANT_PADRAO] : []);
const ganchosDeTenant = [];

/** Dados iniciais de cada organização (cargos prontos etc.): roda já para a padrão e, depois, em cada tenant ao abrir. */
export function aoAbrirTenant(fn) {
  ganchosDeTenant.push(fn);
  return fn();
}

function bancoDoTenantAtual() {
  const id = tenantAtualId();
  if (!id) throw new ErroDeTenant('Pedido sem organização definida.', 403, 'SEM_TENANT');
  let conn = bancosDeTenant.get(id);
  if (!conn) {
    conn = abrirPostgres({ tipo: 'tenant', tenantId: id });
    bancosDeTenant.set(id, conn);
  }
  if (!tenantsPreparados.has(id)) {
    tenantsPreparados.add(id);
    try {
      noTenant(id, () => {
        for (const fn of ganchosDeTenant) fn();
      });
    } catch (err) {
      tenantsPreparados.delete(id);
      throw err;
    }
  }
  return conn;
}

export const redeDb = USA_POSTGRES
  ? new Proxy(
      {},
      {
        get(_alvo, prop) {
          const conn = bancoDoTenantAtual();
          const v = conn[prop];
          return typeof v === 'function' ? v.bind(conn) : v;
        },
      }
    )
  : redeSqlite;

if (!USA_POSTGRES) {
  redeDb.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  redeDb.exec(DDL_LOGIN);
  for (const c of COLUNAS_LOGIN) {
    try {
      redeDb.exec(c);
    } catch {}
  }
  redeDb.exec(DDL_TENANTS);
  redeDb.exec(DDL_REDE);
  const t = new Date().toISOString();
  redeDb.prepare("INSERT OR IGNORE INTO tenants (id, name, slug, status, padrao, created_at, updated_at) VALUES ('local', 'Instalação local', 'local', 'ativo', 1, ?, ?)").run(t, t);
}

// ─── Abertura dos bancos de unidade ─────────────────────────────────────────
const conexoes = new Map();

function abrirBancoDaUnidade(unidadeId) {
  if (USA_POSTGRES) return abrirPostgres({ tipo: 'unidade', tenantId: tenantDaUnidade(unidadeId), unidadeId });
  const aberta = conexoes.get(unidadeId);
  if (aberta) return aberta;
  const u = redeDb.prepare('SELECT * FROM rede_unidades WHERE id = ?').get(unidadeId);
  if (!u) throw Object.assign(new Error('Unidade não encontrada.'), { status: 404 });
  if (u.principal) return bancoPrincipal;
  let arquivo = ':memory:';
  if (!BANCO_EM_MEMORIA) {
    fs.mkdirSync(UNIDADES_DIR, { recursive: true });
    arquivo = path.join(UNIDADES_DIR, u.arquivo || `${u.id}.sqlite`);
  }
  const conn = abrirSqlite(arquivo);
  // Guarda antes de preparar: os ganchos de esquema usam `db`, que volta aqui.
  conexoes.set(unidadeId, conn);
  try {
    prepararBancoDeUnidade(conn, unidadeId);
  } catch (err) {
    conexoes.delete(unidadeId);
    try {
      conn.close();
    } catch {}
    throw err;
  }
  return conn;
}

// ─── Migração: o Faluzap CRM de sempre vira "Empresa 1 / Unidade principal" ────
function agora() {
  return new Date().toISOString();
}

function garantirUnidadePrincipal() {
  const existente = redeDb.prepare('SELECT * FROM rede_unidades WHERE principal = 1').get();
  if (existente) return existente;
  const perfil = getSetting('company_profile', {}) || {};
  const workspace = getSetting('workspace_profile', {}) || {};
  const nome = String(perfil.companyName || workspace.businessName || 'Minha Empresa').trim().slice(0, 120) || 'Minha Empresa';
  const t = agora();
  const empresaId = uid('emp');
  const unidadeId = uid('uni');
  redeDb
    .prepare('INSERT INTO rede_empresas (id, nome, segmento, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)')
    .run(empresaId, nome, String(perfil.segment || '').slice(0, 120), t, t);
  redeDb
    .prepare(
      "INSERT INTO rede_unidades (id, empresa_id, nome, principal, arquivo, criado_em, atualizado_em) VALUES (?, ?, 'Unidade principal', 1, 'crm.sqlite', ?, ?)"
    )
    .run(unidadeId, empresaId, t, t);
  return redeDb.prepare('SELECT * FROM rede_unidades WHERE id = ?').get(unidadeId);
}

const unidadePrincipal = garantirUnidadePrincipal();
/** Unidade principal da instalação (no SaaS, a do tenant padrão). Só para arquivos antigos: não use como "unidade de quem não disse qual". */
export const ID_UNIDADE_PRINCIPAL = unidadePrincipal.id;
configurarUnidades({ abrir: abrirBancoDaUnidade, principalId: ID_UNIDADE_PRINCIPAL });

/** Copia o login antigo (que morava no banco da unidade) para o banco da rede. Roda uma vez. */
export function migrarLoginParaRede() {
  if (USA_POSTGRES) return; // no PostgreSQL quem traz as contas é scripts/migrar-para-saas.mjs
  const temNaRede = redeDb.prepare('SELECT COUNT(*) c FROM auth_users').get().c;
  if (temNaRede) return;
  let tabelas = [];
  try {
    tabelas = bancoPrincipal
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('auth_users', 'auth_sessions', 'auth_audit_log')")
      .all()
      .map((r) => r.name);
  } catch {}
  if (!tabelas.includes('auth_users')) return;
  const copiar = (tabela) => {
    if (!tabelas.includes(tabela)) return;
    const linhas = bancoPrincipal.prepare(`SELECT * FROM ${tabela}`).all();
    for (const l of linhas) {
      const cols = Object.keys(l);
      redeDb
        .prepare(`INSERT OR IGNORE INTO ${tabela} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
        .run(...cols.map((c) => l[c]));
    }
  };
  redeDb.exec('BEGIN');
  try {
    copiar('auth_users');
    copiar('auth_sessions');
    copiar('auth_audit_log');
    // Quem existia antes era o administrador da instalação: vira dono da rede.
    redeDb.prepare('UPDATE auth_users SET dono = 1').run();
    redeDb.exec('COMMIT');
  } catch (err) {
    redeDb.exec('ROLLBACK');
    throw err;
  }
}

// ─── Consultas ──────────────────────────────────────────────────────────────
export function obterUnidade(id) {
  return redeDb.prepare('SELECT * FROM rede_unidades WHERE id = ?').get(String(id || '')) || null;
}

/** SQLite: quem já tinha conta entra no tenant da instalação. No PostgreSQL o vínculo nasce com a pessoa. */
export function vincularContasLocais() {
  if (USA_POSTGRES) return;
  redeDb
    .prepare(
      `INSERT OR IGNORE INTO tenant_users (tenant_id, user_id, role, status, created_at)
       SELECT '${TENANT_PADRAO}', id, CASE WHEN dono = 1 THEN 'admin' ELSE 'membro' END, CASE WHEN ativo = 1 THEN 'ativo' ELSE 'inativo' END, created_at FROM auth_users`
    )
    .run();
}

export function ehDono(user) {
  if (!user?.id) return false;
  return Boolean(redeDb.prepare('SELECT dono FROM auth_users WHERE id = ?').get(user.id)?.dono);
}

/**
 * Unidades ativas. Dentro de um pedido: só as da organização atendida. Nas rotinas do servidor
 * (sem contexto), as de todas as organizações ativas; cada uma roda depois no próprio contexto.
 */
export function idsDasUnidadesAtivas() {
  if (USA_POSTGRES && !contextoAtual()) {
    return sistemaDb
      .prepare("SELECT u.id FROM rede_unidades u JOIN tenants t ON t.id = u.tenant_id WHERE u.status = 'ativa' AND t.status = 'ativo' ORDER BY t.created_at, u.principal DESC, u.criado_em")
      .all()
      .map((r) => r.id);
  }
  return redeDb.prepare("SELECT id FROM rede_unidades WHERE status = 'ativa' ORDER BY principal DESC, criado_em").all().map((r) => r.id);
}

/** Ids das unidades ativas que a pessoa pode abrir, na ordem: principal primeiro, depois por nome. */
export function unidadesPermitidas(user) {
  if (!user?.id) return [];
  if (ehDono(user)) {
    return redeDb
      .prepare(
        "SELECT u.id FROM rede_unidades u JOIN rede_empresas e ON e.id = u.empresa_id WHERE u.status = 'ativa' AND e.status = 'ativa' ORDER BY u.principal DESC, e.nome, u.nome"
      )
      .all()
      .map((r) => r.id);
  }
  return redeDb
    .prepare(
      `SELECT u.id FROM rede_unidades u
       JOIN rede_empresas e ON e.id = u.empresa_id
       JOIN rede_acessos a ON a.user_id = ?
         AND ((a.tipo = 'unidade' AND a.alvo_id = u.id) OR (a.tipo = 'empresa' AND a.alvo_id = u.empresa_id))
       WHERE u.status = 'ativa' AND e.status = 'ativa'
       GROUP BY u.id, u.principal, e.nome, u.nome
       ORDER BY u.principal DESC, e.nome, u.nome`
    )
    .all(user.id)
    .map((r) => r.id);
}

export function podeAbrirUnidade(user, unidadeId) {
  return unidadesPermitidas(user).includes(unidadeId);
}

// ─── Escolha da unidade em cada requisição ──────────────────────────────────
function lerCookie(req, nome) {
  const header = req.headers.cookie;
  if (!header) return '';
  for (const parte of header.split(';')) {
    const i = parte.indexOf('=');
    if (i !== -1 && parte.slice(0, i).trim() === nome) {
      try {
        return decodeURIComponent(parte.slice(i + 1).trim());
      } catch {
        return '';
      }
    }
  }
  return '';
}

const UNIDADE_PUBLICA = String(process.env.ZAPFLOW_UNIDADE_PUBLICA || '').trim();
const EXIGE_UNIDADE = /^\/(t\/|r\/|mcp$|api\/whatsapp\/webhook$)/i;
const ROTA_PUBLICA = /^\/(t\/|r\/|mcp$|api\/v1\/|api\/whatsapp\/webhook$)/i;

/** Unidade citada num pedido, antes do login. No SaaS, só de organização ativa. */
function unidadePublica(id) {
  if (!USA_POSTGRES) return obterUnidade(id);
  return sistemaDb.prepare("SELECT u.* FROM rede_unidades u JOIN tenants t ON t.id = u.tenant_id WHERE u.id = ? AND t.status = 'ativo'").get(String(id || '')) || null;
}

/**
 * Primeiro filtro do servidor. Descobre qual unidade a requisição pediu
 * (cabeçalho, ?u= ou cookie) e roda o resto dentro dela.
 * - Pedido explícito (cabeçalho ou ?u=) de unidade inexistente ou arquivada: 404.
 * - Sem pedido: unidade principal. Pixels, webhooks e links antigos continuam
 *   caindo onde sempre caíram.
 * Quem está logado ainda passa por `conferirAcessoAUnidade`, depois do login.
 */
export function escolherUnidadeMiddleware(req, res, next) {
  const explicita = String(req.headers[HEADER_UNIDADE] || (typeof req.query?.u === 'string' ? req.query.u : '') || '').trim();
  const doCookie = lerCookie(req, COOKIE_UNIDADE);
  // No SaaS não existe unidade "de quem não disse qual": o pedido fica sem unidade até o login dizer.
  // ZAPFLOW_UNIDADE_PUBLICA (id, ou "principal") reabre as URLs antigas, sem ?u=, de quem migrou do SQLite.
  let unidadeId = USA_POSTGRES ? null : ID_UNIDADE_PRINCIPAL;
  let origem = 'padrao';
  if (USA_POSTGRES && UNIDADE_PUBLICA && ROTA_PUBLICA.test(req.path)) unidadeId = unidadePublica(UNIDADE_PUBLICA === 'principal' ? ID_UNIDADE_PRINCIPAL : UNIDADE_PUBLICA)?.id || null;
  if (explicita) {
    const u = unidadePublica(explicita);
    if (!u || u.status !== 'ativa') return res.status(404).json({ error: 'Unidade não encontrada ou arquivada.' });
    unidadeId = u.id;
    origem = 'explicita';
  } else if (doCookie) {
    const u = unidadePublica(doCookie);
    if (u && u.status === 'ativa') {
      unidadeId = u.id;
      origem = 'cookie';
    }
  }
  // Pixel, link rastreado, MCP e webhook não têm login: sem a unidade não há como saber de quem são.
  if (USA_POSTGRES && !unidadeId && EXIGE_UNIDADE.test(req.path)) {
    return res.status(404).json({ error: 'Endereço sem a unidade. Copie de novo o endereço mostrado no painel (ele termina com ?u=...).', code: 'SEM_UNIDADE' });
  }
  req.contextoUnidade = { unidadeId, origem, leitura: req.method === 'GET' || req.method === 'HEAD' };
  return entrarNoContexto(req.contextoUnidade, next);
}

/**
 * Leitura de corpo, arquivos estáticos e afins continuam a requisição em outro
 * contexto assíncrono. Este embrulho devolve a requisição à unidade dela.
 */
export function manterUnidade(middleware) {
  return (req, res, next) => {
    const store = req.contextoUnidade;
    if (!store) return middleware(req, res, next);
    return entrarNoContexto(store, () => middleware(req, res, AsyncResource.bind(next)));
  };
}

/** Depois do login: a pessoa só fica numa unidade que ela pode abrir. */
export function conferirAcessoAUnidade(req, res, next) {
  const store = req.contextoUnidade;
  if (!store) return next();
  const user = req.authUser;
  if (user && req.authType === 'session') {
    const permitidas = unidadesPermitidas(user);
    if (!permitidas.includes(store.unidadeId)) {
      if (store.origem === 'explicita') return res.status(403).json({ error: 'Você não tem acesso a esta unidade.', code: 'UNIDADE_SEM_ACESSO' });
      if (!permitidas.length) return res.status(403).json({ error: 'Sua conta ainda não tem acesso a nenhuma unidade.', code: 'SEM_UNIDADE' });
      store.unidadeId = permitidas[0];
      store.origem = 'acesso';
    }
  }
  req.unidadeId = store.unidadeId;
  req.tenantId = store.tenantId || (store.unidadeId && USA_POSTGRES ? tenantDaUnidade(store.unidadeId) : TENANT_PADRAO);
  store.tenantId = USA_POSTGRES ? req.tenantId : undefined;
  store.userId = user?.id || null;
  return entrarNoContexto(store, next);
}

export { naUnidade };

/** Para uso em código que precisa saber a unidade sem ter `req` (ex.: rotinas). */
export function unidadeDaRequisicao() {
  return contextoAtual()?.unidadeId || (USA_POSTGRES ? null : ID_UNIDADE_PRINCIPAL);
}

export function caminhoDoBancoDaUnidade(unidade) {
  if (BANCO_EM_MEMORIA) return null;
  if (unidade.principal) return path.join(DATA_DIR, 'crm.sqlite');
  return path.join(UNIDADES_DIR, unidade.arquivo || `${unidade.id}.sqlite`);
}

export function bancoDaUnidade(unidadeId) {
  return abrirBancoDaUnidade(unidadeId);
}

export function fecharBancoDaUnidade(unidadeId) {
  const conn = conexoes.get(unidadeId);
  // Banco em memória (testes) some ao fechar; arquivada já não abre de qualquer jeito.
  if (!conn || BANCO_EM_MEMORIA) return;
  conexoes.delete(unidadeId);
  try {
    conn.close();
  } catch {}
}
