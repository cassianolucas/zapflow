# Faluzap CRM como SaaS multi-tenant

Um PostgreSQL, um schema (`public`), várias organizações. Cada linha de negócio leva `tenant_id`.
Sem `DATABASE_URL`, o sistema continua como sempre: SQLite, uma organização, para uso local e desenvolvimento.

## Quem é quem

| Relação | Onde fica |
| --- | --- |
| organização (tenant) → pessoas | `tenant_users` (`role`: `admin` ou `membro`; `status`: `ativo`, `inativo` ou `convidado`) |
| organização → empresas | `rede_empresas` |
| empresa → unidades | `rede_unidades` |
| unidade → pessoas, com cargo e permissões | `rede_acessos` + `rede_cargos` |

`tenant_id` diz de quem é o dado. `unidade_id` diz em qual loja ele está. Uma organização tem várias empresas e unidades. Uma pessoa pode participar de várias organizações, com papel diferente em cada uma.

## Como o isolamento funciona

São duas barreiras independentes: se uma falhar, a outra segura.

1. **Aplicação.** Todo SQL passa por `server/tenancy/escopo.mjs`, que acrescenta `tenant_id` (e `unidade_id`) em cada tabela de cada `SELECT`, `INSERT`, `UPDATE` e `DELETE`. O código das rotas não escreve esse filtro, então não há como esquecê-lo. SQL que o tradutor não entende é recusado, não passa direto.
2. **PostgreSQL.** RLS ligado e forçado em todas as tabelas. Mesmo um SQL sem filtro só enxerga a organização da conexão.

Além disso, chaves primárias, únicas e estrangeiras começam por `tenant_id`: uma linha não consegue apontar para um registro de outra organização.

O `tenant_id` vem da sessão conferida em `tenant_users`. Se vier no corpo, na URL ou em cabeçalho, é ignorado. Rotas sem login (webhook, pixel, link rastreado, MCP) descobrem a organização pela unidade do endereço (`?u=`), mais o token quando a rota exige um.

Helpers para código novo, em `server/tenancy/contexto.mjs`:

| Helper | Uso |
| --- | --- |
| `getTenantContext()` | `{ tenantId, userId, empresaId, unidadeId, permissoes }` |
| `requireTenant()` | o mesmo, ou erro 403 |
| `withTenantQuery(fn, { rede })` | roda com o banco já no escopo |
| `assertTenantAccess({ unidadeId })` | 404 se for de outra organização |
| `tenantWhere(alias)` | filtro para consultas de `sistemaDb`, a única conexão sem escopo automático |

**Tabela nova:** crie com `CREATE TABLE IF NOT EXISTS` no módulo, como as outras. As colunas de escopo, as chaves e o RLS entram sozinhos. `npm run test:pg` confere.

**Job novo:** percorra `idsDasUnidadesAtivas()` e rode cada volta dentro de `naUnidade(id, …)`. Fora disso, o banco responde erro em vez de escolher uma organização.

## Subir em produção

O usuário do banco **não pode** ser superusuário nem ter `BYPASSRLS`: o PostgreSQL ignora o RLS para eles, e o servidor se recusa a subir. Como administrador do PostgreSQL:

```sql
CREATE ROLE faluzap LOGIN PASSWORD 'troque-esta-senha' NOSUPERUSER NOBYPASSRLS;
CREATE DATABASE faluzap OWNER faluzap;
```

Depois:

```bash
DATABASE_URL=postgres://faluzap:senha@host:5432/faluzap npm start
```

| Variável | Para quê |
| --- | --- |
| `DATABASE_URL` | Liga o modo multi-tenant. |
| `ZAPFLOW_CADASTRO_ABERTO=1` | Deixa uma empresa nova criar a própria conta pela tela de login. Fechado por padrão. |
| `ZAPFLOW_UNIDADE_PUBLICA` | Unidade que recebe endereços públicos antigos, sem `?u=`. Um id, ou `principal`. |
| `ZAPFLOW_PG_CONEXOES` | Máximo de conexões abertas (padrão 40). Uma por unidade em uso. |
| `ZAPFLOW_DATA_DIR` | Pasta de mídia, chaves e sessões do WhatsApp (padrão `data/`). |
| `ZAPFLOW_SO_ESQUEMA=1` | Cria o que falta no banco e sai. Útil no deploy. |
| `ZAPFLOW_PERMITIR_SEM_RLS=1` | Aceita um usuário que ignora o RLS. Não use em produção. |

A pasta de dados continua necessária: guarda mídia, sessões do WhatsApp e a chave que cifra as credenciais. **Sem a chave (`.secret.key`), as credenciais no banco não abrem.** Faça backup dos dois.

### Administrar organizações e planos

Quem administra a plataforma faz isso na página **Organizações** (Meu perfil → Organizações da plataforma). O papel é separado do de administrador de uma organização, e só o servidor o concede. A conta precisa existir antes:

```bash
npm run admin-plataforma -- pessoa@exemplo.com             # dá o papel
npm run admin-plataforma -- pessoa@exemplo.com --remover   # tira
npm run admin-plataforma                                   # lista
```

A página mostra nome, e-mail dos administradores, contagens, situação e limites. Não mostra dado de cliente, e o papel não abre organização de ninguém. Tudo o que é feito ali fica em `plataforma_auditoria`.

