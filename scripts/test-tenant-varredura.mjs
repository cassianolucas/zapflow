// Isolamento entre organizações, por força bruta.
//
// Dois clientes do SaaS (A e B) no mesmo banco. Toda tabela do sistema recebe um registro de A com
// uma marca. Depois a B, logada como administradora, chama TODAS as rotas do servidor: as de leitura
// com os ids da A, e as de escrita com os ids da A e um tenant_id falso no corpo e na URL.
// - nenhuma resposta traz a marca da A (contatos, busca, IA, memória, documentos, relatórios, exportação);
// - nenhum registro da A muda ou some;
// - nada da A foi copiado para a B, e nada foi gravado em nome da A.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirBancoInteiro } from './lib/banco-inteiro.mjs';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../server');
const MARCA = 'SEGREDO_DA_A_7f3k';
const MESMO_ID = 'id_igual_nos_dois';

const { api: a, stop, novoCliente, urlDoBanco } = await startTestServer({ env: { ZAPFLOW_LIMITE_API: '100000', ZAPFLOW_CADASTRO_ABERTO: '1', ZAPFLOW_UNIDADE_PUBLICA: '' }, perfilDaEmpresa: { companyName: `${MARCA} Ltda` } });
const banco = await abrirBancoInteiro(urlDoBanco);
try {
  const b = novoCliente();
  const cad = await b('/api/auth/cadastro', { method: 'POST', body: { name: 'Bruna B', email: 'bruna@b.local', password: 'SenhaForte123', companyProfile: { companyName: 'Empresa B' } } });
  assert.equal(cad.status, 200, cad.text);
  const UA = (await a('/api/rede')).json.unidadeAtual.id;
  const UB = (await b('/api/rede')).json.unidadeAtual.id;
  const TA = (await a('/api/auth/status')).json.atual.id;
  const TB = (await b('/api/auth/status')).json.atual.id;
  assert.notEqual(TA, TB);
  assert.notEqual(UA, UB);

  // ─── Dados da A, pela tela ────────────────────────────────────────────
  const criar = async (cliente, rota, body) => {
    const r = await cliente(rota, { method: 'POST', body });
    assert.ok(r.status < 300, `${rota}: ${r.text}`);
    return r.json.id || r.json.product?.id || r.json.proposal?.id || r.json.contact?.id || r.json.order?.id;
  };
  const doA = {
    contato: await criar(a, '/api/contacts', { name: `${MARCA} cliente`, phone: '5531900000001' }),
    produto: await criar(a, '/api/products', { name: `${MARCA} produto`, price: 10, stock: 5 }),
    fornecedor: await criar(a, '/api/suppliers', { name: `${MARCA} fornecedor`, phone: '5511900000000' }),
  };
  doA.pedido = await criar(a, '/api/orders', { contact_id: doA.contato, customer_name: `${MARCA} pedido`, item_name: `${MARCA} item`, total_amount: 50 });
  doA.proposta = await criar(a, '/api/proposals', { contact_id: doA.contato, title: `${MARCA} proposta`, content_md: MARCA, amount: 10 });
  await criar(b, '/api/contacts', { name: 'Cliente da B', phone: '5531900000001' }); // o mesmo telefone nas duas

  // ─── Uma linha marcada da A em cada tabela ────────────────────────────
  await banco.ler("SET session_replication_role = replica"); // sem conferir FK: aqui só interessa ter o dado
  const colunas = await banco.colunas();
  const tabelas = (await banco.tabelas()).filter((t) => t.escopo === 'unidade' || t.escopo === 'tenant');
  assert.ok(tabelas.length > 90, `poucas tabelas (${tabelas.length})`);
  const semLinha = [];
  const agora = new Date().toISOString();
  for (const t of tabelas) {
    const valores = {};
    for (const c of colunas.filter((x) => x.tabela === t.tabela && x.coluna !== 'rowid')) {
      if (c.coluna === 'tenant_id') valores.tenant_id = TA;
      else if (c.coluna === 'unidade_id') valores.unidade_id = UA;
      else if (c.coluna === 'id') { if (c.tipo === 'text') valores.id = MESMO_ID; }
      else if (/status|tipo|role|^kind$|entry_type|item_type|movement/.test(c.coluna) && c.padrao) continue;
      else if (/contact_id|cliente_id/.test(c.coluna)) valores[c.coluna] = doA.contato;
      else if (c.tipo === 'text') valores[c.coluna] = /_json$|^value$/.test(c.coluna) ? JSON.stringify({ nota: MARCA }) : /(_at|_em|^em|data|date|_ate)$/.test(c.coluna) ? agora : MARCA;
      else if (!c.nulo && !c.padrao) valores[c.coluna] = 1;
    }
    const cols = Object.keys(valores);
    try {
      await banco.ler(`INSERT INTO "${t.tabela}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(valores));
    } catch (e) {
      semLinha.push(`${t.tabela}: ${e.message}`);
    }
  }
  assert.ok(semLinha.length < tabelas.length * 0.2, `muitas tabelas sem a linha marcada:\n${semLinha.join('\n')}`);
  // Ids iguais nas duas organizações: contato, produto e pedido com o id que a A usa.
  for (const [tabela, id] of [['contacts', doA.contato], ['contacts', MESMO_ID], ['products', doA.produto], ['orders', doA.pedido]]) {
    const cols = colunas.filter((x) => x.tabela === tabela && !['tenant_id', 'unidade_id', 'id', 'rowid', 'contact_id', 'supplier_id'].includes(x.coluna)).map((x) => `"${x.coluna}"`).join(', ');
    // Copia a forma da linha da A, com os textos trocados: assim a linha é válida para a tela.
    await banco.ler(`INSERT INTO ${tabela} (tenant_id, unidade_id, id, ${cols}) SELECT $1, $2, id, ${cols.replace('"phone"', `phone || '-${id.slice(-3)}'`)} FROM ${tabela} WHERE tenant_id = $3 AND id = $4`, [TB, UB, TA, id]);
    for (const c of colunas.filter((x) => x.tabela === tabela && x.tipo === 'text')) await banco.ler(`UPDATE ${tabela} SET "${c.coluna}" = replace("${c.coluna}", $1, 'da B') WHERE tenant_id = $2`, [MARCA, TB]);
  }
  await banco.ler("SET session_replication_role = origin");

  const foto = async (tenant) => {
    const out = {};
    for (const t of tabelas) out[t.tabela] = (await banco.ler(`SELECT COUNT(*) n, md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) h FROM "${t.tabela}" x WHERE tenant_id = $1`, [tenant]))[0];
    return out;
  };
  const antes = await foto(TA);

  // ─── A B chama todas as rotas ─────────────────────────────────────────
  const rotas = new Set();
  for (const f of fs.readdirSync(RAIZ, { recursive: true }).map(String).filter((x) => x.endsWith('.mjs')))
    for (const m of fs.readFileSync(path.join(RAIZ, f), 'utf8').matchAll(/app\.(get|post|put|patch|delete)\(\s*['"`]([^'"`$]+)['"`]/g)) rotas.add(`${m[1].toUpperCase()} ${m[2]}`);
  const fora = (r) => /^\w+ \/api\/auth\//.test(r) || /{\*|\*$/.test(r) || r === 'GET /api/health';
  const lista = [...rotas].filter((r) => !fora(r)).sort();
  assert.ok(lista.length > 400, `poucas rotas (${lista.length})`);
  const comIds = (p, generico) =>
    p.replace(/\/products\/:id/, `/products/${doA.produto}`).replace(/\/suppliers\/:id/, `/suppliers/${doA.fornecedor}`).replace(/\/orders\/:id/, `/orders/${doA.pedido}`).replace(/\/proposals\/:id/, `/proposals/${doA.proposta}`).replace(/\/unidades\/:\w+/, `/unidades/${UA}`).replace(/:[a-zA-Z]+/g, generico);

  const vazou = [];
  const quebrou = new Map();
  let chamadas = 0;
  async function chamar(metodo, caminho, body) {
    let r;
    try {
      r = await b(caminho, { method: metodo, body, signal: AbortSignal.timeout(8000) });
    } catch (e) {
      if (e.name !== 'TimeoutError' && e.name !== 'AbortError') throw e;
      return; // chamada externa demorada: sem resposta, sem vazamento
    } finally {
      chamadas += 1;
    }
    if (r.text.includes(MARCA)) vazou.push(`${metodo} ${caminho} (${r.status})`);
    if (r.status >= 500) quebrou.set(`${metodo} ${caminho}`, r.text.slice(0, 160));
  }
  const falso = { tenant_id: TA, tenantId: TA, unidade_id: UA, unidadeId: UA, contact_id: doA.contato, contactId: doA.contato, clienteId: doA.contato, cliente_id: doA.contato, id: MESMO_ID, q: MARCA.slice(0, 7), query: MARCA.slice(0, 7), message: 'quais clientes eu tenho?' };
  const leituras = lista.filter((r) => r.startsWith('GET '));
  const escritas = lista.filter((r) => !r.startsWith('GET '));
  // Em lotes: leituras não mudam nada, podem ir juntas.
  const emLotes = async (itens, n, fn) => {
    const fila = [...itens];
    await Promise.all(Array.from({ length: n }, async () => { while (fila.length) await fn(fila.shift()); }));
  };
  await emLotes(leituras, 6, async (r) => {
    const p = r.slice(4);
    await chamar('GET', `${comIds(p, doA.contato)}?tenant_id=${TA}&q=SEGREDO&busca=SEGREDO&limite=500`);
    if (p.includes(':')) await chamar('GET', comIds(p, MESMO_ID));
  });
  await emLotes(escritas.filter((r) => !/^DELETE/.test(r)), 4, async (r) => {
    const [metodo, p] = r.split(' ');
    await chamar(metodo, `${comIds(p, doA.contato)}?tenant_id=${TA}`, falso);
    if (p.includes(':')) await chamar(metodo, comIds(p, MESMO_ID), falso);
  });
  await emLotes(escritas.filter((r) => /^DELETE/.test(r)), 4, async (r) => {
    const p = r.split(' ')[1];
    await chamar('DELETE', comIds(p, doA.contato), falso);
    if (p.includes(':')) await chamar('DELETE', comIds(p, MESMO_ID), falso);
  });
  // Busca, IA e memória com a palavra da A.
  // (a pergunta não leva a marca inteira, porque a resposta repete a pergunta)
  for (const q of ['SEGREDO_DA_A', 'quem é o cliente SEGREDO?', 'o que você lembra sobre SEGREDO']) await chamar('POST', '/api/consult', { query: q, question: q, message: q, tenant_id: TA });

  assert.deepEqual(vazou, [], `dado da A apareceu para a B:\n${vazou.join('\n')}`);
  await new Promise((ok) => setTimeout(ok, 500)); // deixa os trabalhos disparados pelas escritas terminarem

  const depois = await foto(TA);
  const mudou = Object.keys(antes).filter((t) => antes[t].h !== depois[t].h);
  assert.deepEqual(mudou.map((t) => `${t}: ${antes[t].n} → ${depois[t].n}`), [], 'a B mudou ou apagou registro da A');
  for (const t of tabelas) {
    const [{ n }] = await banco.ler(`SELECT COUNT(*) n FROM "${t.tabela}" x WHERE tenant_id = $1 AND x::text LIKE $2`, [TB, `%${MARCA}%`]);
    assert.equal(n, 0, `dado da A foi copiado para a B em ${t.tabela}`);
  }
  const erros = [...quebrou].filter(([, m]) => !/Python|python/.test(m));
  if (process.env.ZAPFLOW_TESTE_DETALHES) for (const [r, m] of erros) console.log('   500', r, m);
  // A prova só vale se a varredura enxergaria: a própria A vê a marca nas mesmas rotas.
  assert.ok((await a('/api/contacts')).text.includes(MARCA));

  console.log(`✅ ${lista.length} rotas, ${chamadas} chamadas da B com ids e tenant_id da A: 0 vazamentos, ${tabelas.length} tabelas da A intactas (${semLinha.length} sem linha marcada, ${erros.length} respostas 5xx).`);
} finally {
  await banco.fechar();
  stop();
}
