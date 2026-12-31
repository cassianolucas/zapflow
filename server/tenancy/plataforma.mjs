// Administração da plataforma: cuida das organizações (situação e limites) sem abrir os dados delas.
// Usa só a conexão do sistema, que por RLS não enxerga tabela de negócio: conversa, cliente e
// financeiro de uma organização não têm como aparecer aqui.
// O papel é dado no servidor, por scripts/admin-plataforma.mjs. Não há rota que o conceda.
import { USA_POSTGRES } from '../banco.mjs';
import crypto from 'node:crypto';
import { ErroDeTenant, uid } from '../db.mjs';
import { sistemaDb } from '../rede.mjs';
import { RECURSOS, criarOrganizacao, somarLimites } from './tenants.mjs';

const agora = () => new Date().toISOString();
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

const nomeDo = (r) => (r === 'usuarios' ? 'usuários' : r);
const porExtenso = (l) => RECURSOS.map((r) => `${nomeDo(r)}: ${l[r] ?? 'sem limite'}`).join(', ');

/** Número inteiro de 1 em diante, ou nulo (vazio). */
function lerMaximos(entrada) {
  const novo = {};
  for (const r of RECURSOS) {
    const v = entrada?.[r];
    if (v === null || v === undefined || v === '') continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > MAXIMO) throw new ErroDeTenant(`Limite de ${nomeDo(r)}: use um número inteiro de 1 a ${MAXIMO}, ou deixe vazio.`, 400, 'LIMITE_INVALIDO');
    novo[r] = n;
  }
  return novo;
}

const condicoes = (p) => JSON.stringify({ precoCentavos: p.precoCentavos, usuarios: p.usuarios, unidades: p.unidades });

/** O que a organização contratou, e se o plano mudou depois disso. */
function planoDaOrganizacao(plano, contratado) {
  return { id: plano.id, nome: plano.nome, ...JSON.parse(contratado), mudou: contratado !== condicoes(plano) };
}

export function listarOrganizacoes() {
  const por = (sql) => new Map(sistemaDb.prepare(sql).all().map((l) => [l.t, l]));
  // As mesmas contas que o limite usa (tenants.mjs), para a tela não dizer uma coisa e o bloqueio outra.
  const pessoas = por("SELECT tenant_id t, COUNT(*) n FROM tenant_users WHERE status != 'inativo' GROUP BY tenant_id");
  const unidades = por("SELECT tenant_id t, COUNT(*) n FROM rede_unidades WHERE status = 'ativa' GROUP BY tenant_id");
  const acessos = por('SELECT tenant_id t, MAX(last_seen_at) d FROM auth_sessions WHERE tenant_id IS NOT NULL GROUP BY tenant_id');
  const limites = por("SELECT tenant_id t, value FROM tenant_settings WHERE key = 'limites'");
  const planos = new Map(listarPlanos().map((p) => [p.id, p]));
  const admins = new Map();
  for (const a of sistemaDb.prepare("SELECT m.tenant_id t, m.status AS situacao, u.name AS nome, u.email, u.trocar_senha FROM tenant_users m JOIN auth_users u ON u.id = m.user_id WHERE m.role = 'admin' AND m.status != 'inativo' ORDER BY m.created_at").all()) {
    if (!admins.has(a.t)) admins.set(a.t, []);
    admins.get(a.t).push({ nome: a.nome, email: a.email, pendente: a.situacao === 'convidado' ? 'convite' : a.trocar_senha ? 'primeiro acesso' : null });
  }
  return sistemaDb
    .prepare('SELECT id, name, slug, status, padrao, plano_id, plano_contratado, created_at FROM tenants ORDER BY created_at DESC, id')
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
      plano: planos.has(t.plano_id) ? planoDaOrganizacao(planos.get(t.plano_id), t.plano_contratado) : null,
      ...somarLimites(t.plano_contratado, limites.get(t.id)?.value),
    }));
}

export function listarAcoes(limite = 30) {
  return sistemaDb
    .prepare('SELECT a.id, a.user_nome AS quem, a.acao, a.detalhe, a.created_at AS em, t.name AS organizacao FROM plataforma_auditoria a LEFT JOIN tenants t ON t.id = a.tenant_id ORDER BY a.created_at DESC, a.id LIMIT ?')
    .all(limite);
}

