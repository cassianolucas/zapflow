// Organizações (tenants): quem pertence a qual, criação, convite e situação das pessoas.
// Tudo o que mexe em vínculo passa por aqui, para o SQLite (um tenant) e o PostgreSQL.
import { AsyncResource } from 'node:async_hooks';
import { USA_POSTGRES } from '../banco.mjs';
import { ErroDeTenant, getSetting, naUnidade, noTenant, tenantAtualId, uid } from '../db.mjs';
import { TENANT_PADRAO, redeDb, sistemaDb } from '../rede.mjs';
import { criarEmpresaInicial, slugDe } from './esquema.mjs';

const doServidor = new AsyncResource('zapflow-tenants'); // criado na carga: sem pedido em volta
const agora = () => new Date().toISOString();
export const CADASTRO_ABERTO = USA_POSTGRES && process.env.ZAPFLOW_CADASTRO_ABERTO === '1';

function emTransacao(banco, fn) {
  banco.exec('BEGIN');
  try {
    const r = fn();
    banco.exec('COMMIT');
    return r;
  } catch (err) {
    try {
      banco.exec('ROLLBACK');
    } catch {}
    throw err;
  }
}

// ─── Vínculos ───────────────────────────────────────────────────────────────
/** Organizações ativas da pessoa. `convites`: também as que ainda não aceitou. */
export function tenantsDaPessoa(userId, { convites = false } = {}) {
  if (!USA_POSTGRES) return [{ id: TENANT_PADRAO, nome: 'Instalação local', slug: 'local', papel: 'admin', situacao: 'ativo' }];
  return sistemaDb
    .prepare(
      `SELECT t.id, t.name AS nome, t.slug, m.role AS papel, m.status AS situacao FROM tenant_users m JOIN tenants t ON t.id = m.tenant_id
       WHERE m.user_id = ? AND t.status = 'ativo' AND (m.status = 'ativo' OR (m.status = 'convidado' AND ? = 1)) ORDER BY t.name, t.id`
    )
    .all(userId, convites ? 1 : 0);
}

/** Nome das organizações suspensas da pessoa, para a tela explicar por que não abre. */
export function tenantsSuspensosDaPessoa(userId) {
  if (!USA_POSTGRES) return [];
  return sistemaDb
    .prepare("SELECT t.name AS nome FROM tenant_users m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = ? AND m.status = 'ativo' AND t.status = 'suspenso' ORDER BY t.name")
    .all(userId)
    .map((t) => t.nome);
}

/**
 * Tenant da sessão. Vale o que está gravado nela, se a pessoa ainda pertence a ele; com uma
 * organização só, é ela. Nunca vem de cabeçalho, corpo ou URL.
 * @returns {{ tenantId: string|null, motivo?: 'SEM_TENANT'|'ESCOLHER_TENANT' }}
 */
export function resolverTenant(user) {
  if (!USA_POSTGRES) return { tenantId: TENANT_PADRAO };
  const meus = tenantsDaPessoa(user.id);
  if (user.tenantId && meus.some((t) => t.id === user.tenantId)) return { tenantId: user.tenantId };
  if (meus.length === 1) {
    if (user.sessionId) ativarTenant(user.sessionId, user.id, meus[0].id);
    return { tenantId: meus[0].id };
  }
  return { tenantId: null, motivo: meus.length ? 'ESCOLHER_TENANT' : 'SEM_TENANT' };
}

/** Grava na sessão o tenant escolhido. Quem não pertence a ele recebe 403. */
export function ativarTenant(sessionId, userId, tenantId) {
  if (!tenantsDaPessoa(userId).some((t) => t.id === tenantId)) throw new ErroDeTenant('Você não faz parte desta organização.', 403, 'TENANT_SEM_ACESSO');
  if (USA_POSTGRES) sistemaDb.prepare('UPDATE auth_sessions SET tenant_id = ? WHERE id = ? AND user_id = ?').run(tenantId, sessionId, userId);
}

export function aceitarConvite(userId, tenantId) {
  const r = sistemaDb
    .prepare("UPDATE tenant_users SET status = 'ativo' WHERE user_id = ? AND tenant_id = ? AND status = 'convidado' AND EXISTS (SELECT 1 FROM tenants t WHERE t.id = tenant_users.tenant_id AND t.status = 'ativo')")
    .run(userId, tenantId);
  if (!r.changes) throw new ErroDeTenant('Convite não encontrado.', 404, 'CONVITE_NAO_EXISTE');
}

