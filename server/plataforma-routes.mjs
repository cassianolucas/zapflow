// Rotas da administração da plataforma. Ver tenancy/plataforma.mjs.
import { AsyncResource } from 'node:async_hooks';
import { exigirPlataforma } from './auth-security.mjs';
import { definirLimites, listarAcoes, listarOrganizacoes, mudarSituacao } from './tenancy/plataforma.mjs';
import { pararUnidade, retomarNumerosDaUnidade } from './wa-numeros.mjs';

// O pedido de quem administra pode estar no contexto da organização dele: ligar e desligar aparelho de outra é fora dele.
const semContexto = new AsyncResource('zapflow-plataforma');
const foraDoPedido = (fn) => semContexto.runInAsyncScope(fn);

export function registerPlataformaRoutes(app) {
  app.use('/api/plataforma', exigirPlataforma);

  const responder = async (res, fn) => {
    try {
      await fn();
      res.json({ ok: true, organizacoes: listarOrganizacoes(), acoes: listarAcoes() });
    } catch (err) {
      const esperado = err.status && err.status < 500;
      if (!esperado) console.error('[plataforma]', err?.message || err);
      res.status(err.status || 500).json({ error: esperado ? err.message : 'Não foi possível concluir.', code: err.code });
    }
  };

  app.get('/api/plataforma/organizacoes', (_req, res) => responder(res, () => {}));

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
