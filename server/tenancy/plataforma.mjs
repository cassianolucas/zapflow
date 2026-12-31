// Administração da plataforma: cuida das organizações (situação e limites) sem abrir os dados delas.
// Usa só a conexão do sistema, que por RLS não enxerga tabela de negócio: conversa, cliente e
// financeiro de uma organização não têm como aparecer aqui.
// O papel é dado no servidor, por scripts/admin-plataforma.mjs. Não há rota que o conceda.
import { USA_POSTGRES } from '../banco.mjs';
import { ErroDeTenant, uid } from '../db.mjs';
import { sistemaDb } from '../rede.mjs';

const agora = () => new Date().toISOString();
export const RECURSOS = ['usuarios', 'unidades'];
const MAXIMO = 100_000;

export function ehAdminDaPlataforma(userId) {
  if (!USA_POSTGRES || !userId) return false;
  return Boolean(sistemaDb.prepare('SELECT 1 FROM plataforma_admins WHERE user_id = ?').get(userId));
}

export function registrarAcao(autor, acao, tenantId = null, detalhe = '') {
  sistemaDb
    .prepare('INSERT INTO plataforma_auditoria (id, user_id, user_nome, acao, tenant_id, detalhe, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(uid('pla'), autor?.id || null, autor?.name || 'servidor', acao, tenantId, String(detalhe).slice(0, 500), agora());
}

function limitesDe(json) {
  let v = {};
  try {
    v = JSON.parse(json || '{}') || {};
  } catch {}
  return Object.fromEntries(RECURSOS.map((r) => [r, Number.isFinite(Number(v[r])) && v[r] !== null && v[r] !== '' ? Number(v[r]) : null]));
}

export function listarOrganizacoes() {
  const por = (sql) => new Map(sistemaDb.prepare(sql).all().map((l) => [l.t, l]));
  // As mesmas contas que o limite usa (tenants.mjs), para a tela não dizer uma coisa e o bloqueio outra.
  const pessoas = por("SELECT tenant_id t, COUNT(*) n FROM tenant_users WHERE status != 'inativo' GROUP BY tenant_id");
  const unidades = por("SELECT tenant_id t, COUNT(*) n FROM rede_unidades WHERE status = 'ativa' GROUP BY tenant_id");
  const acessos = por('SELECT tenant_id t, MAX(last_seen_at) d FROM auth_sessions WHERE tenant_id IS NOT NULL GROUP BY tenant_id');
  const limites = por("SELECT tenant_id t, value FROM tenant_settings WHERE key = 'limites'");
  const admins = new Map();
  for (const a of sistemaDb.prepare("SELECT m.tenant_id t, u.name AS nome, u.email FROM tenant_users m JOIN auth_users u ON u.id = m.user_id WHERE m.role = 'admin' AND m.status = 'ativo' ORDER BY m.created_at").all()) {
    if (!admins.has(a.t)) admins.set(a.t, []);
    admins.get(a.t).push({ nome: a.nome, email: a.email });
  }
  return sistemaDb
    .prepare('SELECT id, name, slug, status, padrao, created_at FROM tenants ORDER BY created_at DESC, id')
    .all()
    .map((t) => ({
      id: t.id,
      nome: t.name,
      slug: t.slug,
      situacao: t.status,
      padrao: Boolean(t.padrao),
      criadaEm: t.created_at,
      admins: admins.get(t.id) || [],
      usuarios: Number(pessoas.get(t.id)?.n || 0),
      unidades: Number(unidades.get(t.id)?.n || 0),
      ultimoAcesso: acessos.get(t.id)?.d || null,
      limites: limitesDe(limites.get(t.id)?.value),
    }));
}

export function listarAcoes(limite = 30) {
  return sistemaDb
    .prepare('SELECT a.id, a.user_nome AS quem, a.acao, a.detalhe, a.created_at AS em, t.name AS organizacao FROM plataforma_auditoria a LEFT JOIN tenants t ON t.id = a.tenant_id ORDER BY a.created_at DESC, a.id LIMIT ?')
    .all(limite);
}

function lerTenant(id) {
  const t = sistemaDb.prepare('SELECT id, name, status, padrao FROM tenants WHERE id = ?').get(String(id || ''));
  if (!t) throw new ErroDeTenant('Organização não encontrada.', 404, 'TENANT_NAO_EXISTE');
  return t;
}

const unidadesDe = (tenantId) => sistemaDb.prepare("SELECT id FROM rede_unidades WHERE tenant_id = ? AND status = 'ativa'").all(tenantId).map((u) => u.id);

/** Muda a situação e devolve as unidades, para quem chama desligar ou religar o WhatsApp. */
export function mudarSituacao(autor, id, para, motivo = '') {
  const t = lerTenant(id);
  const de = para === 'suspenso' ? 'ativo' : 'suspenso';
  if (para === 'suspenso' && t.padrao) throw new ErroDeTenant('Esta é a organização da instalação e não pode ser suspensa.', 409, 'TENANT_PADRAO');
  const r = sistemaDb.prepare('UPDATE tenants SET status = ?, updated_at = ? WHERE id = ? AND status = ?').run(para, agora(), t.id, de);
  if (!r.changes) throw new ErroDeTenant(para === 'suspenso' ? 'Só dá para suspender uma organização ativa.' : 'Esta organização não está suspensa.', 409, 'SITUACAO');
  registrarAcao(autor, para === 'suspenso' ? 'suspendeu' : 'reativou', t.id, motivo);
  return unidadesDe(t.id);
}

/** limites: { usuarios, unidades }. Número é o máximo; null ou vazio é sem limite. */
export function definirLimites(autor, id, limites) {
  const t = lerTenant(id);
  const novo = {};
  for (const r of RECURSOS) {
    const v = limites?.[r];
    if (v === null || v === undefined || v === '') continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > MAXIMO) throw new ErroDeTenant(`Limite de ${r === 'usuarios' ? 'usuários' : r}: use um número inteiro de 1 a ${MAXIMO}, ou deixe vazio.`, 400, 'LIMITE_INVALIDO');
    novo[r] = n;
  }
  // Só mexe nos recursos daqui: outra chave guardada em "limites" continua.
  const antes = sistemaDb.prepare("SELECT value FROM tenant_settings WHERE tenant_id = ? AND key = 'limites'").get(t.id);
  let guardado = {};
  try {
    guardado = JSON.parse(antes?.value || '{}') || {};
  } catch {}
  for (const r of RECURSOS) delete guardado[r];
  sistemaDb
    .prepare("INSERT INTO tenant_settings (tenant_id, key, value, updated_at) VALUES (?, 'limites', ?, ?) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .run(t.id, JSON.stringify({ ...guardado, ...novo }), agora());
  registrarAcao(autor, 'mudou os limites', t.id, RECURSOS.map((r) => `${r === 'usuarios' ? 'usuários' : r}: ${novo[r] ?? 'sem limite'}`).join(', '));
}
