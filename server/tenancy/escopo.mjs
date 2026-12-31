// Escopo obrigatório de tenant no SQL (primeira barreira; a segunda é o RLS do PostgreSQL).
//
// Toda consulta do servidor passa por aqui antes de ir ao PostgreSQL. O código de negócio
// continua escrevendo `SELECT * FROM contacts WHERE id = ?`; este módulo troca cada tabela
// por ela mesma já filtrada, e completa INSERT, UPDATE e DELETE. Não existe lista de tabelas
// protegidas: tudo é protegido, menos o que está em GLOBAIS. Tabela nova já nasce isolada.
//
// Trabalha sobre os tokens do tradutor (server/pg/sql.mjs), nunca sobre texto solto.
// Os valores vão como parâmetros reservados (@__tenant, @__unidade), que o chamador não controla.

export const P_TENANT = '@__tenant';
export const P_UNIDADE = '@__unidade';

/** Colunas de escopo de cada tipo de banco. `sistema` é só para login e cadastro de tenants. */
export const COLUNAS = { unidade: ['tenant_id', 'unidade_id'], tenant: ['tenant_id'], sistema: [] };
const PARAMETRO = { tenant_id: P_TENANT, unidade_id: P_UNIDADE };

// Tabelas de identidade: não pertencem a um tenant só, então têm regra própria.
export const GLOBAIS = new Set(['tenants', 'auth_users', 'auth_sessions', 'auth_audit_log', 'plataforma_admins', 'plataforma_auditoria', 'plataforma_planos']);
// Catálogo do próprio PostgreSQL (sem dado de cliente) e a visão com o nome das tabelas.
const DE_CATALOGO = /^(sqlite_master|pg_\w+|pragma_table_info|unnest|generate_series)$/i;
const ESQUEMAS_DE_CATALOGO = new Set(['information_schema', 'pg_catalog']);

const FIM_DE_ITEM = new Set(
  'WHERE JOIN LEFT RIGHT INNER OUTER CROSS FULL NATURAL ON USING ORDER GROUP HAVING LIMIT OFFSET UNION EXCEPT INTERSECT WINDOW SET RETURNING FOR NOT INDEXED VALUES SELECT WITH'.split(' ')
);

