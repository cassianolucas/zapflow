// Rotas da administração da plataforma. Ver tenancy/plataforma.mjs.
import { AsyncResource } from 'node:async_hooks';
import { exigirPlataforma, gravarPerfilInicial, hashPassword } from './auth-security.mjs';
import { naUnidade } from './db.mjs';
import { arquivarPlano, criarOrganizacaoPelaPlataforma, criarPlano, definirLimites, editarPlano, listarAcoes, listarOrganizacoes, listarPlanos, mudarSituacao } from './tenancy/plataforma.mjs';
import { pararUnidade, retomarNumerosDaUnidade } from './wa-numeros.mjs';

// O pedido de quem administra pode estar no contexto da organização dele: ligar e desligar aparelho de outra é fora dele.
const semContexto = new AsyncResource('zapflow-plataforma');
const foraDoPedido = (fn) => semContexto.runInAsyncScope(fn);

export function registerPlataformaRoutes(app) {
  app.use('/api/plataforma', exigirPlataforma);

  const responder = async (res, fn) => {
    try {
      const extra = await fn();
      res.set('Cache-Control', 'no-store'); // pode levar a senha provisória
      res.json({ ok: true, organizacoes: listarOrganizacoes(), planos: listarPlanos(), acoes: listarAcoes(), ...extra });
    } catch (err) {
      const esperado = err.status && err.status < 500;
      if (!esperado) console.error('[plataforma]', err?.message || err);
      res.status(err.status || 500).json({ error: esperado ? err.message : 'Não foi possível concluir.', code: err.code });
    }
  };

  app.get('/api/plataforma/organizacoes', (_req, res) => responder(res, () => {}));

  app.post('/api/plataforma/organizacoes', (req, res) =>
    responder(res, () => ({
      criada: foraDoPedido(() =>
        criarOrganizacaoPelaPlataforma(req.authUser, req.body, { hash: hashPassword, preparar: (unidadeId, perfil) => naUnidade(unidadeId, () => gravarPerfilInicial(perfil)) })
      ),
    }))
  );

  app.post('/api/plataforma/planos', (req, res) => responder(res, () => criarPlano(req.authUser, req.body)));
  app.put('/api/plataforma/planos/:id', (req, res) => responder(res, () => editarPlano(req.authUser, req.params.id, req.body)));
  app.post('/api/plataforma/planos/:id/arquivar', (req, res) => responder(res, () => arquivarPlano(req.authUser, req.params.id, true)));
  app.post('/api/plataforma/planos/:id/reativar', (req, res) => responder(res, () => arquivarPlano(req.authUser, req.params.id, false)));

  app.put('/api/plataforma/organizacoes/:id/limites', (req, res) => responder(res, () => definirLimites(req.authUser, req.params.id, req.body)));

  app.post('/api/plataforma/organizacoes/:id/suspender', (req, res) =>
    responder(res, async () => {
      // Primeiro a situação (nada novo conecta), depois os aparelhos que já estavam ligados.
      const unidades = mudarSituacao(req.authUser, req.params.id, 'suspenso', String(req.body?.motivo || '').trim());
      await Promise.all(unidades.map((u) => pararUnidade(u)));
    })
  );

  app.post('/api/plataforma/organizacoes/:id/reativar', (req, res) =>
    responder(res, () => {
      for (const u of mudarSituacao(req.authUser, req.params.id, 'ativo')) {
        try {
          foraDoPedido(() => retomarNumerosDaUnidade(u));
        } catch (err) {
          console.error('[plataforma] WhatsApp não religou na unidade', u, err?.message || err);
        }
      }
    })
  );
}
