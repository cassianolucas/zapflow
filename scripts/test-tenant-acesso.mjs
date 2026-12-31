// Organizações pela porta da frente: cadastro, login, troca, convite, webhook, WhatsApp, exportação e MCP.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { abrirBancoInteiro } from './lib/banco-inteiro.mjs';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const SENHA = 'SenhaForte123';
// TRUST_PROXY: cada pessoa vem de um IP, senão o limite de tentativas de login por IP barra o teste.
const { api: a, base, stop, novoCliente, urlDoBanco } = await startTestServer({
  env: { ZAPFLOW_CADASTRO_ABERTO: '1', ZAPFLOW_LIMITE_API: '5000', ZAPFLOW_UNIDADE_PUBLICA: '', TRUST_PROXY: '1' },
  perfilDaEmpresa: { companyName: 'Empresa A' },
});
const banco = await abrirBancoInteiro(urlDoBanco);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zf-acesso-'));
const caso = async (nome, fn) => {
  await fn();
  console.log(`  ✓ ${nome}`);
};
let ip = 10;
const navegador = () => {
  const c = novoCliente();
  const meu = `10.9.8.${(ip += 1)}`;
  const f = (p, o = {}) => c(p, { ...o, headers: { 'X-Forwarded-For': meu, ...(o.headers || {}) } });
  f.entrar = (email, password = SENHA) => f('/api/auth/login', { method: 'POST', body: { email, password } });
  f.cookies = c.cookies;
  return f;
};
const post = (body) => ({ method: 'POST', body });
try {
  const b = navegador();
  let TA, TB, UA, UB;

  await caso('onboarding: cria pessoa, organização, vínculo de admin, empresa e unidade', async () => {
    const r = await b('/api/auth/cadastro', post({ name: 'Bruna B', email: 'bruna@b.local', password: SENHA, companyProfile: { companyName: 'Empresa B', segment: 'Clínica' } }));
    assert.equal(r.status, 200, r.text);
    const st = (await b('/api/auth/status')).json;
    TB = st.atual.id;
    assert.equal(st.atual.nome, 'Empresa B');
    assert.equal(st.atual.papel, 'admin');
    assert.equal(st.user.dono, true);
    const rede = (await b('/api/rede')).json;
    UB = rede.unidadeAtual.id;
    assert.deepEqual(rede.empresas.map((e) => [e.nome, e.segmento, e.unidades.length]), [['Empresa B', 'Clínica', 1]]);
    TA = (await a('/api/auth/status')).json.atual.id;
    UA = (await a('/api/rede')).json.unidadeAtual.id;
    assert.equal((await banco.ler('SELECT tenant_id FROM rede_unidades WHERE id = $1', [UB]))[0].tenant_id, TB);
    const [v] = await banco.ler("SELECT role, status FROM tenant_users WHERE tenant_id = $1", [TB]);
    assert.deepEqual(v, { role: 'admin', status: 'ativo' });
    // O tenant novo já funciona: cargos prontos, cliente, pedido.
    assert.ok((await b('/api/rede/cargos')).json.cargos.length >= 4, 'cargos prontos');
    const c = await b('/api/contacts', post({ name: 'Cliente da B', phone: '5531911110000' }));
    assert.equal(c.status, 200, c.text);
    assert.equal((await b('/api/orders', post({ contact_id: c.json.id, customer_name: 'Cliente da B', item_name: 'x', total_amount: 5 }))).status, 200);
    assert.equal((await b('/api/bootstrap')).json.companyProfile.companyName, 'Empresa B');
    // Começa como uma instalação nova: os clientes de exemplo de sempre, mas em registros só dela.
    const [{ n }] = await banco.ler("SELECT COUNT(DISTINCT tenant_id) n FROM contacts WHERE id = 'cnt_demo1'");
    assert.equal(n, 2);
  });

  await caso('e-mail repetido não cria outra conta', async () => {
    assert.equal((await navegador()('/api/auth/cadastro', post({ name: 'Outra', email: 'bruna@b.local', password: SENHA, companyProfile: { companyName: 'X Y' } }))).status, 409);
  });

  await caso('pessoa sem organização recebe 403', async () => {
    // Conta que existe, mas não pertence a nenhum tenant.
    await banco.ler("INSERT INTO auth_users (id, name, email, role, password_hash, dono, ativo, created_at, updated_at) SELECT 'usr_solta', 'Solta', 'solta@x.local', 'admin', password_hash, 1, 1, created_at, updated_at FROM auth_users WHERE email = 'bruna@b.local'");
    const s = navegador();
    assert.equal((await s.entrar('solta@x.local')).status, 200);
    for (const rota of ['/api/contacts', '/api/bootstrap', '/api/rede', `/api/contacts?u=${UA}`, '/api/metrics/unified']) {
      const r = await s(rota);
      assert.equal(r.status, 403, `${rota}: ${r.status}`);
      assert.equal(r.json.code, 'SEM_TENANT');
    }
    assert.equal((await s('/api/contacts', { headers: { 'x-zapflow-unidade': UA, 'x-tenant-id': TA } })).status, 403);
    assert.equal((await s(`/api/auth/tenants/${TA}/ativar`, post({}))).status, 403, 'nem escolhendo a organização pelo id');
  });

  await caso('unidade ou tenant de outra organização: recusado ou ignorado', async () => {
    assert.equal((await b('/api/contacts', { headers: { 'x-zapflow-unidade': UA } })).status, 403);
    assert.equal((await b(`/api/contacts?u=${UA}`)).status, 403);
    assert.equal((await b('/api/rede/unidade-atual', post({ unidadeId: UA }))).status, 403);
    assert.equal((await b(`/api/auth/tenants/${TA}/ativar`, post({}))).status, 403);
    const forjado = await b('/api/contacts?tenant_id=' + TA, post({ name: 'Forjado', phone: '5531911110001', tenant_id: TA, tenantId: TA, unidade_id: UA }));
    assert.equal(forjado.status, 200);
    const [onde] = await banco.ler('SELECT tenant_id, unidade_id FROM contacts WHERE id = $1', [forjado.json.id]);
    assert.deepEqual(onde, { tenant_id: TB, unidade_id: UB }, 'o tenant_id do corpo não vale nada');
    assert.ok(!forjado.text.includes('tenant_id'), 'a coluna não sai na resposta');
    // Cookie de unidade da A no navegador da B: cai na unidade da B.
    const r = await fetch(`${base}/api/rede`, { headers: { Cookie: `${b.cookies()}; zapflow_unidade=${UA}` } });
    assert.equal((await r.json()).unidadeAtual.id, UB);
  });

  await caso('convite: conta de outra organização só entra depois de aceitar, e escolhe onde entrar', async () => {
    const cargo = (await a('/api/rede/cargos')).json.cargos.find((c) => c.nome === 'Atendente').id;
    const conv = await a('/api/rede/pessoas', post({ nome: 'Bruna', email: 'bruna@b.local', senha: 'OutraSenha999', acessos: [{ tipo: 'unidade', alvoId: UA, cargoId: cargo }] }));
    assert.equal(conv.status, 200, conv.text);
    assert.equal(conv.json.convidado, true);
    assert.equal((await b(`/api/auth/tenants/${TA}/ativar`, post({}))).status, 403, 'convite não aceito não abre');
    assert.deepEqual((await b('/api/auth/tenants')).json.convites, [{ id: TA, nome: 'Empresa A' }]);
    assert.equal((await b(`/api/auth/tenants/${TA}/aceitar`, post({}))).status, 200);
    assert.equal((await b('/api/rede')).json.unidadeAtual.id, UB, 'aceitar não troca a organização aberta');

    const outra = navegador();
    const login = await outra.entrar('bruna@b.local');
    assert.equal(login.status, 200, 'a senha continua a dela, não a digitada no convite');
    assert.equal(login.json.escolherTenant, true);
    const antes = await outra('/api/contacts');
    assert.deepEqual([antes.status, antes.json.code], [403, 'ESCOLHER_TENANT']);
    assert.equal((await outra(`/api/auth/tenants/${TA}/ativar`, post({}))).status, 200);
    const rede = (await outra('/api/rede')).json;
    assert.deepEqual([rede.unidadeAtual.id, rede.dono], [UA, false], 'na A ela é atendente, não dona');
    assert.equal((await outra('/api/rede/empresas', post({ nome: 'Invasora' }))).status, 403);
    assert.equal((await outra(`/api/auth/tenants/${TB}/ativar`, post({}))).status, 200);
    assert.equal((await outra('/api/rede')).json.dono, true, 'de volta à B, é dona');

    // A primeira sessão continua na B: a escolha é de cada sessão.
    assert.equal((await b('/api/rede')).json.unidadeAtual.id, UB);
    // Desativar na A não mexe na conta dela na B.
    const pessoa = (await a('/api/rede/pessoas')).json.pessoas.find((p) => p.email === 'bruna@b.local');
    await outra(`/api/auth/tenants/${TA}/ativar`, post({}));
    assert.equal((await a(`/api/rede/pessoas/${pessoa.id}/desativar`, post({}))).status, 200);
    assert.equal((await outra('/api/contacts')).status, 401, 'a sessão aberta na A caiu');
    assert.equal((await b('/api/contacts')).status, 200, 'a da B continua');
    assert.equal((await b(`/api/auth/tenants/${TA}/ativar`, post({}))).status, 403);
  });

  await caso('registro de acessos e pessoas: cada organização vê só o que é dela', async () => {
    assert.ok(!(await b('/api/auth/audit')).text.includes('admin@teste.local'));
    assert.ok(!(await b('/api/rede/pessoas')).text.includes('admin@teste.local'));
    assert.ok(!(await b('/api/rede/auditoria?limite=500')).text.includes('Admin Teste'));
  });

  await caso('webhook do WhatsApp entra na organização certa', async () => {
    const infoA = (await a('/api/whatsapp/webhook-info')).json;
    const infoB = (await b('/api/whatsapp/webhook-info')).json;
    assert.notEqual(infoA.token, infoB.token);
    assert.ok(infoB.path.includes(`u=${UB}`), 'a URL mostrada diz a unidade');
    const enviar = (u, token, phone) => fetch(`${base}/api/whatsapp/webhook?${u ? `u=${u}&` : ''}token=${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone, body: 'oi', pushName: 'Real', tenant_id: TA }) });
    assert.equal((await enviar(UB, infoB.token, '5566900000080')).status, 200);
    assert.deepEqual((await banco.ler("SELECT DISTINCT tenant_id FROM contacts WHERE phone = '5566900000080'")).map((x) => x.tenant_id), [TB]);
    assert.deepEqual((await banco.ler("SELECT DISTINCT m.tenant_id FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE c.phone = '5566900000080'")).map((x) => x.tenant_id), [TB]);
    assert.equal((await enviar(UA, infoB.token, '5566900000081')).status, 401, 'token da B não abre a A');
    assert.equal((await enviar('', infoB.token, '5566900000081')).status, 404, 'sem unidade: recusado');
    assert.equal((await enviar('uni_nao_existe', infoB.token, '5566900000081')).status, 404);
    assert.equal((await banco.ler("SELECT 1 FROM contacts WHERE phone = '5566900000081'")).length, 0);
  });

  await caso('conexão de WhatsApp pertence a uma organização só', async () => {
    const n = await b('/api/whatsapp/numeros', post({ nome: 'Vendas B', cor: '#16a34a', provedor: 'zapi', config: { instanceId: 'INST', token: 'segredo-zapi-b', clientToken: 'c' } }));
    assert.equal(n.status, 200, n.text);
    const id = n.json.numero.id;
    const linhas = await banco.ler('SELECT * FROM wa_numeros WHERE id = $1', [id]);
    assert.deepEqual(linhas.map((x) => [x.tenant_id, x.unidade_id]), [[TB, UB]]);
    assert.ok(!JSON.stringify(linhas).includes('segredo-zapi-b'), 'a credencial fica cifrada no banco');
    assert.ok(!(await a('/api/whatsapp/numeros')).text.includes(id));
    assert.equal((await a(`/api/whatsapp/numeros/${id}`, { method: 'PATCH', body: { nome: 'Roubado' } })).status, 404);
    await a(`/api/whatsapp/numeros/${id}`, { method: 'DELETE' });
    assert.equal((await banco.ler('SELECT nome FROM wa_numeros WHERE id = $1', [id]))[0].nome, 'Vendas B');
    await assert.rejects(banco.ler('UPDATE wa_numeros SET tenant_id = $1 WHERE id = $2', [TA, id]), /foreign key/, 'o banco recusa o número com tenant de um e unidade de outro');
  });

  await caso('exportação e backup trazem só a organização atual', async () => {
    const baixar = async (cliente, u) => fetch(`${base}/api/rede/unidades/${u}/exportar`, { headers: { Cookie: cliente.cookies() } });
    assert.equal((await baixar(b, UA)).status, 404, 'exportar a unidade da A: não existe para a B');
    const r = await baixar(b, UB);
    assert.equal(r.status, 200);
    const arq = path.join(tmp, 'b.sqlite');
    fs.writeFileSync(arq, Buffer.from(await r.arrayBuffer()));
    const d = new DatabaseSync(arq, { readOnly: true });
    const nomes = d.prepare('SELECT name FROM contacts').all().map((x) => x.name).sort();
    const daB = (await banco.ler('SELECT name FROM contacts WHERE tenant_id = $1', [TB])).map((x) => x.name).sort();
    assert.deepEqual(nomes, daB);
    assert.ok(nomes.includes('Forjado') && nomes.includes('Real'));
    assert.ok(!d.prepare('PRAGMA table_info(contacts)').all().some((c) => c.name === 'tenant_id'));
    assert.ok(!d.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('auth_users', 'tenants', 'rede_unidades')").get(), 'nada de login nem de rede no arquivo');
    d.close();
  });

  await caso('relatórios somam só a própria organização', async () => {
    await a('/api/orders', post({ customer_name: 'Grande', item_name: 'x', total_amount: 987654 }));
    for (const rota of ['/api/metrics/unified?days=365', '/api/bootstrap?days=365', '/api/rede/financeiro', '/api/consult/suggestions']) assert.ok(!(await b(rota)).text.includes('987654'), rota);
  });

  await caso('MCP e chaves de API valem só na unidade delas', async () => {
    const token = (await b('/api/mcp/info')).json.token;
    const mcp = (u) => fetch(`${base}/mcp${u ? `?u=${u}` : ''}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    assert.equal((await mcp(UB)).status, 200);
    assert.equal((await mcp(UA)).status, 401);
    assert.equal((await mcp('')).status, 404);
  });

  await caso('organização suspensa: ninguém entra e o webhook para', async () => {
    const { token } = (await b('/api/whatsapp/webhook-info')).json;
    await banco.ler("UPDATE tenants SET status = 'suspenso' WHERE id = $1", [TB]);
    assert.equal((await b('/api/contacts')).status, 403);
    assert.equal((await fetch(`${base}/api/whatsapp/webhook?u=${UB}&token=${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"phone":"5566900000099","body":"oi"}' })).status, 404);
    assert.equal((await a('/api/contacts')).status, 200);
    await banco.ler("UPDATE tenants SET status = 'ativo' WHERE id = $1", [TB]);
    assert.equal((await b('/api/contacts')).status, 200);
  });

  await caso('limite do plano (tenant_settings) vale só para a organização', async () => {
    await banco.ler(`INSERT INTO tenant_settings (tenant_id, key, value, updated_at) VALUES ($1, 'limites', '{"unidades":1}', '2026-01-01')`, [TB]);
    const eB = (await b('/api/rede')).json.empresas[0].id;
    const eA = (await a('/api/rede')).json.empresas[0].id;
    assert.equal((await b('/api/rede/unidades', post({ empresaId: eB, nome: 'Filial' }))).status, 402);
    assert.equal((await a('/api/rede/unidades', post({ empresaId: eA, nome: 'Filial' }))).status, 200);
  });

  console.log('✅ Cadastro, login, troca, convite, webhook, WhatsApp, exportação e MCP respeitam a organização.');
} finally {
  await banco.fechar();
  stop();
  fs.rmSync(tmp, { recursive: true, force: true });
}
