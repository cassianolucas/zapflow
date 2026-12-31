// Tabelas de base: tenants, quem é de qual tenant, login, empresas e unidades.
// Todas as outras tabelas apontam para cá, então estas nascem primeiro.
import crypto from 'node:crypto';
import { abrirPostgres } from '../banco.mjs';
import { conferirPapelDoBanco, sqlDeProtecao, sqlDeProtecaoDoLogin } from './rls.mjs';

const uid = (p) => `${p}_${crypto.randomBytes(6).toString('hex')}`;

export const DDL_LOGIN = `
  CREATE TABLE IF NOT EXISTS auth_users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'admin',
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    ip TEXT,
    user_agent TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auth_audit_log (
    id TEXT PRIMARY KEY,
    event TEXT NOT NULL,
    email TEXT,
    ip TEXT,
    user_agent TEXT,
    detail TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_auth_sessions_token ON auth_sessions(token_hash);
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
`;

/** Colunas que chegaram depois. O tenant ativo fica na sessão, no servidor: o navegador não o escolhe por cabeçalho. */
export const COLUNAS_LOGIN = [
  'ALTER TABLE auth_users ADD COLUMN dono INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE auth_users ADD COLUMN ativo INTEGER NOT NULL DEFAULT 1',
  // Senha provisória: a pessoa só entra depois de trocar.
  'ALTER TABLE auth_users ADD COLUMN trocar_senha INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE auth_sessions ADD COLUMN tenant_id TEXT',
  'ALTER TABLE auth_audit_log ADD COLUMN tenant_id TEXT',
];

// status do tenant: ativo, suspenso (cobrança), arquivado. role: admin ou membro.
// status do vínculo: ativo, inativo, convidado (ainda não aceitou).
export const DDL_TENANTS = `
  CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo', 'suspenso', 'arquivado')),
    padrao INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tenant_users (
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    user_id TEXT NOT NULL REFERENCES auth_users(id),
    role TEXT NOT NULL DEFAULT 'membro' CHECK (role IN ('admin', 'membro')),
    status TEXT NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo', 'inativo', 'convidado')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_tenant_users_user ON tenant_users(user_id, status);

  CREATE TABLE IF NOT EXISTS tenant_settings (
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, key)
  );
`;

// Quem administra a plataforma, e o que fez. Papel à parte: não dá acesso a dado de nenhuma organização.
// Só o PostgreSQL tem; a instalação local tem uma organização só.
const DDL_PLATAFORMA = `
  CREATE TABLE IF NOT EXISTS plataforma_admins (
    user_id TEXT PRIMARY KEY REFERENCES auth_users(id),
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS plataforma_auditoria (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    user_nome TEXT NOT NULL,
    acao TEXT NOT NULL,
    tenant_id TEXT REFERENCES tenants(id),
    detalhe TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_plataforma_auditoria_data ON plataforma_auditoria(created_at);
  -- usuarios e unidades: o máximo; nulo é sem limite. O preço é só informativo.
  CREATE TABLE IF NOT EXISTS plataforma_planos (
    id TEXT PRIMARY KEY,
    nome TEXT NOT NULL,
    preco_centavos INTEGER,
    usuarios INTEGER,
    unidades INTEGER,
    ativo INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`;

export const DDL_REDE = `
  CREATE TABLE IF NOT EXISTS rede_empresas (
    id TEXT PRIMARY KEY,
    nome TEXT NOT NULL,
    segmento TEXT NOT NULL DEFAULT '',
    cor TEXT NOT NULL DEFAULT '#22c55e',
    icone TEXT NOT NULL DEFAULT 'building-2',
    status TEXT NOT NULL DEFAULT 'ativa',
    criado_em TEXT NOT NULL,
    atualizado_em TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS rede_unidades (
    id TEXT PRIMARY KEY,
    empresa_id TEXT NOT NULL REFERENCES rede_empresas(id),
    nome TEXT NOT NULL,
    principal INTEGER NOT NULL DEFAULT 0,
    arquivo TEXT,
    cep TEXT NOT NULL DEFAULT '',
    endereco TEXT NOT NULL DEFAULT '',
    cidade TEXT NOT NULL DEFAULT '',
    uf TEXT NOT NULL DEFAULT '',
    lat REAL,
    lng REAL,
    raio_km REAL NOT NULL DEFAULT 10,
    gestor_user_id TEXT,
    status TEXT NOT NULL DEFAULT 'ativa',
    criado_em TEXT NOT NULL,
    atualizado_em TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_rede_unidades_empresa ON rede_unidades(empresa_id);

  -- Quem entra em quê. tipo 'empresa' libera todas as unidades da empresa.
  CREATE TABLE IF NOT EXISTS rede_acessos (
    user_id TEXT NOT NULL,
    tipo TEXT NOT NULL CHECK (tipo IN ('empresa', 'unidade')),
    alvo_id TEXT NOT NULL,
    criado_em TEXT NOT NULL,
    PRIMARY KEY (user_id, tipo, alvo_id)
  );
`;

