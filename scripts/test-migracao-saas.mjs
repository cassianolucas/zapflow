// Migração do SQLite para o PostgreSQL multi-tenant, de ponta a ponta: monta uma instalação antiga
// de verdade (arquivos), migra, sobe o servidor no PostgreSQL e confere que tudo continua lá.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { abrirBancoInteiro } from './lib/banco-inteiro.mjs';
import { startTestServer } from './lib/servidor-de-teste.mjs';

assert.ok(process.env.DATABASE_URL, 'este teste precisa do PostgreSQL (npm run test:pg)');
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrar-para-saas.mjs');
const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'zf-migra-'));
const naOrigem = { ZAPFLOW_TEST_MEMORY: '', ZAPFLOW_DATA_DIR: dados };
const migrar = (...args) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env, ...naOrigem }, encoding: 'utf8' });
  return { status: r.status, saida: r.stdout + r.stderr };
};
const digital = () => Object.fromEntries(['rede.sqlite', 'crm.sqlite'].map((f) => {
  const d = new DatabaseSync(path.join(dados, f), { readOnly: true });
  const h = crypto.createHash('sha256');
  for (const t of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'consult_fts%' ORDER BY name").all()) h.update(JSON.stringify(d.prepare(`SELECT * FROM "${t.name}"`).all()));
  d.close();
  return [f, h.digest('hex')];
}));

const banco = await abrirBancoInteiro(process.env.DATABASE_URL);
let servidor = null;
try {
  // ─── Uma instalação em SQLite, com duas unidades e uma equipe ─────────
  servidor = await startTestServer({ env: { ...naOrigem, DATABASE_URL: '' }, perfilDaEmpresa: { companyName: 'Padaria do Zé' } });
  let { api } = servidor;
  const rede = (await api('/api/rede')).json;
  const U1 = rede.unidadeAtual.id;
  const U2 = (await api('/api/rede/unidades', { method: 'POST', body: { empresaId: rede.empresaAtual.id, nome: 'Filial' } })).json.unidade.id;
  const cargo = (await api('/api/rede/cargos')).json.cargos.find((x) => x.nome === 'Atendente').id;
  const pessoa = (await api('/api/rede/pessoas', { method: 'POST', body: { nome: 'Ana', email: 'ana@t.local', senha: 'SenhaForte123', acessos: [{ tipo: 'unidade', alvoId: U2, cargoId: cargo }] } })).json.pessoa.id;
  const inativa = (await api('/api/rede/pessoas', { method: 'POST', body: { nome: 'Ina', email: 'ina@t.local', senha: 'SenhaForte123', acessos: [] } })).json.pessoa.id;
  assert.equal((await api(`/api/rede/pessoas/${inativa}/desativar`, { method: 'POST' })).status, 200);
  const cli = (await api('/api/contacts', { method: 'POST', body: { name: 'Cliente Ação', phone: '5531900000001' } })).json.id;
  await api('/api/orders', { method: 'POST', body: { contact_id: cli, customer_name: 'Cliente Ação', item_name: 'Pão', total_amount: 12.5 } });
  // O mesmo telefone na outra unidade: dois cadastros, como já era.
  await api('/api/contacts', { method: 'POST', headers: { 'x-zapflow-unidade': U2 }, body: { name: 'Cliente na Filial', phone: '5531900000001' } });
  await api('/api/whatsapp/numeros', { method: 'POST', body: { nome: 'Loja', cor: '#16a34a', provedor: 'zapi', config: { instanceId: 'I', token: 'segredo-antigo', clientToken: 'c' } } });
  const hist = (await api('/api/rede/auditoria?limite=500')).json.itens.length;
  servidor.stop();
  await new Promise((ok) => setTimeout(ok, 500));

  // ─── Órfão: para e explica; com quarentena, guarda ────────────────────
  const crm = new DatabaseSync(path.join(dados, 'crm.sqlite'));
  crm.exec('PRAGMA foreign_keys = OFF');
  crm.prepare("INSERT INTO messages (id, contact_id, sender, body, created_at) VALUES ('msg_orfa', 'cliente_apagado', 'client', 'perdida', '2026-01-01')").run();
  crm.close();
  const antes = digital();
  const parou = migrar();
  assert.equal(parou.status, 1, parou.saida);
  assert.match(parou.saida, /órfãos[\s\S]*messages aponta para contacts/);
  assert.equal((await banco.ler("SELECT COUNT(*) n FROM contacts WHERE name = 'Cliente Ação'"))[0].n, 0, 'nada entrou');

  const simulada = migrar('--orfaos=quarentena', '--simular');
  assert.equal(simulada.status, 0, simulada.saida);
  assert.equal((await banco.ler("SELECT COUNT(*) n FROM contacts WHERE name = 'Cliente Ação'"))[0].n, 0, 'simular não grava');

  const foi = migrar('--orfaos=quarentena');
  assert.equal(foi.status, 0, foi.saida);
  assert.deepEqual(digital(), antes, 'a origem não muda');
  const [q] = await banco.ler('SELECT tabela, linha_json, unidade_id FROM migracao_quarentena');
  assert.deepEqual([q.tabela, JSON.parse(q.linha_json).id, q.unidade_id], ['messages', 'msg_orfa', U1]);
  const backups = fs.readdirSync(path.join(dados, 'backups')).filter((x) => x.startsWith('antes-do-saas-'));
  assert.ok(backups.length >= 1);
  assert.ok(fs.existsSync(path.join(dados, 'backups', backups[0], 'crm.sqlite')));

  // ─── Contagem, tabela por tabela ──────────────────────────────────────
  const [{ id: T }] = await banco.ler('SELECT id FROM tenants WHERE padrao = 1');
  const conferir = async (arquivo, unidade, pular) => {
    const d = new DatabaseSync(path.join(dados, arquivo), { readOnly: true });
    let n = 0;
    for (const { name } of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().filter((x) => !pular.test(x.name))) {
      const la = (await banco.ler(`SELECT COUNT(*) n FROM "${name}" WHERE tenant_id = $1 ${unidade ? 'AND unidade_id = $2' : ''}`, unidade ? [T, unidade] : [T]))[0].n;
      const aqui = Number(d.prepare(`SELECT COUNT(*) n FROM "${name}"`).get().n) - (unidade === U1 && name === 'messages' ? 1 : 0);
      // Índice de busca (derivado): ao preparar a cópia o servidor indexa os clientes que faltavam.
      if (name === 'consult_embeddings') assert.ok(la >= aqui, `${arquivo}: ${name} ${la} < ${aqui}`);
      else assert.equal(la, aqui, `${arquivo}: ${name}`);
      n += 1;
    }
    d.close();
    return n;
  };
  const pularUnidade = /^(auth_|sqlite_|consult_fts)/;
  assert.ok((await conferir('crm.sqlite', U1, pularUnidade)) > 60);
  await conferir(path.join('unidades', fs.readdirSync(path.join(dados, 'unidades')).find((f) => f.includes(U2))), U2, pularUnidade);
  await conferir('rede.sqlite', null, /^(auth_|sqlite_|tenant)/);

  // Rodar de novo não duplica nada.
  const outra = migrar('--orfaos=quarentena');
  assert.equal(outra.status, 0);
  assert.match(outra.saida, /já foi migrada/);
  assert.equal((await banco.ler("SELECT COUNT(*) n FROM contacts WHERE name = 'Cliente Ação'"))[0].n, 1);

  // ─── O servidor no PostgreSQL, com os dados que vieram ────────────────
  servidor = await startTestServer({ env: { ...naOrigem, DATABASE_URL: process.env.DATABASE_URL } });
  ({ api } = servidor); // startTestServer entra com o mesmo e-mail e senha de antes
  const st = (await api('/api/auth/status')).json;
  assert.deepEqual([st.authenticated, st.atual?.id, st.atual?.nome, st.user.dono], [true, T, 'Padaria do Zé', true]);
  assert.ok((await api('/api/contacts')).json.some((x) => x.id === cli && x.name === 'Cliente Ação'));
  assert.ok((await api('/api/contacts', { headers: { 'x-zapflow-unidade': U2 } })).json.some((x) => x.name === 'Cliente na Filial'));
  assert.equal((await api('/api/rede/auditoria/verificar')).json.integra, true, 'a corrente da auditoria continua inteira, com registros novos');
  assert.ok((await api('/api/rede/auditoria?limite=500')).json.itens.length > hist);
  const ana = servidor.novoCliente();
  assert.equal((await ana.entrar('ana@t.local', 'SenhaForte123')).status, 200);
  assert.equal((await ana('/api/rede')).json.unidadeAtual.id, U2);
  assert.equal((await servidor.novoCliente().entrar('ina@t.local', 'SenhaForte123')).status, 401, 'quem estava desativada continua fora');
  assert.equal((await banco.ler("SELECT COUNT(*) n FROM rede_acessos WHERE user_id = $1 AND tenant_id = $2", [pessoa, T]))[0].n, 1);
  // Depois de migrar, o banco já está em uso: outra origem não entra por cima.
  console.log('✅ Migração: backup, simulação, órfãos em quarentena, contagens iguais, repetível, e o servidor sobe no PostgreSQL com as mesmas pessoas e dados.');
} finally {
  servidor?.stop();
  await banco.fechar();
  await new Promise((ok) => setTimeout(ok, 500));
  try {
    fs.rmSync(dados, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (err) {
    console.warn(`Pasta temporária não apagada: ${dados} (${err.code})`); // sem esconder a falha do teste
  }
}
