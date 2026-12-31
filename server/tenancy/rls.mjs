// Row-Level Security: a segunda barreira. Mesmo um SELECT sem filtro só devolve o que é do
// tenant (e da unidade) gravado na conexão, e nada é gravado em nome de outro.
//
// FORCE faz a regra valer também para o dono das tabelas, que é o usuário da aplicação.
// Superusuário e quem tem BYPASSRLS passam por cima: ver conferirPapelDoBanco().

const TENANT = "tenant_id = current_setting('app.tenant_id', true)";
const REGRA = {
  // Tabela de negócio: nem o módulo de login enxerga.
  unidade: `${TENANT} AND unidade_id = current_setting('app.unidade_id', true)`,
  tenant: `(${TENANT} OR current_setting('app.escopo', true) = 'sistema')`,
};

function proteger(tabela, regra, escopo) {
  return [
    `ALTER TABLE public."${tabela}" ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE public."${tabela}" FORCE ROW LEVEL SECURITY`,
    `DROP POLICY IF EXISTS isolamento_tenant ON public."${tabela}"`,
    `CREATE POLICY isolamento_tenant ON public."${tabela}" USING (${regra}) WITH CHECK (${regra})`,
    `COMMENT ON TABLE public."${tabela}" IS 'escopo:${escopo}'`,
  ].join('; ');
}

export function sqlDeProtecao(tabela, escopo) {
  if (!REGRA[escopo]) throw new Error(`Sem regra de isolamento para ${tabela} (${escopo}).`);
  return proteger(tabela, REGRA[escopo], escopo);
}

const SISTEMA = "current_setting('app.escopo', true) = 'sistema'";

/** Tabelas de login e de tenants: abertas ao sistema; o tenant só enxerga o que é dele. */
export function sqlDeProtecaoDoLogin() {
  return [
    proteger('tenants', `(${SISTEMA} OR id = current_setting('app.tenant_id', true))`, 'sistema'),
    proteger('auth_sessions', REGRA.tenant, 'sistema'),
    proteger('auth_audit_log', REGRA.tenant, 'sistema'),
    // Nem a organização de quem é admin da plataforma enxerga estas.
    proteger('plataforma_admins', SISTEMA, 'sistema'),
    proteger('plataforma_auditoria', SISTEMA, 'sistema'),
    proteger('plataforma_planos', SISTEMA, 'sistema'),
    proteger('auth_users', `(${SISTEMA} OR EXISTS (SELECT 1 FROM public.tenant_users m WHERE m.user_id = auth_users.id AND m.tenant_id = current_setting('app.tenant_id', true)))`, 'sistema'),
  ].join('; ');
}

/** Devolve o motivo pelo qual o RLS não protege esta conexão, ou null. */
export function conferirPapelDoBanco(banco) {
  const [p] = banco.cru('SELECT rolname::text AS nome, rolsuper AS super, rolbypassrls AS livre FROM pg_roles WHERE rolname = current_user');
  if (p?.super) return `O usuário ${p.nome} do PostgreSQL é superusuário e ignora o RLS.`;
  if (p?.livre) return `O usuário ${p.nome} do PostgreSQL tem BYPASSRLS e ignora o RLS.`;
  return null;
}