function lerTenant(id) {
  const t = sistemaDb.prepare('SELECT id, name, status, padrao, plano_id, plano_contratado FROM tenants WHERE id = ?').get(String(id || ''));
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

function emTransacao(fn) {
  sistemaDb.exec('BEGIN');
  try {
    const r = fn();
    sistemaDb.exec('COMMIT');
    return r;
  } catch (err) {
    try {
      sistemaDb.exec('ROLLBACK');
    } catch {}
    throw err;
  }
}

/**
 * Plano e exceções de uma organização. usuarios e unidades: número é exceção só dela; vazio segue o plano.
 * planoId: nulo ou vazio tira o plano; ausente não mexe. Escolher o plano que ela já tem mantém o que foi
 * contratado, a não ser com condicoesAtuais: true.
 */
export function definirLimites(autor, id, entrada) {
  const t = lerTenant(id);
  const novo = lerMaximos(entrada);
  const mudaPlano = entrada?.planoId !== undefined;
  const planoId = mudaPlano ? entrada.planoId || null : t.plano_id;
  const plano = planoId ? lerPlano(planoId, { atual: t.plano_id }) : null;
  const renova = plano && (planoId !== t.plano_id || entrada?.condicoesAtuais === true);
  const contratado = renova ? condicoes(doBanco(plano)) : plano ? t.plano_contratado : null;
  emTransacao(() => {
    sistemaDb.prepare('UPDATE tenants SET plano_id = ?, plano_contratado = ?, updated_at = ? WHERE id = ?').run(planoId, contratado, agora(), t.id);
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
    registrarAcao(autor, 'mudou plano e limites', t.id, `plano: ${plano?.nome || 'nenhum'}${renova && planoId === t.plano_id ? ' (condições atualizadas)' : ''}, ${porExtenso(somarLimites(contratado, JSON.stringify(novo)).limites)}`);
  });
}

// ─── Planos ─────────────────────────────────────────────────────────────────
const doBanco = (p) => ({ id: p.id, nome: p.nome, precoCentavos: p.preco_centavos, usuarios: p.usuarios, unidades: p.unidades, ativo: Boolean(p.ativo) });

export function listarPlanos() {
  const uso = new Map(sistemaDb.prepare('SELECT plano_id p, COUNT(*) n FROM tenants WHERE plano_id IS NOT NULL GROUP BY plano_id').all().map((l) => [l.p, Number(l.n)]));
  return sistemaDb
    .prepare('SELECT id, nome, preco_centavos, usuarios, unidades, ativo FROM plataforma_planos ORDER BY ativo DESC, COALESCE(preco_centavos, 0), nome')
    .all()
    .map((p) => ({ ...doBanco(p), organizacoes: uso.get(p.id) || 0 }));
}

/** `atual`: o plano que a organização já tem continua valendo mesmo arquivado. */
function lerPlano(id, { atual = null } = {}) {
  const p = sistemaDb.prepare('SELECT * FROM plataforma_planos WHERE id = ?').get(String(id || ''));
  if (!p) throw new ErroDeTenant('Plano não encontrado.', 404, 'PLANO_NAO_EXISTE');
  if (!p.ativo && p.id !== atual) throw new ErroDeTenant('Este plano está arquivado.', 409, 'PLANO_ARQUIVADO');
  return p;
}

function lerDadosDoPlano(entrada, id = '') {
  const nome = String(entrada?.nome || '').trim().slice(0, 60);
  if (nome.length < 2) throw new ErroDeTenant('Dê um nome ao plano.', 400, 'PLANO_NOME');
  if (sistemaDb.prepare('SELECT nome FROM plataforma_planos WHERE id != ?').all(id).some((p) => p.nome.toLowerCase() === nome.toLowerCase())) throw new ErroDeTenant('Já existe um plano com esse nome.', 409, 'PLANO_REPETIDO');
  const v = entrada?.precoCentavos;
  const preco = v === null || v === undefined || v === '' ? null : Number(v);
  if (preco !== null && (!Number.isInteger(preco) || preco < 0 || preco > 100_000_000)) throw new ErroDeTenant('Preço inválido.', 400, 'PLANO_PRECO');
  const m = lerMaximos(entrada);
  return { nome, preco, usuarios: m.usuarios ?? null, unidades: m.unidades ?? null };
}

const resumo = (p) => `${p.nome}: ${p.preco === null ? 'sem preço' : `R$ ${(p.preco / 100).toFixed(2).replace('.', ',')}`}, ${porExtenso(p)}`;

export function criarPlano(autor, entrada) {
  const p = lerDadosDoPlano(entrada);
  const t = agora();
  sistemaDb.prepare('INSERT INTO plataforma_planos (id, nome, preco_centavos, usuarios, unidades, ativo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)').run(uid('pln'), p.nome, p.preco, p.usuarios, p.unidades, t, t);
  registrarAcao(autor, 'criou o plano', null, resumo(p));
}

/** Vale só para quem entrar depois: cada organização guarda o que contratou. O nome, este sim, muda para todas. */
export function editarPlano(autor, id, entrada) {
  const atual = lerPlano(id, { atual: id });
  const p = lerDadosDoPlano(entrada, atual.id);
  sistemaDb.prepare('UPDATE plataforma_planos SET nome = ?, preco_centavos = ?, usuarios = ?, unidades = ?, updated_at = ? WHERE id = ?').run(p.nome, p.preco, p.usuarios, p.unidades, agora(), atual.id);
  registrarAcao(autor, 'mudou o plano', null, resumo(p));
}

/** Arquivado, o plano não é mais oferecido; quem já está nele continua. Plano não se apaga. */
export function arquivarPlano(autor, id, arquivar) {
  const p = lerPlano(id, { atual: id });
  sistemaDb.prepare('UPDATE plataforma_planos SET ativo = ?, updated_at = ? WHERE id = ?').run(arquivar ? 0 : 1, agora(), p.id);
  registrarAcao(autor, arquivar ? 'arquivou o plano' : 'reativou o plano', null, p.nome);
}

// ─── Organização nova ───────────────────────────────────────────────────────
/** 12 letras e números sem os que se confundem (0/o, 1/l/i): cabe num bilhete e tem uns 59 bits. */
function senhaProvisoria() {
  const letras = 'abcdefghjkmnpqrstuvwxyz23456789';
  for (;;) {
    const s = Array.from({ length: 12 }, () => letras[crypto.randomInt(letras.length)]).join('');
    if (/[a-z]/.test(s) && /\d/.test(s)) return s.match(/.{4}/g).join('-');
  }
}

/**
 * Funciona com o cadastro público fechado. Conta nova recebe senha provisória, que sai daqui uma vez e não é
 * guardada; quem já tem conta recebe convite, e a senha dela não muda. `hash` e `preparar` vêm do login.
 */
export function criarOrganizacaoPelaPlataforma(autor, entrada, { hash, preparar }) {
  const nome = String(entrada?.nome || '').trim().slice(0, 120);
  if (nome.length < 2) throw new ErroDeTenant('Dê um nome para a organização.', 400, 'NOME');
  const email = String(entrada?.adminEmail || '').trim().toLowerCase();
  if (email.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ErroDeTenant('Informe um e-mail válido para o administrador.', 400, 'EMAIL');
  const plano = entrada?.planoId ? lerPlano(entrada.planoId) : null;
  const conta = sistemaDb.prepare('SELECT id, name, ativo FROM auth_users WHERE email = ?').get(email);
  if (conta && !conta.ativo) throw new ErroDeTenant('A conta com esse e-mail está desativada.', 409, 'CONTA_INATIVA');
  const adminNome = conta?.name || String(entrada?.adminNome || '').trim().slice(0, 120);
  if (adminNome.length < 2) throw new ErroDeTenant('Informe o nome do administrador.', 400, 'ADMIN_NOME');
  const senha = conta ? null : senhaProvisoria();
  const r = criarOrganizacao({ nome, plano: plano && { id: plano.id, contratado: condicoes(doBanco(plano)) }, ...(conta ? { userId: conta.id, convidar: true } : { pessoa: { nome: adminNome, email, hash: hash(senha), provisoria: true } }) });
  preparar(r.unidadeId, { name: adminNome, email, companyProfile: { companyName: nome } });
  registrarAcao(autor, 'criou a organização', r.tenantId, `administrador: ${email}${conta ? ' (convite)' : ''}, plano: ${plano?.nome || 'nenhum'}`);
  return { id: r.tenantId, nome, email, senhaProvisoria: senha, convite: Boolean(conta) };
}
