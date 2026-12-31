// Dá ou tira o papel de administrador da plataforma. Só aqui, no servidor: nenhuma tela concede.
//   npm run admin-plataforma                          lista
//   npm run admin-plataforma -- email@exemplo.com     dá o papel (a conta já precisa existir)
//   npm run admin-plataforma -- email@exemplo.com --remover
import { USA_POSTGRES } from '../server/banco.mjs';

if (!USA_POSTGRES) {
  console.error('A administração da plataforma só existe com PostgreSQL. Defina DATABASE_URL.');
  process.exit(1);
}
const { sistemaDb } = await import('../server/rede.mjs');
const { registrarAcao } = await import('../server/tenancy/plataforma.mjs');
const args = process.argv.slice(2);
const email = args.find((a) => !a.startsWith('--'))?.trim().toLowerCase();

if (email) {
  const u = sistemaDb.prepare('SELECT id, name FROM auth_users WHERE email = ?').get(email);
  if (!u) {
    console.error(`Não achei a conta ${email}. Ela precisa existir antes.`);
    process.exit(1);
  }
  const tirar = args.includes('--remover');
  const r = tirar
    ? sistemaDb.prepare('DELETE FROM plataforma_admins WHERE user_id = ?').run(u.id)
    : sistemaDb.prepare('INSERT INTO plataforma_admins (user_id, created_at) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING').run(u.id, new Date().toISOString());
  if (r.changes) registrarAcao(null, tirar ? 'tirou o papel de admin' : 'deu o papel de admin', null, email);
  console.log(r.changes ? `${email}: ${tirar ? 'não é mais' : 'agora é'} admin da plataforma.` : `${email}: nada mudou.`);
}
const todos = sistemaDb.prepare('SELECT u.email, u.name FROM plataforma_admins p JOIN auth_users u ON u.id = p.user_id ORDER BY p.created_at').all();
console.log(todos.length ? `Admins da plataforma:\n${todos.map((x) => `  ${x.email} (${x.name})`).join('\n')}` : 'Ainda não há admin da plataforma.');
process.exit(0);
