import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Building2, LogOut, PauseCircle, PlayCircle, Search, SlidersHorizontal, UsersRound, X } from 'lucide-react';
import { LogoFaluzap } from './MarcaFaluzap';
import { Kpi, KpiGrade, Painel } from './ui/Kit';

type Limites = { usuarios: number | null; unidades: number | null };
type Organizacao = {
  id: string;
  nome: string;
  situacao: 'ativo' | 'suspenso' | 'arquivado';
  padrao: boolean;
  criadaEm: string;
  admins: { nome: string; email: string }[];
  usuarios: number;
  unidades: number;
  ultimoAcesso: string | null;
  limites: Limites;
};
type Acao = { id: string; quem: string; acao: string; detalhe: string; em: string; organizacao: string | null };
type Dados = { organizacoes: Organizacao[]; acoes: Acao[] };

const SITUACAO = { ativo: 'Ativa', suspenso: 'Suspensa', arquivado: 'Arquivada' };
const dia = (d: string) => new Date(d).toLocaleDateString('pt-BR');
const diaHora = (d: string) => new Date(d).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const semAcento = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const uso = (n: number, max: number | null) => (max === null ? String(n) : `${n} de ${max}`);

async function pedir(caminho: string, metodo = 'GET', corpo?: unknown): Promise<Dados> {
  const r = await fetch(`/api/plataforma/organizacoes${caminho}`, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: metodo === 'GET' ? undefined : JSON.stringify(corpo ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Não foi possível concluir.');
  return { organizacoes: j.organizacoes || [], acoes: j.acoes || [] };
}

/** Só para quem administra a plataforma: situação e limites de cada organização, sem os dados delas. */
export function OrganizacoesPlataforma({ onVoltar, onSair, onToast }: { onVoltar: () => void; onSair: () => void; onToast: (m: string) => void }) {
  const [dados, setDados] = useState<Dados | null>(null);
  const [erro, setErro] = useState('');
  const [busca, setBusca] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [aberta, setAberta] = useState<{ id: string; modo: 'limites' | 'suspender' } | null>(null);
  const [limites, setLimites] = useState({ usuarios: '', unidades: '' });
  const [motivo, setMotivo] = useState('');

  const agir = useCallback(async (fn: () => Promise<Dados>, aviso?: string) => {
    setOcupado(true);
    setErro('');
    try {
      setDados(await fn());
      setAberta(null);
      if (aviso) onToast(aviso);
    } catch (e) {
      setErro((e as Error).message);
    }
    setOcupado(false);
  }, [onToast]);

  useEffect(() => {
    agir(() => pedir(''));
    // Só na abertura: onToast muda a cada desenho do App.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const todas = dados?.organizacoes || [];
  const q = semAcento(busca.trim());
  const lista = todas.filter((o) => !q || semAcento(`${o.nome} ${o.admins.map((a) => `${a.nome} ${a.email}`).join(' ')}`).includes(q));
  const suspensas = todas.filter((o) => o.situacao === 'suspenso').length;

  const abrirLimites = (o: Organizacao) => {
    setLimites({ usuarios: o.limites.usuarios?.toString() || '', unidades: o.limites.unidades?.toString() || '' });
    setAberta({ id: o.id, modo: 'limites' });
  };

  return (
    <div className="ct">
      <header className="ct-topo">
        <span className="ct-marca">
          <LogoFaluzap altura={30} />
        </span>
        <span />
        <span className="ct-topo-fim">
          <button type="button" className="pg-btn" onClick={onVoltar}>
            <ArrowLeft size={14} aria-hidden /> Voltar ao CRM
          </button>
          <button type="button" className="ct-redondo" onClick={onSair} aria-label="Sair" title="Sair">
            <LogOut size={16} aria-hidden />
          </button>
        </span>
      </header>
      <main className="ct-corpo">
        <section className="cp" aria-labelledby="plat-titulo">
          <header className="cp-cab">
            <div className="cp-tit">
              <h1 id="plat-titulo">Organizações</h1>
              <p>Situação e limites de cada organização da plataforma. Os dados delas não aparecem aqui.</p>
            </div>
          </header>
          <div className="pg-corpo">
            {erro && (
              <div className="pg-erro" role="alert">
                {erro}
                <button type="button" onClick={() => setErro('')} aria-label="Fechar aviso">
                  <X size={14} />
                </button>
              </div>
            )}
            {!dados && ocupado && <div className="pg-vazio">Carregando…</div>}
            {!dados && !ocupado && (
              <button type="button" className="pg-btn" onClick={() => agir(() => pedir(''))}>
                Tentar de novo
              </button>
            )}
            {dados && (
              <>
                <KpiGrade>
                  <Kpi icon={Building2} destaque rotulo="Organizações ativas" valor={todas.filter((o) => o.situacao === 'ativo').length} sub={`${todas.length} no total`} />
                  <Kpi icon={PauseCircle} tom={suspensas ? 'alerta' : 'neutro'} rotulo="Suspensas" valor={suspensas} />
                  <Kpi icon={UsersRound} rotulo="Usuários" valor={todas.reduce((n, o) => n + o.usuarios, 0)} sub="somando todas, com convites" />
                </KpiGrade>
                <div className="pg-barra">
                  <label className="pg-busca">
                    <Search size={14} aria-hidden />
                    <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar organização ou administrador" aria-label="Buscar organização" />
                  </label>
                </div>
                <div className="pg-tabela is-organizacoes" role="table" aria-label="Organizações">
                  <div className="pg-linha is-cabeca" role="row">
                    <span role="columnheader">Organização</span>
                    <span role="columnheader">Usuários</span>
                    <span role="columnheader">Unidades</span>
                    <span role="columnheader">Criada em</span>
                    <span role="columnheader">Último acesso</span>
                    <span role="columnheader">Situação</span>
                    <span role="columnheader" className="pg-sr">Ações</span>
                  </div>
                  {lista.map((o) => (
                    <React.Fragment key={o.id}>
                      <div className="pg-linha" role="row">
                        <span role="cell" className="pg-pessoa">
                          <span>
                            <strong title={o.nome}>{o.nome}</strong>
                            <small title={o.admins.map((a) => a.email).join(', ')}>{o.admins[0]?.email || 'Sem administrador'}{o.admins.length > 1 ? ` e mais ${o.admins.length - 1}` : ''}</small>
                          </span>
                        </span>
                        <span role="cell" data-rotulo="Usuários">{uso(o.usuarios, o.limites.usuarios)}</span>
                        <span role="cell" data-rotulo="Unidades">{uso(o.unidades, o.limites.unidades)}</span>
                        <span role="cell" data-rotulo="Criada em">{dia(o.criadaEm)}</span>
                        <span role="cell" data-rotulo="Último acesso">{o.ultimoAcesso ? diaHora(o.ultimoAcesso) : 'Sem sessão aberta'}</span>
                        <span role="cell">
                          <span className={`pg-status ${o.situacao === 'ativo' ? 'is-ok' : ''}`}>{SITUACAO[o.situacao]}</span>
                        </span>
                        <span role="cell" className="pg-acoes">
                          <button type="button" className="pg-btn is-quieto" disabled={ocupado} onClick={() => abrirLimites(o)} aria-label={`Limites de ${o.nome}`}>
                            <SlidersHorizontal size={14} aria-hidden /> Limites
                          </button>
                          {o.situacao === 'ativo' && !o.padrao && (
                            <button type="button" className="pg-btn is-quieto" disabled={ocupado} onClick={() => { setMotivo(''); setAberta({ id: o.id, modo: 'suspender' }); }} aria-label={`Suspender ${o.nome}`}>
                              <PauseCircle size={14} aria-hidden /> Suspender
                            </button>
                          )}
                          {o.situacao === 'suspenso' && (
                            <button type="button" className="pg-btn is-quieto" disabled={ocupado} onClick={() => agir(() => pedir(`/${o.id}/reativar`, 'POST'), `${o.nome} foi reativada.`)} aria-label={`Reativar ${o.nome}`}>
                              <PlayCircle size={14} aria-hidden /> Reativar
                            </button>
                          )}
                        </span>
                      </div>
                      {aberta?.id === o.id && aberta.modo === 'limites' && (
                        <form className="pg-linha-edicao" onSubmit={(e) => { e.preventDefault(); agir(() => pedir(`/${o.id}/limites`, 'PUT', limites), `Limites de ${o.nome} salvos.`); }}>
                          <div className="plat-campos">
                            <label className="rede-campo">
                              <span>Máximo de usuários</span>
                              <input className="input" type="number" min={1} max={100000} step={1} placeholder="Sem limite" value={limites.usuarios} onChange={(e) => setLimites({ ...limites, usuarios: e.target.value })} autoFocus />
                            </label>
                            <label className="rede-campo">
                              <span>Máximo de unidades</span>
                              <input className="input" type="number" min={1} max={100000} step={1} placeholder="Sem limite" value={limites.unidades} onChange={(e) => setLimites({ ...limites, unidades: e.target.value })} />
                            </label>
                          </div>
                          <small className="pg-mudo">Vazio é sem limite. Um limite menor que o uso atual não remove ninguém, só impede novos.</small>
                          <div className="pg-form-acoes">
                            <button type="button" className="pg-btn" onClick={() => setAberta(null)}>Cancelar</button>
                            <button type="submit" className="pg-btn is-primario" disabled={ocupado}>Salvar limites</button>
                          </div>
                        </form>
                      )}
                      {aberta?.id === o.id && aberta.modo === 'suspender' && (
                        <form className="pg-linha-edicao" onSubmit={(e) => { e.preventDefault(); agir(() => pedir(`/${o.id}/suspender`, 'POST', { motivo }), `${o.nome} foi suspensa.`); }}>
                          <strong>Suspender {o.nome}?</strong>
                          <span className="pg-mudo">Ninguém da organização entra, os webhooks param e o WhatsApp é desconectado. Mensagens recebidas nesse período podem não chegar ao CRM. Nenhum dado é apagado.</span>
                          <label className="rede-campo">
                            <span>Motivo (opcional, fica no histórico)</span>
                            <input className="input" maxLength={300} value={motivo} onChange={(e) => setMotivo(e.target.value)} autoFocus />
                          </label>
                          <div className="pg-form-acoes">
                            <button type="button" className="pg-btn" onClick={() => setAberta(null)}>Cancelar</button>
                            <button type="submit" className="pg-btn is-perigo" disabled={ocupado}>{ocupado ? 'Suspendendo…' : 'Suspender'}</button>
                          </div>
                        </form>
                      )}
                    </React.Fragment>
                  ))}
                  {!lista.length && <div className="pg-vazio">Nenhuma organização com esse nome.</div>}
                </div>
                {dados.acoes.length > 0 && (
                  <Painel titulo="Histórico" sub="O que foi feito na administração da plataforma">
                    <ul className="plat-historico">
                      {dados.acoes.map((a) => (
                        <li key={a.id}>
                          <time dateTime={a.em}>{diaHora(a.em)}</time>
                          <span>
                            <strong>{a.quem}</strong> {a.acao}{a.organizacao ? `: ${a.organizacao}` : ''}
                            {a.detalhe && <small>{a.detalhe}</small>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </Painel>
                )}
              </>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
