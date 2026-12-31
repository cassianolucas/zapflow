// Administração da plataforma: papel dado só no servidor, sem dado de cliente, e suspensão de verdade.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirBancoInteiro } from './lib/banco-inteiro.mjs';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const { api: a, base, stop, novoCliente, urlDoBanco } = await startTestServer({
  env: { ZAPFLOW_LIMITE_API: '100000', ZAPFLOW_CADASTRO_ABERTO: '1', ZAPFLOW_WA_WORKER: path.join(AQUI, 'lib', 'wa-worker-falso.mjs') },
});
const banco = await abrirBancoInteiro(urlDoBanco);
const comando = (...args) => execFileSync(process.execPath, [path.join(AQUI, 'admin-plataforma.mjs'), ...args], { env: { ...process.env, DATABASE_URL: urlDoBanco }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const esperar = async (fn, msg) => {
  for (let i = 0; i < 150; i += 1) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 60));
  }
  assert.fail(`esperou demais: ${msg}`);
};
const vivo = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const L = '/api/plataforma/organizacoes';
try {
  const b = novoCliente();
  assert.equal((await b('/api/auth/cadastro', { method: 'POST', body: { name: 'Bruna B', email: 'bruna@b.local', password: 'SenhaForte123', companyProfile: { companyName: 'Empresa B' } } })).status, 200);
  const TA = (await a('/api/auth/status')).json.atual.id;
  const TB = (await b('/api/auth/status')).json.atual.id;
  const UB = (await b('/api/rede')).json.unidadeAtual.id;
  const SEGREDO = 'CLIENTE_SECRETO_DA_B';
  assert.ok((await b('/api/contacts', { method: 'POST', body: { name: SEGREDO, phone: '5531900000001' } })).status < 300);

  // ─── 1. Administrar uma organização não é administrar a plataforma ─────
  const rotas = [['GET', L], ['PUT', `${L}/${TB}/limites`], ['POST', `${L}/${TB}/suspender`], ['POST', `${L}/${TB}/reativar`]];
  for (const [method, rota] of rotas) {
    const body = method === 'GET' ? undefined : {};
    assert.equal((await a(rota, { method, body })).status, 404, `${method} ${rota} de quem não é da plataforma`);
    assert.equal((await a(rota.replace('/api/plataforma', '/API/Plataforma'), { method, body })).status, 404);
    assert.equal((await novoCliente()(rota, { method, body })).status, 401, 'sem login');
  }
  assert.equal((await a('/api/auth/status')).json.plataforma, false);
  assert.equal((await banco.ler('SELECT status FROM tenants WHERE id = $1', [TB]))[0].status, 'ativo');

  // ─── 2. O papel vem do comando no servidor ────────────────────────────
  assert.throws(() => comando('ninguem@x.local'), /ninguem@x\.local/);
  assert.match(comando('admin@teste.local'), /agora é admin/);
  assert.equal((await a('/api/auth/status')).json.plataforma, true);
  assert.equal((await b(L)).status, 404, 'só a pessoa indicada');

  // ─── 3. Lista: contagens, sem dado de cliente ─────────────────────────
  let r = await a(L);
  assert.equal(r.status, 200, r.text);
  const org = (x, id = TB) => x.json.organizacoes.find((o) => o.id === id);
  assert.deepEqual(Object.keys(org(r)).sort(), ['admins', 'criadaEm', 'excecoes', 'id', 'limites', 'nome', 'padrao', 'plano', 'situacao', 'slug', 'ultimoAcesso', 'unidades', 'usuarios']);
  assert.equal(org(r).usuarios, 1);
  assert.equal(org(r).unidades, 1);
  assert.equal(org(r).admins[0].email, 'bruna@b.local');
  assert.ok(!r.text.includes(SEGREDO));
  // Ser da plataforma não abre a organização dos outros.
  assert.equal((await a(`/api/auth/tenants/${TB}/ativar`, { method: 'POST' })).status, 403);
  assert.equal((await a('/api/contacts', { headers: { 'x-zapflow-unidade': UB } })).status, 403);

  // ─── 4. Limites ───────────────────────────────────────────────────────
  for (const usuarios of [0, -1, 1.5, 'abc', 100001]) assert.equal((await a(`${L}/${TB}/limites`, { method: 'PUT', body: { usuarios } })).status, 400, `limite ${usuarios}`);
  await banco.ler("INSERT INTO tenant_settings (tenant_id, key, value, updated_at) VALUES ($1, 'limites', '{\"outro\":7}', 'x')", [TB]);
  r = await a(`${L}/${TB}/limites`, { method: 'PUT', body: { usuarios: '1', unidades: '' } });
  assert.deepEqual(org(r).limites, { usuarios: 1, unidades: null });
  assert.equal(JSON.parse((await banco.ler("SELECT value FROM tenant_settings WHERE tenant_id = $1 AND key = 'limites'", [TB]))[0].value).outro, 7, 'não apaga o que não é daqui');
  const cargoId = (await b('/api/rede/cargos')).json.cargos[0].id;
  const pessoa = { nome: 'Nova', email: 'nova@b.local', senha: 'SenhaForte123', acessos: [{ tipo: 'unidade', alvoId: UB, cargoId }] };
  assert.equal((await b('/api/rede/pessoas', { method: 'POST', body: pessoa })).status, 402);
  await a(`${L}/${TB}/limites`, { method: 'PUT', body: {} });
  assert.ok((await b('/api/rede/pessoas', { method: 'POST', body: pessoa })).status < 300, 'sem limite volta a criar');
  assert.equal((await a(`${L}/ten_nao_existe/limites`, { method: 'PUT', body: {} })).status, 404);

  // ─── 5. Suspender corta login, API e WhatsApp já conectado ────────────
  const n = (await b('/api/whatsapp/numeros', { method: 'POST', body: { nome: 'Comercial', cor: '#2563eb', provedor: 'baileys' } })).json.numero.id;
  const doA = (await a('/api/whatsapp/numeros', { method: 'POST', body: { nome: 'Comercial', cor: '#2563eb', provedor: 'baileys' } })).json.numero.id;
  for (const [c, id] of [[b, n], [a, doA]]) await c(`/api/whatsapp/numeros/${id}/conectar`, { method: 'POST' });
  const pidDe = async (c, id) => (await c(`/api/_teste/wa/${id}`, { method: 'POST', body: { tipo: 'teste_envios' } })).json?.pid;
  const pid = await esperar(() => pidDe(b, n), 'WhatsApp da B');
  const pidA = await esperar(() => pidDe(a, doA), 'WhatsApp da A');
  assert.equal((await fetch(`${base}${L}/${TB}/suspender`, { method: 'POST', headers: { Cookie: a.cookies(), Origin: 'https://outro.site' } })).status, 403, 'CSRF');
  r = await a(`${L}/${TB}/suspender`, { method: 'POST', body: { motivo: 'teste' } });
  assert.equal(r.status, 200, r.text);
  assert.equal(org(r).situacao, 'suspenso');
  await esperar(() => !vivo(pid), 'o processo do WhatsApp da B parar');
  assert.ok(vivo(pidA), 'o WhatsApp da outra organização continua');
  assert.equal((await b('/api/contacts')).status, 403);
  assert.deepEqual((await b('/api/auth/tenants')).json.suspensas, ['Empresa B']);
  assert.equal((await a(`${L}/${TB}/suspender`, { method: 'POST' })).status, 409, 'já suspensa');
  assert.equal((await a(`${L}/${TA}/suspender`, { method: 'POST' })).status, 409, 'a organização da instalação não');

  // ─── 6. Reativar devolve tudo, inclusive o WhatsApp ───────────────────
  r = await a(`${L}/${TB}/reativar`, { method: 'POST' });
  assert.equal(org(r).situacao, 'ativo');
  const novo = await esperar(() => pidDe(b, n), 'o WhatsApp da B voltar sozinho');
  assert.notEqual(novo, pid);
  assert.ok((await b('/api/contacts')).text.includes(SEGREDO), 'nada foi apagado');
  assert.equal((await a(`${L}/${TB}/reativar`, { method: 'POST' })).status, 409);
  assert.deepEqual(r.json.acoes.slice(0, 2).map((x) => x.acao), ['reativou', 'suspendeu']);
  assert.equal(r.json.acoes[1].detalhe, 'teste');

  // ─── 7. Sem detalhe da instalação, e o papel sai na hora ──────────────
  assert.equal((await b('/api/system/config')).json.database, null);
  assert.match(comando('admin@teste.local', '--remover'), /não é mais/);
  assert.equal((await a(L)).status, 404);
  console.log('ok: administração da plataforma');
} finally {
  await banco.fechar?.();
  stop();
}