const M = (x) => (x || '').toUpperCase();
const ehNome = (x) => /^("|[A-Za-zÀ-ÿ_])/.test(x || '');
const semAspas = (x) => String(x || '').replace(/^"|"$/g, '');

export class ErroDeEscopo extends Error {
  constructor(msg) {
    super(`[tenant] ${msg}`);
    this.code = 'ESCOPO_TENANT';
    this.status = 500;
  }
}

function fecha(t, i) {
  for (let j = i, n = 0; j < t.length; j++) {
    if (t[j] === '(') n++;
    else if (t[j] === ')' && --n === 0) return j;
  }
  throw new ErroDeEscopo('SQL com parênteses abertos.');
}

/** `alias.tenant_id = @__tenant AND ...`, em tokens. */
function filtro(escopo, alias) {
  const out = [];
  for (const c of COLUNAS[escopo]) {
    if (out.length) out.push('AND');
    if (alias) out.push(alias, '.');
    out.push(c, '=', PARAMETRO[c]);
  }
  return out;
}

// auth_users vista de dentro de um tenant: só os membros, com o papel e a situação que têm NELE.
const MEMBROS = `( SELECT u . id , u . name , u . email , u . password_hash , u . created_at , u . updated_at ,
  CASE WHEN m . role = 'admin' THEN 'admin' ELSE 'membro' END AS role ,
  CASE WHEN m . role = 'admin' THEN 1 ELSE 0 END AS dono ,
  CASE WHEN m . status = 'ativo' THEN 1 ELSE 0 END AS ativo
  FROM auth_users u JOIN tenant_users m ON m . user_id = u . id
  WHERE m . tenant_id = ${P_TENANT} AND m . status != 'convidado' )`.split(/\s+/);

/** A tabela já filtrada, para pôr no lugar do nome num FROM ou JOIN. */
function origemFiltrada(tabela, escopo) {
  const nome = semAspas(tabela).toLowerCase();
  if (nome === 'auth_users') return [...MEMBROS];
  if (nome === 'tenants') return ['(', 'SELECT', '*', 'FROM', tabela, 'WHERE', 'id', '=', P_TENANT, ')'];
  if (GLOBAIS.has(nome)) return ['(', 'SELECT', '*', 'FROM', tabela, 'WHERE', ...filtro('tenant'), ')'];
  return ['(', 'SELECT', '*', 'FROM', tabela, 'WHERE', ...filtro(escopo), ')'];
}

/** Condição a somar num UPDATE ou DELETE direto na tabela. */
function condicaoDeEscrita(tabela, escopo, alias) {
  const nome = semAspas(tabela).toLowerCase();
  if (nome === 'tenants') throw new ErroDeEscopo('o cadastro de tenants só muda pelas rotas de tenant.');
  if (nome === 'auth_users') {
    return `EXISTS ( SELECT 1 FROM tenant_users m WHERE m . user_id = ${alias} . id AND m . tenant_id = ${P_TENANT} )`.split(' ');
  }
  return filtro(GLOBAIS.has(nome) ? 'tenant' : escopo, alias);
}

function nomesDeCte(t) {
  const nomes = new Set();
  for (let i = 0; i < t.length; i++) {
    if (M(t[i]) !== 'WITH') continue;
    let j = i + 1;
    if (M(t[j]) === 'RECURSIVE') j++;
    for (;;) {
      if (!ehNome(t[j])) break;
      const nome = semAspas(t[j]).toLowerCase();
      j++;
      if (t[j] === '(') j = fecha(t, j) + 1;
      if (M(t[j]) !== 'AS') break;
      j++;
      if (M(t[j]) === 'NOT') j++;
      if (M(t[j]) === 'MATERIALIZED') j++;
      if (t[j] !== '(') break;
      nomes.add(nome);
      j = fecha(t, j) + 1;
      if (t[j] !== ',') break;
      j++;
    }
  }
  return nomes;
}

/**
 * Trata a tabela que começa em i num FROM/JOIN. Devolve a posição logo depois do item
 * (tabela + apelido). Subconsulta fica como está: o que há dentro dela é visitado depois.
 */
function tratarItem(t, i, escopo, ctes) {
  if (M(t[i]) === 'LATERAL') i++;
  if (t[i] === '(') {
    // Subconsulta, ou junção entre parênteses: FROM (a JOIN b ...).
    const dentro = M(t[i + 1]);
    if (dentro !== 'SELECT' && dentro !== 'WITH' && dentro !== 'VALUES') throw new ErroDeEscopo('junção entre parênteses não é aceita.');
    let f = fecha(t, i) + 1;
    if (M(t[f]) === 'AS') f++;
    if (ehNome(t[f]) && !FIM_DE_ITEM.has(M(t[f]))) f++;
    return { proximo: f, visitarDe: i + 1 };
  }
  if (!ehNome(t[i])) throw new ErroDeEscopo(`não entendi a origem dos dados perto de "${t[i] ?? 'fim'}".`);
  const nome = semAspas(t[i]).toLowerCase();
  let fim = i + 1;
  let livre = ctes.has(nome) || DE_CATALOGO.test(nome);
  if (t[fim] === '.') {
    if (!ESQUEMAS_DE_CATALOGO.has(nome)) throw new ErroDeEscopo(`tabela com esquema explícito (${nome}.${t[fim + 1]}).`);
    fim += 2;
    livre = true;
  }
  if (t[fim] === '(') {
    if (!livre) throw new ErroDeEscopo(`função ${nome}() usada como tabela.`);
    fim = fecha(t, fim) + 1;
  }
  const tabela = t[i];
  let temApelido = false;
  let j = fim;
  if (M(t[j]) === 'AS') {
    j += 2;
    temApelido = true;
  } else if (ehNome(t[j]) && !FIM_DE_ITEM.has(M(t[j])) && M(t[j]) !== 'AND' && M(t[j]) !== 'WITH') {
    j += 1;
    temApelido = true;
    if (t[j] === '(') j = fecha(t, j) + 1; // apelido com colunas: k(a, b)
  }
  if (livre) return { proximo: j, visitarDe: j };
  const nova = origemFiltrada(tabela, escopo);
  if (!temApelido) nova.push('AS', tabela);
  t.splice(i, 1, ...nova);
  const depois = j + nova.length - 1;
  return { proximo: depois, visitarDe: depois };
}

/** FROM a JOIN b ON ..., c: a tabela depois da vírgula passaria sem filtro. Recusa em vez de adivinhar. */
function recusarVirgulaDepoisDoJoin(t, desde, ctes) {
  for (let j = desde; j < t.length; j++) {
    if (t[j] === '(') { j = fecha(t, j); continue; }
    if (t[j] === ')' || ['WHERE', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'UNION', 'EXCEPT', 'INTERSECT', 'WINDOW', 'RETURNING', 'SET', 'JOIN'].includes(M(t[j]))) return;
    if (t[j] !== ',') continue;
    const nome = semAspas(t[j + 1]).toLowerCase();
    if (!DE_CATALOGO.test(nome) && !ctes.has(nome)) throw new ErroDeEscopo('vírgula depois de JOIN no FROM: use JOIN.');
  }
}

function tratarLeituras(t, inicio, escopo, ctes) {
  for (let i = inicio; i < t.length; i++) {
    const p = M(t[i]);
    if (p !== 'FROM' && p !== 'JOIN') continue;
    if (p === 'FROM' && M(t[i - 1]) === 'DISTINCT' && M(t[i - 2]) !== 'SELECT') continue; // IS DISTINCT FROM
    let j = i + 1;
    let retomar = null;
    for (;;) {
      const r = tratarItem(t, j, escopo, ctes);
      // Subconsulta: volta a visitar de dentro dela (só a primeira precisa ser lembrada).
      if (r.visitarDe < r.proximo && retomar === null) retomar = { em: r.visitarDe };
      j = r.proximo;
      if (p === 'FROM' && t[j] === ',') {
        if (retomar) throw new ErroDeEscopo('subconsulta seguida de vírgula no FROM: use JOIN.');
        j++;
        continue;
      }
      break;
    }
    recusarVirgulaDepoisDoJoin(t, j, ctes);
    i = (retomar ? retomar.em : j) - 1;
  }
}

/** Posição de um termo no nível de fora (sem contar o que está entre parênteses). */
function noNivelDeFora(t, termo, desde) {
  for (let i = desde; i < t.length; i++) {
    if (t[i] === '(') i = fecha(t, i);
    else if (M(t[i]) === termo) return i;
  }
  return -1;
}

/** Soma a condição de escopo ao WHERE de fora (ou cria um). O original vai entre parênteses: um OR não escapa. */
function somarCondicao(t, desde, cond) {
  const fim = noNivelDeFora(t, 'RETURNING', desde);
  const corte = fim < 0 ? t.length : fim;
  const w = noNivelDeFora(t, 'WHERE', desde);
  if (w < 0) t.splice(corte, 0, 'WHERE', ...cond);
  else {
    t.splice(corte, 0, ')', 'AND', ...cond);
    t.splice(w + 1, 0, '(');
  }
}

function recusarColunasDeEscopo(nomes, escopo) {
  for (const n of nomes) {
    const c = semAspas(n).toLowerCase();
    if (COLUNAS[escopo].includes(c)) throw new ErroDeEscopo(`a coluna ${c} é preenchida pelo servidor e não pode ser informada.`);
  }
}

function tratarInsert(t, i, escopo, ctes) {
  // t[i] = INSERT; INTO tabela ( colunas ) VALUES (...), (...) | SELECT ...
  if (M(t[i + 1]) !== 'INTO') throw new ErroDeEscopo('INSERT sem INTO.');
  const tabela = semAspas(t[i + 2]).toLowerCase();
  if (GLOBAIS.has(tabela)) throw new ErroDeEscopo(`${tabela} só recebe registros pelo módulo de login.`);
  if (t[i + 3] !== '(') throw new ErroDeEscopo(`INSERT em ${tabela} sem a lista de colunas.`);
  const cols = COLUNAS[escopo];
  const fimCols = fecha(t, i + 3);
  recusarColunasDeEscopo(t.slice(i + 4, fimCols).filter((x) => x !== ','), escopo);
  const prefixoCols = cols.flatMap((c) => [c, ',']);
  const prefixoVals = cols.flatMap((c) => [PARAMETRO[c], ',']);
  t.splice(i + 4, 0, ...prefixoCols);
  let j = fimCols + prefixoCols.length + 1;
  if (M(t[j]) === 'VALUES') {
    j++;
    for (;;) {
      if (t[j] !== '(') throw new ErroDeEscopo('VALUES fora do formato esperado.');
      t.splice(j + 1, 0, ...prefixoVals);
      j = fecha(t, j) + 1;
      if (t[j] !== ',') break;
      j++;
    }
    tratarConflito(t, j, cols, escopo);
    // Subconsulta dentro de VALUES (...) também é filtrada.
    tratarLeituras(t, i + 3, escopo, ctes);
    return;
  }
  if (M(t[j]) !== 'SELECT') throw new ErroDeEscopo('INSERT fora do formato esperado.');
  if (noNivelDeFora(t, 'UNION', j) >= 0) throw new ErroDeEscopo('INSERT ... SELECT com UNION não é aceito.');
  const k = M(t[j + 1]) === 'DISTINCT' ? j + 2 : j + 1;
  // Os parâmetros do SELECT perdem o tipo que o VALUES daria: aqui ele é dito.
  t.splice(k, 0, ...cols.flatMap((c) => [PARAMETRO[c], '::', 'text', ',']));
  tratarConflito(t, k, cols, escopo);
  tratarLeituras(t, j, escopo, ctes);
}

/** ON CONFLICT (chave): a chave única agora começa pelo tenant. */
function tratarConflito(t, desde, cols, escopo) {
  const c = noNivelDeFora(t, 'CONFLICT', desde);
  if (c < 0) return;
  if (t[c + 1] === '(') t.splice(c + 2, 0, ...cols.flatMap((x) => [x, ',']));
  const s = noNivelDeFora(t, 'SET', c);
  if (s >= 0) recusarAtribuicao(t, s, escopo);
}

function recusarAtribuicao(t, set, escopo) {
  let inicioDeItem = true;
  for (let i = set + 1; i < t.length; i++) {
    if (inicioDeItem) {
      if (t[i] === '(') recusarColunasDeEscopo(t.slice(i + 1, fecha(t, i)).filter((x) => x !== ','), escopo);
      else recusarColunasDeEscopo([t[i]], escopo);
    }
    inicioDeItem = false;
    if (t[i] === '(') i = fecha(t, i);
    else if (t[i] === ',') inicioDeItem = true;
    else if (['WHERE', 'FROM', 'RETURNING'].includes(M(t[i]))) return;
  }
}

/** UPDATE/DELETE: devolve onde está a tabela e o nome pelo qual o resto do comando a chama. */
function alvoDaEscrita(t, i) {
  const tabela = t[i];
  if (!ehNome(tabela) || t[i + 1] === '.') throw new ErroDeEscopo('alvo da escrita não reconhecido.');
  let j = i + 1;
  let alias = tabela;
  if (M(t[j]) === 'AS') {
    alias = t[j + 1];
    j += 2;
  } else if (ehNome(t[j]) && !FIM_DE_ITEM.has(M(t[j]))) {
    alias = t[j];
    j += 1;
  }
  return { tabela, alias, depois: j };
}

/**
 * Aplica o escopo nos tokens de UM comando de dados. Muda `t` no lugar.
 * @param {string[]} t
 * @param {'unidade'|'tenant'|'sistema'} escopo
 */
export function aplicarEscopo(t, escopo) {
  if (!escopo || escopo === 'sistema') return;
  if (!COLUNAS[escopo]) throw new ErroDeEscopo(`escopo desconhecido: ${escopo}`);
  // Os parâmetros reservados são só nossos.
  if (t.some((x) => /^[@:$]__/.test(x))) throw new ErroDeEscopo('parâmetro reservado usado na consulta.');
  const ctes = nomesDeCte(t);
  let i = 0;
  if (M(t[0]) === 'WITH') {
    // Só leitura com CTE (o projeto não usa WITH ... UPDATE); escrita dentro de CTE é recusada.
    if (t.some((x) => ['INSERT', 'UPDATE', 'DELETE'].includes(M(x)))) throw new ErroDeEscopo('escrita com WITH não é aceita.');
    return tratarLeituras(t, 0, escopo, ctes);
  }
  if (M(t[0]) === 'EXPLAIN') i = 1;
  const verbo = M(t[i]);
  if (verbo === 'SELECT' || verbo === 'VALUES') return tratarLeituras(t, i, escopo, ctes);
  if (verbo === 'INSERT') return tratarInsert(t, i, escopo, ctes);
  if (verbo === 'UPDATE') {
    const a = alvoDaEscrita(t, i + 1);
    if (M(t[a.depois]) !== 'SET') throw new ErroDeEscopo('UPDATE fora do formato esperado.');
    recusarAtribuicao(t, a.depois, escopo);
    tratarLeituras(t, a.depois, escopo, ctes);
    return somarCondicao(t, a.depois, condicaoDeEscrita(a.tabela, escopo, a.alias));
  }
  if (verbo === 'DELETE') {
    if (M(t[i + 1]) !== 'FROM') throw new ErroDeEscopo('DELETE fora do formato esperado.');
    const a = alvoDaEscrita(t, i + 2);
    tratarLeituras(t, a.depois, escopo, ctes);
    return somarCondicao(t, a.depois, condicaoDeEscrita(a.tabela, escopo, a.alias));
  }
  if (['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE'].includes(verbo)) return;
  throw new ErroDeEscopo(`comando ${verbo || 'vazio'} não é aceito dentro de um tenant.`);
}

// ─── Esquema ────────────────────────────────────────────────────────────────
function separarItens(t, ini, fim) {
  const itens = [[]];
  for (let i = ini + 1; i < fim; i++) {
    if (t[i] === '(') {
      const f = fecha(t, i);
      itens[itens.length - 1].push(...t.slice(i, f + 1));
      i = f;
    } else if (t[i] === ',') itens.push([]);
    else itens[itens.length - 1].push(t[i]);
  }
  return itens;
}

const comCols = (cols, lista) => ['(', ...[...cols, ...lista].flatMap((c, i) => (i ? [',', c] : [c])), ')'];

function lerReferencia(item, r) {
  // REFERENCES tabela ( coluna ) [ON DELETE ação] [ON UPDATE ação]
  const tabela = item[r + 1];
  const f = item[r + 2] === '(' ? fecha(item, r + 2) : r + 1;
  const colunas = item[r + 2] === '(' ? item.slice(r + 3, f).filter((x) => x !== ',') : ['id'];
  const acoes = [];
  let j = f + 1;
  while (M(item[j]) === 'ON') {
    const acao = [item[j], item[j + 1], item[j + 2]];
    j += 3;
    if (['SET', 'NO'].includes(M(acao[2]))) acao.push(item[j++]);
    acoes.push(acao);
  }
  return { tabela, colunas, acoes, fim: j };
}

function chaveEstrangeira(cols, locais, ref) {
  const out = ['FOREIGN', 'KEY', ...comCols(cols, locais), 'REFERENCES', ref.tabela, ...comCols(cols, ref.colunas)];
  for (const a of ref.acoes) {
    out.push(...a);
    // SET NULL apaga só a coluna do vínculo, nunca o tenant.
    if (M(a[1]) === 'DELETE' && M(a[2]) === 'SET') out.push('(', ...locais.flatMap((c, i) => (i ? [',', c] : [c])), ')');
  }
  // Conferida a cada comando, como sempre; só a migração pede para conferir no fim (SET CONSTRAINTS).
  out.push('DEFERRABLE');
  return out;
}

/**
 * CREATE TABLE / CREATE INDEX com escopo: acrescenta as colunas obrigatórias, põe o tenant na
 * frente de toda chave primária, única e estrangeira, e de todo índice.
 * @returns {{ tabela?: string }} nome da tabela criada, para o chamador ligar o RLS.
 */
export function aplicarEscopoNoEsquema(t, escopo) {
  const cols = COLUNAS[escopo] || [];
  if (!cols.length) return {};
  if (M(t[0]) === 'CREATE' && M(t[1]) === 'TABLE') {
    const ini = t.indexOf('(');
    const tabela = semAspas(t[ini - 1]).toLowerCase();
    if (GLOBAIS.has(tabela)) return {};
    const fim = fecha(t, ini);
    const colunas = cols.map((c) => [c, 'TEXT', 'NOT', 'NULL']);
    const regras = [['FOREIGN', 'KEY', '(', 'tenant_id', ')', 'REFERENCES', 'tenants', '(', 'id', ')', 'DEFERRABLE']];
    if (escopo === 'unidade') regras.push(['FOREIGN', 'KEY', '(', 'tenant_id', ',', 'unidade_id', ')', 'REFERENCES', 'rede_unidades', '(', 'tenant_id', ',', 'id', ')', 'DEFERRABLE']);
    for (const item of separarItens(t, ini, fim)) {
      const p = M(item[0]);
      if (p === 'PRIMARY' || p === 'UNIQUE') {
        const a = item.indexOf('(');
        regras.push([...item.slice(0, a + 1), ...cols.flatMap((c) => [c, ',']), ...item.slice(a + 1)]);
        continue;
      }
      if (p === 'FOREIGN') {
        const a = item.indexOf('(');
        const f = fecha(item, a);
        regras.push(chaveEstrangeira(cols, item.slice(a + 1, f).filter((x) => x !== ','), lerReferencia(item, f + 1)));
        continue;
      }
      if (p === 'CHECK') {
        regras.push(item);
        continue;
      }
      if (p === 'CONSTRAINT') throw new ErroDeEscopo('CONSTRAINT com nome não é aceita na criação de tabelas.');
      recusarColunasDeEscopo([item[0]], escopo);
      const col = [...item];
      const pk = col.findIndex((x, i) => M(x) === 'PRIMARY' && M(col[i + 1]) === 'KEY');
      if (pk > 0) {
        const auto = M(col[pk + 2]) === 'AUTOINCREMENT';
        col.splice(pk, auto ? 3 : 2);
        if (auto) col.splice(1, 1, 'BIGSERIAL');
        if (!col.some((x) => M(x) === 'NOT')) col.push('NOT', 'NULL');
        regras.push(['PRIMARY', 'KEY', ...comCols(cols, [col[0]])]);
      }
      const un = col.findIndex((x) => M(x) === 'UNIQUE');
      if (un > 0) {
        col.splice(un, 1);
        regras.push(['UNIQUE', ...comCols(cols, [col[0]])]);
      }
      const rf = col.findIndex((x) => M(x) === 'REFERENCES');
      if (rf > 0) {
        const ref = lerReferencia(col, rf);
        regras.push(chaveEstrangeira(cols, [col[0]], ref));
        col.splice(rf, ref.fim - rf);
      }
      colunas.push(col);
    }
    const tudo = [...colunas, ...regras].flatMap((x, i) => (i ? [',', ...x] : x));
    t.splice(ini + 1, fim - ini - 1, ...tudo);
    return { tabela };
  }
  if (M(t[0]) === 'CREATE' && (M(t[1]) === 'INDEX' || M(t[1]) === 'UNIQUE')) {
    const on = t.findIndex((x) => M(x) === 'ON');
    if (!GLOBAIS.has(semAspas(t[on + 1]).toLowerCase())) t.splice(on + 3, 0, ...cols.flatMap((c) => [c, ',']));
  }
  if (M(t[0]) === 'ALTER' && t.some((x) => COLUNAS[escopo].includes(semAspas(x).toLowerCase()))) throw new ErroDeEscopo('as colunas de escopo não podem ser alteradas.');
  return {};
}
