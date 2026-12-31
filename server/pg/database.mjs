// PostgreSQL com a mesma interface síncrona do DatabaseSync (exec, prepare → get/all/run/iterate).
//
// Cada objeto destes pertence a UM escopo (a unidade de um tenant, um tenant, ou o sistema de
// login) e não há como mudar isso depois de criado. O escopo entra no SQL (tenancy/escopo.mjs)
// e na conexão (RLS): são duas barreiras independentes.
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import { COLUNAS } from '../tenancy/escopo.mjs';
import { sqlDeProtecao } from '../tenancy/rls.mjs';
import { copiarParaSqlite } from './copia.mjs';
import { separarComandos, traduzir } from './sql.mjs';

const ESPERA_MAXIMA_MS = 60_000;
let ponte = null;

function abrirPonte(url) {
  if (ponte) return ponte;
  const sinal = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { porta: port2, sinal, url }, transferList: [port2], execArgv: [] });
  worker.unref();
  port1.unref();
  ponte = { sinal, porta: port1, worker };
  return ponte;
}

function pedir(url, pedido) {
  const { sinal, porta } = abrirPonte(url);
  Atomics.store(sinal, 0, 0);
  porta.postMessage(pedido);
  if (Atomics.wait(sinal, 0, 0, ESPERA_MAXIMA_MS) === 'timed-out') {
    // A resposta atrasada não pode ser lida como resposta do próximo pedido (que pode ser de outro tenant).
    // Encerrar a thread fecha as conexões dela e solta as travas das transações pendentes.
    ponte.worker.terminate();
    ponte = null;
    throw new Error('O PostgreSQL não respondeu.');
  }
  const { message } = receiveMessageOnPort(porta);
  if (message.ok) return message;
  const { erro } = message;
  // O código reconhece duplicidade pela mensagem do SQLite.
  const texto = erro.code === '23505' ? `UNIQUE constraint failed: ${erro.detail || erro.message}` : erro.message;
  throw Object.assign(new Error(texto), { code: erro.code });
}

export function fecharConexoes(url) {
  if (ponte) pedir(url, { op: 'fechar' });
}

// A tradução depende do SQL e do tipo de escopo, nunca de quem é o tenant: um cache serve a todos.
const traducoes = new Map();
const MAX_TRADUCOES = 5000;
const chaves = new Map(); // tabela → chave única (para o INSERT OR REPLACE)
// Esquema já aplicado por este processo. O esquema é um só: abrir a segunda unidade não repete DDL.
const esquemaAplicado = new Map(); // comando → null (ok) ou o erro que ele dá se repetido

