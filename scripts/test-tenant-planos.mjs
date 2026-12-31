// Planos e criação manual de organizações, com o cadastro público FECHADO.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrirBancoInteiro } from './lib/banco-inteiro.mjs';
import { startTestServer } from './lib/servidor-de-teste.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const { api: a, stop, novoCliente, urlDoBanco } = await startTestServer({ env: { ZAPFLOW_LIMITE_API: '100000', ZAPFLOW_CADASTRO_ABERTO: '' } });
const banco = await abrirBancoInteiro(urlDoBanco);
const O = '/api/plataforma/organizacoes';
const P = '/api/plataforma/planos';
const post = (body = {}) => ({ method: 'POST', body });
const put = (body = {}) => ({ method: 'PUT', body });
try {
  // ─── 1. Dono de organização não entra ─────────────────────────────────
  for (const [r, o] of [[O, post()], [P, post()], [`${P}/x`, put()], [`${P}/x/arquivar`, post()], [`${P}/x/reativar`, post()]]) {
    assert.equal((await a(r, o)).status, 404, r);
    assert.equal((await novoCliente()(r, o)).status, 401, r);
  }
  execFileSync(process.execPath, [path.join(AQUI, 'admin-plataforma.mjs'), 'admin@teste.local'], { env: { ...process.env, DATABASE_URL: urlDoBanco }, stdio: 'ignore' });

  // ─── 2. Planos ────────────────────────────────────────────────────────
  let r = await a(P, post({ nome: 'Básico', precoCentavos: 9990, usuarios: 2, unidades: 1 }));
  assert.equal(r.status, 200, r.text);
  const basico = r.json.planos[0];
  assert.deepEqual([basico.nome, basico.precoCentavos, basico.usuarios, basico.unidades, basico.ativo], ['Básico', 9990, 2, 1, true]);
  assert.equal((await a(P, post({ nome: 'BÁSICO' }))).status, 409, 'nome repetido');
  for (const ruim of [{ nome: 'x' }, { nome: 'Ruim', precoCentavos: -1 }, { nome: 'Ruim', precoCentavos: 1.5 }, { nome: 'Ruim', usuarios: 0 }]) assert.equal((await a(P, post(ruim))).status, 400, JSON.stringify(ruim));
  const pro = (await a(P, post({ nome: 'Pro', precoCentavos: 29900 }))).json.planos.find((p) => p.nome === 'Pro');
  assert.equal(pro.usuarios, null, 'vazio é sem limite');

  // ─── 3. Organização com conta nova: senha provisória ──────────────────
  for (const ruim of [{}, { nome: 'Loja' }, { nome: 'Loja', adminEmail: 'x' }, { nome: 'Loja', adminEmail: 'x@y.local' }]) assert.equal((await a(O, post(ruim))).status, 400);
  assert.equal((await a(O, post({ nome: 'Loja', adminNome: 'Lia', adminEmail: 'lia@loja.local', planoId: 'pln_x' }))).status, 404);
  assert.equal((await banco.ler('SELECT COUNT(*)::int n FROM tenants'))[0].n, 1, 'pedido recusado não deixa organização pela metade');
  r = await a(O, post({ nome: 'Loja', adminNome: 'Lia Loja', adminEmail: 'LIA@loja.local', planoId: basico.id }));
  assert.equal(r.status, 200, r.text);
  const { id: TL, senhaProvisoria } = r.json.criada;
  assert.match(senhaProvisoria, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  assert.ok(!(await a(O)).text.includes(senhaProvisoria), 'a senha só aparece uma vez');
  assert.ok(!JSON.stringify(await banco.ler('SELECT * FROM plataforma_auditoria')).includes(senhaProvisoria), 'nem no histórico');
  const org = (x, id = TL) => x.json.organizacoes.find((o) => o.id === id);
  assert.equal(org(r).plano.nome, 'Básico');
  assert.equal(org(r).admins[0].pendente, 'primeiro acesso');

  const lia = novoCliente();
  assert.equal((await lia.entrar('lia@loja.local', senhaProvisoria)).status, 200);
  assert.equal((await lia('/api/auth/status')).json.trocarSenha, true);
  for (const [rota, o] of [['/api/bootstrap'], ['/API/contacts'], ['/api/auth/tenants'], ['/api/auth/audit'], [`/api/auth/tenants/${TL}/ativar`, post()], ['/api/contacts', post({ name: 'x', phone: '5531900000009' })]]) {
    const x = await lia(rota, o);
    assert.equal(x.status, 403, rota);
    assert.equal(x.json.code, 'TROCAR_SENHA', rota);
  }
  const trocar = (atual, nova) => lia('/api/auth/change-password', post({ currentPassword: atual, newPassword: nova }));
  assert.equal((await trocar(senhaProvisoria, senhaProvisoria)).status, 400, 'a mesma senha não vale');
  assert.equal((await trocar('errada', 'MinhaSenha123')).status >= 400, true);
  assert.equal((await trocar(senhaProvisoria, 'MinhaSenha123')).status, 200);
  assert.equal((await lia('/api/bootstrap')).status, 200);
  assert.equal((await novoCliente().entrar('lia@loja.local', senhaProvisoria)).status, 401);
  assert.equal((await lia('/api/auth/status')).json.user.dono, true);
  assert.equal((await lia(O)).status, 404);
  assert.equal(org(await a(O)).admins[0].pendente, null);

  // ─── 4. Limites: plano, exceção e mudança do plano ────────────────────
  const rede = (await lia('/api/rede')).json;
  const cargoId = (await lia('/api/rede/cargos')).json.cargos[0].id;
  const unidade = (nome) => lia('/api/rede/unidades', post({ empresaId: rede.empresas[0].id, nome }));
  const pessoa = (n) => lia('/api/rede/pessoas', post({ nome: `Pessoa ${n}`, email: `p${n}@loja.local`, senha: 'SenhaForte123', acessos: [{ tipo: 'unidade', alvoId: rede.unidadeAtual.id, cargoId }] }));
  assert.equal((await unidade('Filial')).status, 402, 'plano: 1 unidade');
  assert.equal((await pessoa(1)).status, 200);
  assert.equal((await pessoa(2)).status, 402, 'plano: 2 usuários');
  r = await a(`${O}/${TL}/limites`, put({ usuarios: 3 }));
  assert.deepEqual([org(r).limites, org(r).excecoes, org(r).plano.nome], [{ usuarios: 3, unidades: 1 }, { usuarios: 3, unidades: null }, 'Básico'], 'sem planoId o plano fica');
  assert.equal((await pessoa(2)).status, 200, 'a exceção vale mais que o plano');
  // Editar o plano só vale para quem entrar depois.
  const antes = org(await a(O));
  assert.equal(antes.plano.mudou, false);
  r = await a(`${P}/${basico.id}`, put({ nome: 'Básico', precoCentavos: 14990, usuarios: 1, unidades: 2 }));
  assert.deepEqual(org(r), { ...antes, ultimoAcesso: org(r).ultimoAcesso, plano: { ...antes.plano, mudou: true } }, 'preço, limites e exceção de quem já está no plano não mudam');
  assert.equal(org(r).plano.precoCentavos, 9990);
  assert.equal((await unidade('Filial')).status, 402, 'o limite contratado (1) continua valendo');
  // Salvar a tela sem trocar de plano também não atualiza.
  r = await a(`${O}/${TL}/limites`, put({ planoId: basico.id, usuarios: 3 }));
  assert.deepEqual([org(r).limites.unidades, org(r).plano.precoCentavos], [1, 9990]);
  const nova = (await a(O, post({ nome: 'Entrou depois', adminNome: 'Nina', adminEmail: 'nina@x.local', planoId: basico.id })));
  assert.deepEqual([org(nova, nova.json.criada.id).limites, org(nova, nova.json.criada.id).plano.precoCentavos], [{ usuarios: 1, unidades: 2 }, 14990], 'quem entra depois pega o novo');
  // Só passa para as condições novas quando a plataforma manda, uma organização por vez.
  r = await a(`${O}/${TL}/limites`, put({ planoId: basico.id, usuarios: 3, condicoesAtuais: true }));
  assert.deepEqual([org(r).limites, org(r).plano.precoCentavos, org(r).plano.mudou], [{ usuarios: 3, unidades: 2 }, 14990, false]);
  assert.equal((await unidade('Filial')).status, 200);
  assert.equal((await unidade('Outra')).status, 402);
  assert.deepEqual(org(await a(`${O}/${TL}/limites`, put({ planoId: pro.id }))).limites, { usuarios: null, unidades: null });
  assert.equal((await unidade('Outra')).status, 200);
  assert.equal(org(await a(`${O}/${TL}/limites`, put({ planoId: '' }))).plano, null);

  // ─── 5. Arquivar: não é mais oferecido, quem está nele continua ───────
  await a(`${O}/${TL}/limites`, put({ planoId: basico.id }));
  r = await a(`${P}/${basico.id}/arquivar`, post());
  assert.equal(r.json.planos.find((p) => p.id === basico.id).ativo, false);
  assert.equal(org(r).limites.unidades, 2);
  assert.equal((await a(`${O}/${TL}/limites`, put({ planoId: basico.id, usuarios: 9 }))).status, 200, 'manter o plano atual');
  assert.equal((await a(O, post({ nome: 'Outra', adminNome: 'Oto', adminEmail: 'oto@x.local', planoId: basico.id }))).status, 409);
  assert.equal((await a(`${P}/${basico.id}/reativar`, post())).status, 200);

  // ─── 6. Quem já tem conta recebe convite e mantém a senha ─────────────
  r = await a(O, post({ nome: 'Segunda da Lia', adminEmail: 'lia@loja.local' }));
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.criada.convite, r.json.criada.senhaProvisoria], [true, null]);
  const T2 = r.json.criada.id;
  assert.equal(org(r, T2).admins[0].pendente, 'convite');
  assert.equal((await lia(`/api/auth/tenants/${T2}/ativar`, post())).status, 403, 'antes de aceitar não entra');
  assert.equal((await lia('/api/bootstrap')).status, 200, 'e a organização dela segue igual');
  assert.equal((await lia(`/api/auth/tenants/${T2}/aceitar`, post())).status, 200);
  assert.equal((await lia(`/api/auth/tenants/${T2}/ativar`, post())).status, 200);
  assert.equal((await lia('/api/auth/status')).json.user.dono, true);
  assert.equal((await lia('/api/rede')).json.empresas[0].nome, 'Segunda da Lia');
  assert.equal((await a(`/api/auth/tenants/${T2}/ativar`, post())).status, 403, 'quem criou não entra nela');

  // ─── 7. Público continua fechado ──────────────────────────────────────
  assert.equal((await novoCliente()('/api/auth/cadastro', post({ name: 'Zé Zé', email: 'z@z.local', password: 'SenhaForte123', companyProfile: { companyName: 'Z' } }))).status, 403);
  console.log('ok: planos e criação de organizações');
} finally {
  await banco.fechar();
  stop();
}