export function recusarConvite(userId, tenantId) {
  const r = sistemaDb.prepare("DELETE FROM tenant_users WHERE user_id = ? AND tenant_id = ? AND status = 'convidado'").run(userId, tenantId);
  if (!r.changes) throw new ErroDeTenant('Convite não encontrado.', 404, 'CONVITE_NAO_EXISTE');
  // Quem recusa pode estar atendendo outra organização: sai do contexto dela para limpar os acessos do convite.
  doServidor.runInAsyncScope(() => noTenant(tenantId, () => redeDb.prepare('DELETE FROM rede_acessos WHERE user_id = ?').run(userId)));
}

// ─── Pessoas do tenant atual ────────────────────────────────────────────────
export function pessoaPorEmail(email) {
  return sistemaDb.prepare('SELECT id, name, email, ativo FROM auth_users WHERE email = ?').get(String(email || '').toLowerCase()) || null;
}

/** Vínculo da pessoa com o tenant atual, em qualquer situação. */
export function vinculoAqui(userId) {
  return redeDb.prepare('SELECT role, status FROM tenant_users WHERE user_id = ?').get(userId) || null;
}

/** Conta nova, já ligada ao tenant atual. */
export function criarPessoa({ nome, email, hash, papel = 'membro' }) {
  const tenantId = tenantAtualId() === 'local' ? TENANT_PADRAO : tenantAtualId();
  const id = uid('usr');
  const t = agora();
  emTransacao(sistemaDb, () => {
    // Fora do SQLite, "dono" é do vínculo: ninguém é dono de todos os tenants.
    const dono = !USA_POSTGRES && papel === 'admin' ? 1 : 0;
    sistemaDb
      .prepare('INSERT INTO auth_users (id, name, email, role, password_hash, dono, ativo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)')
      .run(id, nome, email, papel, hash, dono, t, t);
    sistemaDb.prepare("INSERT INTO tenant_users (tenant_id, user_id, role, status, created_at) VALUES (?, ?, ?, 'ativo', ?)").run(tenantId, id, papel, t);
  });
  return id;
}

/** Só para desfazer uma criação que falhou logo depois, antes de a pessoa existir para alguém. */
export function desfazerPessoa(id) {
  emTransacao(sistemaDb, () => {
    sistemaDb.prepare('DELETE FROM tenant_users WHERE user_id = ?').run(id);
    sistemaDb.prepare('DELETE FROM auth_users WHERE id = ?').run(id);
  });
}

/** Quem já tem conta (em outra organização) é convidado: entra só depois de aceitar. */
export function convidarPessoa(userId) {
  redeDb.prepare("INSERT INTO tenant_users (user_id, role, status, created_at) VALUES (?, 'membro', 'convidado', ?) ON CONFLICT(user_id) DO NOTHING").run(userId, agora());
}

/** Ativa ou desativa a pessoa NESTE tenant e, ao desativar, derruba as sessões abertas nele. */
export function definirSituacao(userId, ativo) {
  if (USA_POSTGRES) {
    redeDb.prepare("UPDATE tenant_users SET status = ? WHERE user_id = ? AND status != 'convidado'").run(ativo ? 'ativo' : 'inativo', userId);
  } else {
    redeDb.prepare('UPDATE auth_users SET ativo = ?, updated_at = ? WHERE id = ?').run(ativo ? 1 : 0, agora(), userId);
    redeDb.prepare('UPDATE tenant_users SET status = ? WHERE user_id = ?').run(ativo ? 'ativo' : 'inativo', userId);
  }
  if (!ativo) redeDb.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(userId);
}

// ─── Criação de organização ─────────────────────────────────────────────────
function slugLivre(nome) {
  const base = slugDe(nome);
  for (let n = 1; ; n += 1) {
    const s = n === 1 ? base : `${base}-${n}`;
    if (!sistemaDb.prepare('SELECT 1 FROM tenants WHERE slug = ?').get(s)) return s;
  }
}

/**
 * Onboarding, numa transação só: pessoa (se for nova), tenant, vínculo de administrador,
 * empresa e unidade inicial. Os dados iniciais da unidade entram na primeira abertura.
 * `convidar`: quem já tem conta só passa a administrar depois de aceitar. `pessoa.provisoria`: troca a senha ao entrar.
 */
