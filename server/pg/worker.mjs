// Thread que fala com o PostgreSQL. O servidor fica parado (Atomics.wait) até ela responder,
// para o resto do código continuar síncrono como era com o node:sqlite.
//
// Uma conexão por escopo (tenant + unidade). A identidade do escopo é gravada na própria
// conexão (app.tenant_id, app.unidade_id): é ela que o RLS confere, em todo comando, mesmo
// que o SQL chegue aqui sem filtro nenhum. Uma conexão nunca troca de tenant.
import { workerData } from 'node:worker_threads';
import pg from 'pg';
import { COMPAT_SQL } from './compat.mjs';

// COUNT e SUM chegam como texto no driver; o SQLite devolvia número.
pg.types.setTypeParser(20, Number);
pg.types.setTypeParser(1700, Number);

const { porta, sinal, url } = workerData;
const MAX_CONEXOES = Math.max(4, Number(process.env.ZAPFLOW_PG_CONEXOES) || 40);
const conexoes = new Map(); // chave → { c, emTransacao }; a ordem do Map é a de uso
let compatPronto = false;

async function abrir(escopo) {
  const chave = `${escopo.tipo}|${escopo.tenantId || ''}|${escopo.unidadeId || ''}`;
  const atual = conexoes.get(chave);
  if (atual) {
    conexoes.delete(chave);
    conexoes.set(chave, atual);
    return atual;
  }
  await abrirEspaco();
  const c = new pg.Client({ connectionString: url, application_name: 'faluzap' });
  const item = { c, emTransacao: false };
  c.on('error', () => conexoes.get(chave) === item && conexoes.delete(chave));
  await c.connect();
  await c.query("SET client_min_messages = error; SET TIME ZONE 'UTC'; SET lock_timeout = '15s'; SET statement_timeout = '55s'");
  await c.query("SELECT set_config('app.escopo', $1, false), set_config('app.tenant_id', $2, false), set_config('app.unidade_id', $3, false)", [escopo.tipo, escopo.tenantId || '', escopo.unidadeId || '']);
  if (!compatPronto) {
    await c.query('BEGIN; SELECT pg_advisory_xact_lock(727274)');
    await c.query(COMPAT_SQL);
    await c.query('COMMIT');
    compatPronto = true;
  }
  // public antes do pg_catalog: date() e afins precisam valer no lugar dos originais.
  await c.query('SET search_path = public, pg_catalog');
  conexoes.set(chave, item);
  return item;
}

/** Passou do limite: fecha a conexão parada há mais tempo (nunca uma com transação aberta). */
async function abrirEspaco() {
  for (const [chave, item] of conexoes) {
    if (conexoes.size < MAX_CONEXOES) return;
    if (item.emTransacao) continue;
    conexoes.delete(chave);
    await item.c.end().catch(() => {});
  }
}

async function executar({ op, escopo, texto, valores, emTransacao, exigeTransacao }) {
  if (op === 'fechar') {
    for (const item of conexoes.values()) await item.c.end().catch(() => {});
    conexoes.clear();
    return { rows: [], rowCount: 0 };
  }
  const item = await abrir(escopo);
  // A conexão caiu no meio da transação: o que já foi feito se perdeu. Continuar gravaria pela metade.
  if (exigeTransacao && !item.emTransacao) throw Object.assign(new Error('A conexão com o PostgreSQL caiu no meio da transação. Nada foi gravado.'), { code: 'ZF_TRANSACAO_PERDIDA' });
  const { c } = item;
  // No SQLite um comando com erro não estraga a transação; no Postgres estraga. O savepoint devolve isso.
  if (emTransacao) await c.query('SAVEPOINT zf_cmd');
  try {
    const r = await c.query(texto, valores?.length ? valores : undefined);
    if (emTransacao) await c.query('RELEASE SAVEPOINT zf_cmd');
    if (/^\s*BEGIN\b/i.test(texto)) item.emTransacao = true;
    else if (/^\s*(COMMIT|END|ROLLBACK)\b(?!\s+TO\b)/i.test(texto)) item.emTransacao = false;
    const ultimo = Array.isArray(r) ? r[r.length - 1] : r;
    return { rows: ultimo.rows || [], rowCount: ultimo.rowCount || 0 };
  } catch (err) {
    if (emTransacao) await c.query('ROLLBACK TO SAVEPOINT zf_cmd').catch(() => {});
    if (/^\s*(COMMIT|END)\b/i.test(texto)) item.emTransacao = false; // COMMIT recusado já desfez tudo
    throw err;
  }
}

porta.on('message', async (pedido) => {
  let resposta;
  try {
    resposta = { ok: true, ...(await executar(pedido)) };
  } catch (err) {
    resposta = { ok: false, erro: { message: err.message || String(err.code || err), code: err.code, detail: err.detail } };
  }
  porta.postMessage(resposta);
  Atomics.store(sinal, 0, 1);
  Atomics.notify(sinal, 0);
});
