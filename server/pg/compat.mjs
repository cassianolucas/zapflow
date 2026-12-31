// Funções do SQLite que o código usa, recriadas no PostgreSQL. Ficam no mesmo schema public dos
// dados (um schema só); o search_path põe o public antes do pg_catalog para date() e afins valerem.
export const COMPAT_SQL = `

-- As colunas de escopo são do servidor: quem lista colunas (cópia, backup) não as enxerga.
CREATE OR REPLACE FUNCTION public.coluna_de_escopo(c text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE current_setting('app.escopo', true)
    WHEN 'unidade' THEN c IN ('tenant_id', 'unidade_id')
    WHEN 'tenant' THEN c = 'tenant_id'
    ELSE false END $$;

CREATE OR REPLACE FUNCTION public.recusar() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '%', TG_ARGV[0]; END $$;

CREATE OR REPLACE FUNCTION public.momento(v text) RETURNS timestamptz LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF v = 'now' THEN RETURN now(); END IF;
  RETURN v::timestamptz;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.julianday(v text) RETURNS double precision LANGUAGE sql STABLE AS
$$ SELECT extract(epoch FROM public.momento(v))::double precision / 86400.0 + 2440587.5 $$;

CREATE OR REPLACE FUNCTION public.date(v text) RETURNS text LANGUAGE sql STABLE AS
$$ SELECT to_char(public.momento(v) AT TIME ZONE 'UTC', 'YYYY-MM-DD') $$;

CREATE OR REPLACE FUNCTION public.datetime(v text) RETURNS text LANGUAGE sql STABLE AS
$$ SELECT to_char(public.momento(v) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') $$;

CREATE OR REPLACE FUNCTION public.strftime(f text, v text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN f = '%s' THEN floor(extract(epoch FROM public.momento(v)))::bigint::text
  ELSE to_char(public.momento(v) AT TIME ZONE 'UTC',
    replace(replace(replace(replace(replace(replace(replace(f, 'T', '"T"'), '%Y', 'YYYY'), '%m', 'MM'), '%d', 'DD'), '%H', 'HH24'), '%M', 'MI'), '%S', 'SS'))
  END $$;

CREATE OR REPLACE FUNCTION public.epoch(v text) RETURNS bigint LANGUAGE sql STABLE AS
$$ SELECT floor(extract(epoch FROM public.momento(v)))::bigint $$;

CREATE OR REPLACE FUNCTION public.limite(n bigint) RETURNS bigint LANGUAGE sql IMMUTABLE AS
$$ SELECT CASE WHEN n < 0 THEN NULL ELSE n END $$;

CREATE OR REPLACE FUNCTION public.pragma_table_info(tabela text)
RETURNS TABLE (cid int, name text, type text, "notnull" int, dflt_value text) LANGUAGE sql STABLE AS $$
  SELECT ordinal_position::int - 1, column_name::text, upper(data_type::text), (is_nullable = 'NO')::int, column_default::text
  FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = tabela AND column_name <> 'rowid' AND NOT public.coluna_de_escopo(column_name::text)
  ORDER BY ordinal_position
$$;

CREATE OR REPLACE FUNCTION public.date(v text, ajuste text) RETURNS text LANGUAGE sql STABLE AS
$$ SELECT to_char((public.momento(v) + ajuste::interval) AT TIME ZONE 'UTC', 'YYYY-MM-DD') $$;

CREATE OR REPLACE FUNCTION public.datetime(v text, ajuste text) RETURNS text LANGUAGE sql STABLE AS
$$ SELECT to_char((public.momento(v) + ajuste::interval) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') $$;

-- No SQLite, tamanho negativo pega o que vem antes da posição; no Postgres é erro.
CREATE OR REPLACE FUNCTION public.substr(t text, ini integer, tam integer) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN tam >= 0 THEN pg_catalog.substr(t, ini, tam)
  ELSE pg_catalog.substr(t, greatest(ini + tam, 1), greatest(least(-tam, ini - 1), 0)) END $$;

CREATE OR REPLACE FUNCTION public.instr(t text, s text) RETURNS integer LANGUAGE sql IMMUTABLE AS
$$ SELECT strpos(t, s) $$;

CREATE OR REPLACE FUNCTION public.ifnull(a anycompatible, b anycompatible) RETURNS anycompatible LANGUAGE sql IMMUTABLE AS
$$ SELECT coalesce(a, b) $$;

CREATE OR REPLACE FUNCTION public.json_extract(j text, caminho text) RETURNS text LANGUAGE sql IMMUTABLE AS
$$ SELECT j::jsonb #>> string_to_array(regexp_replace(caminho, '^\\$\\.?', ''), '.') $$;

CREATE OR REPLACE FUNCTION public.soma_bool(a bigint, b boolean) RETURNS bigint LANGUAGE sql IMMUTABLE AS
$$ SELECT CASE WHEN b IS NULL THEN a ELSE coalesce(a, 0) + b::int END $$;
CREATE OR REPLACE AGGREGATE public.sum(boolean) (SFUNC = public.soma_bool, STYPE = bigint);

CREATE OR REPLACE FUNCTION public.junta(a text, b text, sep text) RETURNS text LANGUAGE sql IMMUTABLE AS
$$ SELECT CASE WHEN b IS NULL THEN a WHEN a IS NULL THEN b ELSE a || sep || b END $$;
CREATE OR REPLACE FUNCTION public.junta(a text, b text) RETURNS text LANGUAGE sql IMMUTABLE AS
$$ SELECT public.junta(a, b, ',') $$;
CREATE OR REPLACE AGGREGATE public.group_concat(text) (SFUNC = public.junta, STYPE = text);
CREATE OR REPLACE AGGREGATE public.group_concat(text, text) (SFUNC = public.junta, STYPE = text);

-- O nome das tabelas do escopo aberto: a unidade não enxerga nem o nome das tabelas de login.
CREATE OR REPLACE VIEW public.sqlite_master AS
  SELECT 'table'::text AS type, c.relname::text AS name, c.relname::text AS tbl_name, NULL::text AS sql
  FROM pg_catalog.pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
    AND obj_description(c.oid, 'pg_class') = 'escopo:' || current_setting('app.escopo', true);
`;