export function slugDe(nome) {
  const s = String(nome || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return s || 'organizacao';
}

/** Cria a empresa e a unidade inicial de um tenant. */
export function criarEmpresaInicial(bancoDoTenant, { nome, segmento = '' }) {
  const t = new Date().toISOString();
  const empresaId = uid('emp');
  const unidadeId = uid('uni');
  bancoDoTenant.prepare('INSERT INTO rede_empresas (id, nome, segmento, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?)').run(empresaId, nome, segmento, t, t);
  bancoDoTenant
    .prepare("INSERT INTO rede_unidades (id, empresa_id, nome, principal, criado_em, atualizado_em) VALUES (?, ?, 'Unidade principal', 1, ?, ?)")
    .run(unidadeId, empresaId, t, t);
  return { empresaId, unidadeId };
}

/**
 * Sobe a base no PostgreSQL. Pode rodar quantas vezes for: só cria o que falta.
 * @returns {{ sistema, tenantId: string, unidadeId: string }} o tenant padrão (o primeiro da instalação).
 */
export function prepararBase() {
  const sistema = abrirPostgres({ tipo: 'sistema' });
  const risco = conferirPapelDoBanco(sistema);
  if (risco) {
    if (process.env.ZAPFLOW_PERMITIR_SEM_RLS !== '1') throw new Error(`${risco} Use um usuário comum, dono do banco (veja docs/MULTI-TENANT.md).`);
    console.warn(`[tenant] ATENÇÃO: ${risco} Só a primeira barreira está valendo.`);
  }
  sistema.exec(DDL_LOGIN);
  for (const c of COLUNAS_LOGIN) {
    try {
      sistema.exec(c);
    } catch (e) {
      if (!/duplicate column/i.test(e.message)) throw e;
    }
  }
  sistema.exec(DDL_TENANTS);
  sistema.exec(DDL_PLATAFORMA);
  sistema.cru('ALTER TABLE tenants ADD COLUMN IF NOT EXISTS plano_id TEXT REFERENCES plataforma_planos(id)');
  // Preço e limites de quando a organização entrou no plano, em JSON. Editar o plano não mexe aqui.
  sistema.cru('ALTER TABLE tenants ADD COLUMN IF NOT EXISTS plano_contratado TEXT');
  sistema.exec('CREATE INDEX IF NOT EXISTS idx_tenants_plano ON tenants(plano_id)');
  sistema.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_padrao ON tenants(padrao) WHERE padrao = 1');
  // O tenant da sessão precisa ser um vínculo que existe: sair do tenant derruba a escolha.
  sistema.cru(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_sessao_do_membro') THEN
      ALTER TABLE auth_sessions ADD CONSTRAINT fk_sessao_do_membro FOREIGN KEY (tenant_id, user_id) REFERENCES tenant_users (tenant_id, user_id) ON DELETE CASCADE;
      ALTER TABLE auth_sessions ADD CONSTRAINT fk_sessao_do_usuario FOREIGN KEY (user_id) REFERENCES auth_users (id) ON DELETE CASCADE;
      ALTER TABLE auth_audit_log ADD CONSTRAINT fk_log_do_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id);
    END IF; END $$`);
  sistema.cru([sqlDeProtecao('tenant_users', 'tenant'), sqlDeProtecao('tenant_settings', 'tenant'), sqlDeProtecaoDoLogin()].join('; '));

  let tenantId = sistema.prepare('SELECT id FROM tenants WHERE padrao = 1').get()?.id;
  if (!tenantId) {
    tenantId = uid('ten');
    const t = new Date().toISOString();
    sistema.prepare("INSERT INTO tenants (id, name, slug, status, padrao, created_at, updated_at) VALUES (?, 'Minha Empresa', ?, 'ativo', 1, ?, ?)").run(tenantId, `minha-empresa-${tenantId.slice(4, 8)}`, t, t);
  }
  const doTenant = abrirPostgres({ tipo: 'tenant', tenantId });
  doTenant.exec(DDL_REDE);
  // Registros sem dono achados na migração do SQLite: ficam guardados aqui, nunca são descartados.
  doTenant.exec(`CREATE TABLE IF NOT EXISTS migracao_quarentena (
    id TEXT PRIMARY KEY, unidade_id TEXT, tabela TEXT NOT NULL, linha_json TEXT NOT NULL, motivo TEXT NOT NULL, criado_em TEXT NOT NULL
  )`);
  // O id da unidade é único no banco inteiro: a URL pública (?u=) acha o tenant por ele.
  sistema.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_unidade_id_global ON rede_unidades(id)');
  sistema.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_unidade_principal ON rede_unidades(tenant_id) WHERE principal = 1');
  let unidadeId = doTenant.prepare('SELECT id FROM rede_unidades WHERE principal = 1').get()?.id;
  if (!unidadeId) ({ unidadeId } = criarEmpresaInicial(doTenant, { nome: 'Minha Empresa' }));
  return { sistema, tenantId, unidadeId };
}