- **Nova organização** funciona com o cadastro público fechado. Conta nova recebe uma senha provisória, mostrada uma única vez e nunca gravada em texto; até trocá-la, a pessoa não acessa mais nada. Se a senha se perder antes disso, use `scripts/redefinir-senha.mjs`. Quem já tem conta recebe um convite e mantém a própria senha. O sistema não envia e-mail.
- **Planos** têm nome, preço (só informativo, não há cobrança) e limites. Cada organização guarda o preço e os limites de quando entrou (`tenants.plano_contratado`): editar o plano só vale para quem entrar depois. Para passar uma organização às condições novas, marque isso em **Plano**, na linha dela. Arquivar tira da lista de escolha, sem afetar quem já o usa. Organização criada pelo cadastro público nasce sem plano, ou seja, sem limite.
- **Suspender** barra login, API e webhooks e desconecta o WhatsApp por QR na hora. Reativar religa sozinho os números que tinham sessão salva. A organização da instalação (`padrao = 1`) não pode ser suspensa. Mudar `tenants.status` direto no banco não desconecta o WhatsApp até o servidor reiniciar: use a página.
- **Exceções** ao plano, para uma organização só, ficam em `tenant_settings`, chave `limites`, por exemplo `{"usuarios": 10, "unidades": 3}`. Passou do limite, a API responde 402.

## Migrar uma instalação em SQLite

Tudo o que existe vira uma organização, a padrão. As pessoas entram com a mesma senha.

1. Abra a instalação uma vez com esta versão, ainda sem `DATABASE_URL`, e **pare o servidor**.
2. Crie um banco PostgreSQL novo, como acima.
3. Ensaie. Faz tudo e desfaz no final; só o esquema vazio fica criado:
   ```bash
   DATABASE_URL=postgres://… npm run migrar-para-saas -- --simular
   ```
4. Migre:
   ```bash
   DATABASE_URL=postgres://… npm run migrar-para-saas
   ```
5. Suba com `DATABASE_URL`, na mesma pasta de dados. Se havia pixel, link ou webhook com endereço antigo, use também `ZAPFLOW_UNIDADE_PUBLICA=principal`.

O que o script faz:

- **Backup** em `data/backups/antes-do-saas-<data>`, com conferência de integridade. Os originais não são alterados: o trabalho é numa cópia.
- **Tabela ou coluna sem lugar no destino:** para e diz qual é.
- **Órfãos** (linha que aponta para registro que não existe): para e lista. Com `--orfaos=quarentena`, guarda a linha inteira em `migracao_quarentena` e segue.
- **Importa numa transação só.** Confere a contagem de cada tabela e, no fim, todas as chaves estrangeiras. Qualquer erro desfaz tudo.
- **Rodar de novo** não duplica: ele vê que já migrou e sai. Num banco já usado por outra conta, ele se recusa.

Mudam no caminho: texto vazio em coluna de número vira nulo ou zero, e o caractere nulo sai dos textos. O script informa quantos. As sessões abertas não são levadas: todos entram de novo.

**Voltar atrás:** pare o servidor e suba sem `DATABASE_URL`. O SQLite está como antes. O que foi cadastrado depois, no PostgreSQL, não volta para ele.

## Testes

```bash
npm test            # SQLite
npm run test:pg     # a mesma suíte no PostgreSQL, mais os testes de isolamento
```

O `test:pg` sobe um PostgreSQL próprio. Para usar outro, defina `ZAPFLOW_PG_TESTE` com um usuário administrador de um servidor **de teste**.

| Exigência | Teste |
| --- | --- |
| Não ler, alterar nem apagar o que é de outra; ids iguais; busca, IA, memória, documentos, relatórios | `test-tenant-varredura` (chama todas as rotas como outra organização) e `test-tenant-banco` |
| 403 sem organização; exportação; webhook; WhatsApp; `tenant_id` falso; cadastro; convite; troca | `test-tenant-acesso` |
| Jobs; RLS; chaves; `tenant_id` obrigatório; helpers | `test-tenant-banco` |
| Admin da plataforma: quem entra, o que vê, suspensão e limites | `test-tenant-plataforma` |
| Planos, exceções, organização nova e senha provisória | `test-tenant-planos` |
| Todo SQL do servidor aceito e com escopo | `test-tenant-sql` |
| Migração de ponta a ponta | `test-migracao-saas` |

## Limites e riscos conhecidos

- **Uma consulta lenta atrasa todo mundo.** O código é síncrono, como no SQLite: o servidor espera cada resposta do PostgreSQL. Serve para começar; com muitas organizações ativas, o próximo passo é tornar as rotas assíncronas.
- **Depois de carga em massa, rode `ANALYZE`.** Sem estatísticas o PostgreSQL pode levar dezenas de segundos numa consulta. O script de migração já faz isso.
- **Uma instância só.** Limites de tentativa, caches e processos do WhatsApp ficam na memória. Não suba duas cópias no mesmo banco.
- **Conexão direta com o PostgreSQL.** PgBouncer em modo `transaction` não serve: a organização fica gravada na conexão.
- **Uma chave cifra as credenciais de todas as organizações.**
- **Busca por texto** usa `LIKE` no PostgreSQL. O índice FTS5 é só do SQLite.
- **Quem descobre que um e-mail já tem conta:** o cadastro aberto responde 409. Há limite de tentativas por IP.