export function criarOrganizacao({ nome, segmento = '', userId = null, pessoa = null, convidar = false, plano = null }) {
  if (!USA_POSTGRES) throw new ErroDeTenant('Várias organizações só com PostgreSQL (DATABASE_URL).', 400, 'SO_POSTGRES');
  const t = agora();
  const tenantId = uid('ten');
  const { dono, unidadeId } = emTransacao(sistemaDb, () => {
    let dono = userId;
    if (!dono) {
      dono = uid('usr');
      sistemaDb
        .prepare("INSERT INTO auth_users (id, name, email, role, password_hash, dono, ativo, trocar_senha, created_at, updated_at) VALUES (?, ?, ?, 'admin', ?, 0, 1, ?, ?, ?)")
        .run(dono, pessoa.nome, pessoa.email, pessoa.hash, pessoa.provisoria ? 1 : 0, t, t);
    }
    sistemaDb.prepare("INSERT INTO tenants (id, name, slug, status, padrao, plano_id, plano_contratado, created_at, updated_at) VALUES (?, ?, ?, 'ativo', 0, ?, ?, ?, ?)").run(tenantId, nome, slugLivre(nome), plano?.id || null, plano?.contratado || null, t, t);
    sistemaDb.prepare("INSERT INTO tenant_users (tenant_id, user_id, role, status, created_at) VALUES (?, ?, 'admin', ?, ?)").run(tenantId, dono, convidar ? 'convidado' : 'ativo', t);
    const comTenant = {
      prepare: (sql) => {
        const st = sistemaDb.prepare(sql.replace(/^INSERT INTO (\w+) \(/, 'INSERT INTO $1 (tenant_id, ').replace('VALUES (', 'VALUES (?, '));
        return { run: (...a) => st.run(tenantId, ...a) };
      },
    };
    const { unidadeId } = criarEmpresaInicial(comTenant, { nome, segmento });
    return { dono, unidadeId };
  });
  // Abre a unidade agora: cadastro que não consegue preparar os dados iniciais falha aqui, e não no primeiro uso.
  naUnidade(unidadeId, () => getSetting('mcp_token'));
  return { tenantId, unidadeId, userId: dono };
}

/** O primeiro cadastro da instalação assume o tenant padrão, que já existe. */
export function assumirTenantPadrao(userId, nome) {
  const t = agora();
  sistemaDb.prepare("INSERT INTO tenant_users (tenant_id, user_id, role, status, created_at) VALUES (?, ?, 'admin', 'ativo', ?)").run(TENANT_PADRAO, userId, t);
  if (nome) sistemaDb.prepare('UPDATE tenants SET name = ?, slug = ?, updated_at = ? WHERE id = ?').run(nome, slugLivre(nome), t, TENANT_PADRAO);
}

// ─── Configuração, plano e limites ──────────────────────────────────────────
export function lerConfigDoTenant(key, padrao = null) {
  const r = redeDb.prepare('SELECT value FROM tenant_settings WHERE key = ?').get(key);
  if (!r) return padrao;
  try {
    return JSON.parse(r.value);
  } catch {
    return padrao;
  }
}

export function gravarConfigDoTenant(key, value) {
  redeDb
    .prepare('INSERT INTO tenant_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .run(key, JSON.stringify(value), agora());
}

const CONTAGEM = {
  usuarios: () => redeDb.prepare("SELECT COUNT(*) n FROM tenant_users WHERE status != 'inativo'").get().n,
  unidades: () => redeDb.prepare("SELECT COUNT(*) n FROM rede_unidades WHERE status = 'ativa'").get().n,
};

export const RECURSOS = ['usuarios', 'unidades'];
const numero = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

function lerJson(texto) {
  try {
    return JSON.parse(texto || '{}') || {};
  } catch {
    return {};
  }
}

/** O que vale: a exceção da organização, se houver; senão, o que ela contratou (tenants.plano_contratado). Nulo é sem limite. */
export function somarLimites(contratadoJson, excecoesJson) {
  const v = lerJson(excecoesJson);
  const contratado = lerJson(contratadoJson);
  const excecoes = Object.fromEntries(RECURSOS.map((r) => [r, numero(v[r])]));
  return { excecoes, limites: Object.fromEntries(RECURSOS.map((r) => [r, excecoes[r] ?? numero(contratado[r])])) };
}

/** Ponto único dos limites: condições contratadas e exceções (tenant_settings.limites). Sem nenhum dos dois, é livre. */
export function conferirLimite(recurso) {
  if (!USA_POSTGRES) return;
  const contratado = sistemaDb.prepare('SELECT plano_contratado c FROM tenants WHERE id = ?').get(tenantAtualId())?.c;
  const max = somarLimites(contratado, JSON.stringify(lerConfigDoTenant('limites', {}))).limites[recurso];
  if (max === null) return;
  if (Number(CONTAGEM[recurso]()) >= max) throw new ErroDeTenant(`O plano desta organização permite até ${max} ${recurso}.`, 402, 'LIMITE_DO_PLANO');
}

