// O contexto de tenant do que está rodando agora, e os helpers obrigatórios para quem
// precisa falar de tenant no código. O escopo do SQL já é automático (tenancy/escopo.mjs):
// estes helpers servem para conferir, para consultas do sistema e para código novo.
import { USA_POSTGRES } from '../banco.mjs';
import { ErroDeTenant, contextoAtual, db, tenantAtualId, tenantDaUnidade } from '../db.mjs';
import { redeDb } from '../rede.mjs';

export { ErroDeTenant };

/** { tenantId, userId, empresaId, unidadeId, permissoes }. tenantId é null quando não há tenant. */
export function getTenantContext() {
  const st = contextoAtual();
  const unidadeId = st?.unidadeId || null;
  const tenantId = tenantAtualId();
  let empresaId = st?.empresaId || null;
  if (!empresaId && unidadeId && tenantId) {
    empresaId = redeDb.prepare('SELECT empresa_id FROM rede_unidades WHERE id = ?').get(unidadeId)?.empresa_id || null;
    if (st) st.empresaId = empresaId;
  }
  return Object.freeze({ tenantId, userId: st?.userId || null, empresaId, unidadeId, permissoes: st?.permissoes || null });
}

/** O contexto, ou erro 403 se não houver tenant. */
export function requireTenant() {
  const ctx = getTenantContext();
  if (!ctx.tenantId) throw new ErroDeTenant('Pedido sem organização definida.', 403, 'SEM_TENANT');
  return ctx;
}

/** Recusa (404, sem dizer que existe) um registro, unidade ou tenant que não seja do contexto atual. */
export function assertTenantAccess({ tenantId = null, unidadeId = null } = {}) {
  const ctx = requireTenant();
  const alvo = unidadeId ? tenantDaUnidade(unidadeId) : tenantId;
  if (!alvo || alvo !== ctx.tenantId) throw new ErroDeTenant('Registro não encontrado.', 404, 'TENANT_DIFERENTE');
  return ctx;
}

/**
 * Roda `fn(banco, contexto)` com a garantia de haver tenant.
 * @param {(banco: any, ctx: ReturnType<typeof getTenantContext>) => any} fn
 * @param {{ rede?: boolean }} [opcoes] rede: true usa as tabelas da organização inteira (rede_*).
 */
export function withTenantQuery(fn, { rede = false } = {}) {
  const ctx = requireTenant();
  if (!rede && !ctx.unidadeId) throw new ErroDeTenant('Pedido sem unidade definida.', 404, 'SEM_UNIDADE');
  return fn(rede ? redeDb : db, ctx);
}

/** Filtro para consultas do sistema (sistemaDb), que não têm escopo automático. */
export function tenantWhere(alias = '') {
  const { tenantId } = requireTenant();
  if (alias && !/^[a-z_]\w*$/i.test(alias)) throw new Error('Apelido inválido.');
  return { sql: `${alias ? `${alias}.` : ''}tenant_id = ?`, params: [tenantId] };
}

export const MULTI_TENANT = USA_POSTGRES;