const nomeDe = (x) => String(x || '').replace(/"/g, '');

export class PgDatabaseSync {
  #url;
  #escopo;
  #transacao = null; // null, 'BEGIN' ou o nome do SAVEPOINT que abriu

  /** @param {{ tipo: 'unidade'|'tenant'|'sistema', tenantId?: string, unidadeId?: string }} escopo */
  constructor(url, escopo) {
    if (!COLUNAS[escopo?.tipo]) throw new Error('Banco aberto sem escopo.');
    if (escopo.tipo !== 'sistema' && !escopo.tenantId) throw new Error('Banco de tenant aberto sem o tenant.');
    if (escopo.tipo === 'unidade' && !escopo.unidadeId) throw new Error('Banco de unidade aberto sem a unidade.');
    this.#url = url;
    this.#escopo = Object.freeze({ tipo: escopo.tipo, tenantId: escopo.tenantId || null, unidadeId: escopo.unidadeId || null });
  }

  get escopo() {
    return this.#escopo;
  }

  get isTransaction() {
    return this.#transacao !== null;
  }

  #enviar(texto, valores) {
    const emTransacao = this.isTransaction && !/^(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(texto);
    const exigeTransacao = this.isTransaction && !/^(BEGIN|ROLLBACK)\b/i.test(texto);
    try {
      return pedir(this.#url, { escopo: this.#escopo, texto, valores, emTransacao, exigeTransacao });
    } catch (err) {
      if (err.code === 'ZF_TRANSACAO_PERDIDA') this.#transacao = null;
      throw err;
    }
  }

  /** Chave usada pelo INSERT OR REPLACE: a primária ou o primeiro índice único. */
  #chaveDe(tabela) {
    if (!chaves.has(tabela)) {
      const r = this.#enviar(
        `SELECT i.indisprimary AS primaria, array_agg(a.attname::text ORDER BY k.n) AS colunas
         FROM pg_index i, unnest(i.indkey) WITH ORDINALITY k(attnum, n), pg_attribute a
         WHERE i.indrelid = to_regclass($1) AND i.indisunique AND a.attrelid = i.indrelid AND a.attnum = k.attnum
         GROUP BY i.indexrelid, i.indisprimary ORDER BY i.indisprimary DESC`,
        [`public."${tabela}"`]
      );
      if (!r.rows.length) throw new Error(`INSERT OR REPLACE sem chave única: ${tabela}`);
      chaves.set(tabela, { chave: r.rows[0].colunas });
    }
    return chaves.get(tabela);
  }

  #traduzir(sql) {
    const k = `${this.#escopo.tipo}|${sql}`;
    let t = traducoes.get(k);
    if (!t) {
      t = traduzir(sql, { chaveDe: (tabela) => this.#chaveDe(tabela), escopo: this.#escopo.tipo });
      if (traducoes.size >= MAX_TRADUCOES) traducoes.delete(traducoes.keys().next().value);
      traducoes.set(k, t);
    }
    return t;
  }

  #valor(p, soltos, nomeados) {
    if (p === '__tenant') return this.#escopo.tenantId;
    if (p === '__unidade') return this.#escopo.unidadeId;
    return (typeof p === 'number' ? soltos[p] : nomeados?.[p]) ?? null;
  }

  #comando(texto, valores) {
    const [, verbo, alvo] = /^\s*(BEGIN|COMMIT|END|ROLLBACK TO|ROLLBACK|SAVEPOINT|RELEASE)\b(?:\s+SAVEPOINT)?\s*"?(\w+)?/i.exec(texto) || [];
    if (!verbo) return this.#enviar(texto, valores);
    const v = verbo.toUpperCase();
    if (v === 'BEGIN' && this.isTransaction) throw new Error('cannot start a transaction within a transaction');
    if ((v === 'COMMIT' || v === 'END' || v === 'ROLLBACK') && !this.isTransaction) throw new Error('cannot commit - no transaction is active');
    // No SQLite um SAVEPOINT solto abre a transação; no Postgres precisa do BEGIN.
    if (v === 'SAVEPOINT' && !this.isTransaction) {
      this.#enviar('BEGIN');
      this.#transacao = alvo;
    }
    const r = this.#enviar(texto);
    if (v === 'BEGIN') this.#transacao = 'BEGIN';
    if (v === 'COMMIT' || v === 'END' || v === 'ROLLBACK') this.#transacao = null;
    if (v === 'RELEASE' && this.#transacao === alvo) {
      this.#enviar('COMMIT');
      this.#transacao = null;
    }
    return r;
  }

  /** O objeto (tabela, coluna ou índice) já existe? Consulta o catálogo, sem travar a tabela. */
  #jaExiste(texto) {
    const alter = /^\s*ALTER TABLE "?(\w+)"? ADD COLUMN "?(\w+)"?/i.exec(texto);
    if (alter) {
      const existe = this.#enviar('SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND column_name = $3', ['public', alter[1], alter[2]]).rows.length > 0;
      return { existe, erro: `duplicate column name: ${alter[2]}` };
    }
    const cria = /^\s*CREATE (?:UNIQUE )?(?:TABLE|INDEX) IF NOT EXISTS "?(\w+)"?/i.exec(texto);
    if (cria) return { existe: this.#enviar('SELECT to_regclass($1) AS r', [`public."${nomeDe(cria[1])}"`]).rows[0].r !== null, erro: null };
    return { existe: false, erro: null };
  }

  #esquema(texto, tabela) {
    if (esquemaAplicado.has(texto)) {
      const erro = esquemaAplicado.get(texto);
      if (erro) throw new Error(erro);
      return;
    }
    const { existe, erro } = this.#jaExiste(texto);
    if (!existe) {
      // Tabela, colunas de escopo, RLS e política nascem juntas: ou tudo, ou nada.
      this.#enviar(tabela ? `${texto}; ${sqlDeProtecao(tabela, this.#escopo.tipo)}` : texto);
      chaves.clear();
    }
    const repetido = /^\s*ALTER TABLE "?\w+"? ADD COLUMN "?(\w+)"?/i.exec(texto);
    esquemaAplicado.set(texto, repetido ? `duplicate column name: ${repetido[1]}` : null);
    if (existe && erro) throw new Error(erro);
  }

  exec(sql) {
    for (const parte of separarComandos(sql)) {
      const { texto, params, tabela } = traduzir(parte, { chaveDe: (t) => this.#chaveDe(t), escopo: this.#escopo.tipo });
      if (!texto) continue;
      if (/^\s*(CREATE|ALTER|DROP|DO)\b/i.test(texto)) this.#esquema(texto, tabela);
      else this.#comando(texto, params.map((p) => this.#valor(p, [], null)));
    }
  }

  prepare(sql) {
    const { texto, params } = this.#traduzir(sql);
    const semOrdem = sql.replace(/order\s+by[\s\S]*$/i, '');
    const guardaRowid = /(select|,)\s*(\w+\.)?rowid\b/i.test(semOrdem);
    const esconder = COLUNAS[this.#escopo.tipo];
    const executar = (args) => {
      if (!texto) return { rows: [], rowCount: 0 };
      const nomeados = args.length && args[0] !== null && typeof args[0] === 'object' && !ArrayBuffer.isView(args[0]) ? args[0] : null;
      const soltos = nomeados ? args.slice(1) : args;
      const r = this.#comando(texto, params.map((p) => this.#valor(p, soltos, nomeados)));
      // As colunas de escopo são do servidor: não aparecem para o código nem para o navegador.
      for (const linha of r.rows) {
        if (!guardaRowid) delete linha.rowid;
        for (const c of esconder) delete linha[c];
      }
      return r;
    };
    return {
      all: (...args) => executar(args).rows,
      get: (...args) => executar(args).rows[0],
      iterate: (...args) => executar(args).rows[Symbol.iterator](),
      run: (...args) => ({ changes: executar(args).rowCount, lastInsertRowid: 0 }),
    };
  }

  close() {}

  /** SQL do PostgreSQL direto, sem tradução nem escopo no texto (o RLS continua valendo). Só migração e testes. */
  cru(texto, valores) {
    return this.#enviar(texto, valores).rows;
  }

  copiarParaSqlite(arquivo, somente) {
    copiarParaSqlite(this, arquivo, somente);
  }
}
