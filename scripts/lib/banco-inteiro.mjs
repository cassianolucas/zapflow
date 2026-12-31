// Acesso de administrador ao banco de um servidor de teste: enxerga todos os tenants.
// Só para os testes conferirem, por fora da aplicação, o que ela gravou.
import pg from 'pg';

pg.types.setTypeParser(20, Number);

export async function abrirBancoInteiro(urlDoBanco) {
  const u = new URL(process.env.ZAPFLOW_PG_TESTE);
  u.pathname = new URL(urlDoBanco).pathname;
  const c = new pg.Client({ connectionString: u.href });
  await c.connect();
  const ler = async (sql, valores) => (await c.query(sql, valores)).rows;
  return {
    ler,
    fechar: () => c.end(),
    /** Tabelas da aplicação: [{ tabela, escopo }] */
    tabelas: () =>
      ler(`SELECT c.relname::text AS tabela, substr(obj_description(c.oid, 'pg_class'), 8) AS escopo, c.relrowsecurity AS rls, c.relforcerowsecurity AS forcado
           FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' ORDER BY 1`),
    colunas: () => ler(`SELECT table_name::text AS tabela, column_name::text AS coluna, data_type::text AS tipo, is_nullable = 'YES' AS nulo, column_default AS padrao FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`),
  };
}
