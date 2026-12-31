import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Building2, LogOut, Copy, PauseCircle, PlayCircle, Plus, Search, SlidersHorizontal, UsersRound, X } from 'lucide-react';
import { LogoFaluzap } from './MarcaFaluzap';
import { Kpi, KpiGrade, Painel } from './ui/Kit';
import { PlanosPlataforma, precoDoPlano, type Plano } from './PlanosPlataforma';
import { copyToClipboard } from '../lib/clipboard';

type Limites = { usuarios: number | null; unidades: number | null };
type Organizacao = {
  id: string;
  nome: string;
  situacao: 'ativo' | 'suspenso' | 'arquivado';
  padrao: boolean;
  criadaEm: string;
  admins: { nome: string; email: string; pendente: string | null }[];
  usuarios: number;
  unidades: number;
  ultimoAcesso: string | null;
  /** Preço e limites contratados, que podem ser diferentes dos do plano hoje. */
  plano: ({ id: string; nome: string; precoCentavos: number | null; mudou: boolean } & Limites) | null;
  limites: Limites;
  excecoes: Limites;
};
type Criada = { nome: string; email: string; senhaProvisoria: string | null; convite: boolean };
type Acao = { id: string; quem: string; acao: string; detalhe: string; em: string; organizacao: string | null };
type Dados = { organizacoes: Organizacao[]; planos: Plano[]; acoes: Acao[]; criada?: Criada };
const NOVA = { nome: '', adminNome: '', adminEmail: '', planoId: '' };

const SITUACAO = { ativo: 'Ativa', suspenso: 'Suspensa', arquivado: 'Arquivada' };
const dia = (d: string) => new Date(d).toLocaleDateString('pt-BR');
const diaHora = (d: string) => new Date(d).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const semAcento = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const uso = (n: number, max: number | null) => (max === null ? String(n) : `${n} de ${max}`);

async function pedir(caminho: string, metodo = 'GET', corpo?: unknown): Promise<Dados> {
  const r = await fetch(`/api/plataforma${caminho}`, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: metodo === 'GET' ? undefined : JSON.stringify(corpo ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Não foi possível concluir.');
  return { organizacoes: j.organizacoes || [], planos: j.planos || [], acoes: j.acoes || [], criada: j.criada };
}

/** Só para quem administra a plataforma: situação e limites de cada organização, sem os dados delas. */
export function OrganizacoesPlataforma({ onVoltar, onSair, onToast }: { onVoltar: () => void; onSair: () => void; onToast: (m: string) => void }) {
  const [dados, setDados] = useState<Dados | null>(null);
  const [erro, setErro] = useState('');
  const [busca, setBusca] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [aberta, setAberta] = useState<{ id: string; modo: 'limites' | 'suspender' } | null>(null);
  const [limites, setLimites] = useState({ planoId: '', usuarios: '', unidades: '', condicoesAtuais: false });
  const [aba, setAba] = useState<'organizacoes' | 'planos'>('organizacoes');
  const [nova, setNova] = useState<typeof NOVA | null>(null);
  const [criada, setCriada] = useState<Criada | null>(null);
  const [motivo, setMotivo] = useState('');

  const agir = useCallback(async (fn: () => Promise<Dados>, aviso?: string) => {
    setOcupado(true);
    setErro('');
    try {
      const d = await fn();
      setDados(d);
      setAberta(null);
      if (aviso) onToast(aviso);
      return d;
    } catch (e) {
      setErro((e as Error).message);
      return null;
    } finally {
      setOcupado(false);
    }
  }, [onToast]);

  useEffect(() => {
    agir(() => pedir('/organizacoes'));
    // Só na abertura: onToast muda a cada desenho do App.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const todas = dados?.organizacoes || [];
  const q = semAcento(busca.trim());
  const lista = todas.filter((o) => !q || semAcento(`${o.nome} ${o.admins.map((a) => `${a.nome} ${a.email}`).join(' ')}`).includes(q));
  const suspensas = todas.filter((o) => o.situacao === 'suspenso').length;

  const abrirLimites = (o: Organizacao) => {
    setLimites({ planoId: o.plano?.id || '', usuarios: o.excecoes.usuarios?.toString() || '', unidades: o.excecoes.unidades?.toString() || '', condicoesAtuais: false });
    setAberta({ id: o.id, modo: 'limites' });
  };

  async function criar(e: React.FormEvent) {
    e.preventDefault();
    const d = await agir(() => pedir('/organizacoes', 'POST', nova));
    if (!d?.criada) return;
    setNova(null);
    setCriada(d.criada);
  }
  const planos = dados?.planos || [];
  // Mantendo o plano, vale o contratado; trocando (ou atualizando), as condições de hoje.
  const contratado = todas.find((o) => o.id === aberta?.id)?.plano;
  const mantem = Boolean(contratado && contratado.id === limites.planoId);
  const planoHoje = planos.find((p) => p.id === limites.planoId);
  const planoEscolhido = mantem && !limites.condicoesAtuais ? contratado : planoHoje;
  const resumo = (p: { precoCentavos: number | null } & Limites) => `${precoDoPlano(p.precoCentavos)}, usuários: ${p.usuarios ?? 'sem limite'}, unidades: ${p.unidades ?? 'sem limite'}`;
  const doPlano = (r: 'usuarios' | 'unidades') => (planoEscolhido ? `Do plano: ${planoEscolhido[r] ?? 'sem limite'}` : 'Sem limite');
  const opcoes = (atual?: string, contratou?: { precoCentavos: number | null } | null) => (
    <>
      <option value="">Sem plano</option>
      {planos.filter((p) => p.ativo || p.id === atual).map((p) => (
        <option key={p.id} value={p.id}>{p.nome} · {precoDoPlano(p.id === atual && contratou ? contratou.precoCentavos : p.precoCentavos)}{p.ativo ? '' : ' (arquivado)'}</option>
      ))}
    </>
  );

  return (
    <div className="ct">
      <header className="ct-topo">
        <span className="ct-marca">
          <LogoFaluzap altura={30} />
        </span>
        <nav className="ct-pilulas" aria-label="Administração da plataforma">
          {([['organizacoes', 'Organizações'], ['planos', 'Planos']] as const).map(([id, rotulo]) => (
            <button key={id} type="button" className={aba === id ? 'is-on' : ''} aria-current={aba === id ? 'page' : undefined} onClick={() => { setAba(id); setErro(''); }}>
              {rotulo}
            </button>
          ))}
        </nav>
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
              <h1 id="plat-titulo">{aba === 'planos' ? 'Planos' : 'Organizações'}</h1>
              <p>{aba === 'planos' ? 'O que cada plano oferece. A cobrança é feita fora do sistema.' : 'Situação, plano e limites de cada organização da plataforma. Os dados delas não aparecem aqui.'}</p>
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
              <button type="button" className="pg-btn" onClick={() => agir(() => pedir('/organizacoes'))}>
                Tentar de novo
              </button>
            )}
            {dados && aba === 'planos' && (
              <PlanosPlataforma
                planos={planos}
                ocupado={ocupado}
                onErro={setErro}
                salvar={async (id, corpo) => Boolean(await agir(() => pedir(id ? `/planos/${id}` : '/planos', id ? 'PUT' : 'POST', corpo), 'Plano salvo.'))}
                arquivar={(p) => agir(() => pedir(`/planos/${p.id}/${p.ativo ? 'arquivar' : 'reativar'}`, 'POST'), `${p.nome} foi ${p.ativo ? 'arquivado' : 'reativado'}.`)}
              />
            )}
            {dados && aba === 'organizacoes' && (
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
                  <button type="button" className="pg-btn is-primario plat-nova" onClick={() => { setCriada(null); setNova(NOVA); }}>
                    <Plus size={14} aria-hidden /> Nova organização
                  </button>
                </div>
                {nova && (
                  <form className="pg-form" onSubmit={criar}>
                    <h3>Nova organização</h3>
                    <div className="plat-campos">
                      <label className="rede-campo">
                        <span>Nome da empresa</span>
                        <input className="input" required minLength={2} maxLength={120} value={nova.nome} onChange={(e) => setNova({ ...nova, nome: e.target.value })} autoFocus />
                      </label>
                      <label className="rede-campo">
                        <span>Plano</span>
                        <select className="input" value={nova.planoId} onChange={(e) => setNova({ ...nova, planoId: e.target.value })}>{opcoes()}</select>
                      </label>
                      <label className="rede-campo">
                        <span>Nome do administrador</span>
                        <input className="input" required minLength={2} maxLength={120} autoComplete="off" value={nova.adminNome} onChange={(e) => setNova({ ...nova, adminNome: e.target.value })} />
                      </label>
                      <label className="rede-campo">
                        <span>E-mail do administrador</span>
                        <input className="input" type="email" required maxLength={160} autoComplete="off" value={nova.adminEmail} onChange={(e) => setNova({ ...nova, adminEmail: e.target.value })} />
                      </label>
                    </div>
                    <small className="pg-mudo">Conta nova recebe uma senha provisória, mostrada aqui uma única vez. Se o e-mail já tiver conta, a pessoa recebe um convite e usa a senha que já tem.</small>
                    <div className="pg-form-acoes">
                      <button type="button" className="pg-btn" onClick={() => setNova(null)}>Cancelar</button>
                      <button type="submit" className="pg-btn is-primario" disabled={ocupado}>{ocupado ? 'Criando…' : 'Criar organização'}</button>
                    </div>
                  </form>
                )}
                {criada && (
                  <div className="pg-form" role="status">
                    <h3>{criada.nome} foi criada</h3>
                    {criada.senhaProvisoria ? (
                      <>
                        <span className="pg-mudo">Repasse estes dados ao administrador. A senha não aparece de novo, e a troca é obrigatória no primeiro acesso.</span>
                        <dl className="plat-acesso">
                          <dt>E-mail</dt>
                          <dd>{criada.email}</dd>
                          <dt>Senha provisória</dt>
                          <dd><code>{criada.senhaProvisoria}</code></dd>
                        </dl>
                      </>
                    ) : (
                      <span className="pg-mudo">{criada.email} já tem conta. O convite aparece quando a pessoa entrar com a senha que já usa. Avise-a, porque o sistema não envia e-mail.</span>
                    )}
                    <div className="pg-form-acoes">
                      {criada.senhaProvisoria && (
                        <button type="button" className="pg-btn" onClick={async () => onToast((await copyToClipboard(`E-mail: ${criada.email}\nSenha provisória: ${criada.senhaProvisoria}`)) ? 'Dados de acesso copiados.' : 'Não foi possível copiar.')}>
                          <Copy size={14} aria-hidden /> Copiar
                        </button>
                      )}
                      <button type="button" className="pg-btn is-primario" onClick={() => setCriada(null)}>Pronto</button>
                    </div>
                  </div>
                )}
                <div className="pg-tabela is-organizacoes" role="table" aria-label="Organizações">
                  <div className="pg-linha is-cabeca" role="row">
                    <span role="columnheader">Organização</span>
                    <span role="columnheader">Plano</span>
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
                            {o.admins[0]?.pendente && <small>{o.admins[0].pendente === 'convite' ? 'Convite ainda não aceito' : 'Aguardando o primeiro acesso'}</small>}
                          </span>
                        </span>
                        <span role="cell" data-rotulo="Plano" className="pg-modulos" title={o.plano ? `${o.plano.nome}: ${precoDoPlano(o.plano.precoCentavos)}` : undefined}>{o.plano?.nome || 'Sem plano'}{o.plano && <small className="plat-preco">{precoDoPlano(o.plano.precoCentavos)}</small>}</span>
                        <span role="cell" data-rotulo="Usuários">{uso(o.usuarios, o.limites.usuarios)}</span>
                        <span role="cell" data-rotulo="Unidades">{uso(o.unidades, o.limites.unidades)}</span>
                        <span role="cell" data-rotulo="Criada em">{dia(o.criadaEm)}</span>
                        <span role="cell" data-rotulo="Último acesso">{o.ultimoAcesso ? diaHora(o.ultimoAcesso) : 'Sem sessão aberta'}</span>
                        <span role="cell">
                          <span className={`pg-status ${o.situacao === 'ativo' ? 'is-ok' : ''}`}>{SITUACAO[o.situacao]}</span>
                        </span>
                        <span role="cell" className="pg-acoes">
                          <button type="button" className="pg-btn is-quieto" disabled={ocupado} onClick={() => abrirLimites(o)} aria-label={`Plano e limites de ${o.nome}`}>
                            <SlidersHorizontal size={14} aria-hidden /> Plano
                          </button>
                          {o.situacao === 'ativo' && !o.padrao && (
                            <button type="button" className="pg-btn is-quieto" disabled={ocupado} onClick={() => { setMotivo(''); setAberta({ id: o.id, modo: 'suspender' }); }} aria-label={`Suspender ${o.nome}`}>
                              <PauseCircle size={14} aria-hidden /> Suspender
                            </button>
                          )}
                          {o.situacao === 'suspenso' && (
                            <button type="button" className="pg-btn is-quieto" disabled={ocupado} onClick={() => agir(() => pedir(`/organizacoes/${o.id}/reativar`, 'POST'), `${o.nome} foi reativada.`)} aria-label={`Reativar ${o.nome}`}>
                              <PlayCircle size={14} aria-hidden /> Reativar
                            </button>
                          )}
                        </span>
                      </div>
                      {aberta?.id === o.id && aberta.modo === 'limites' && (
                        <form className="pg-linha-edicao" onSubmit={(e) => { e.preventDefault(); agir(() => pedir(`/organizacoes/${o.id}/limites`, 'PUT', limites), `Plano e limites de ${o.nome} salvos.`); }}>
                          <div className="plat-campos is-tres">
                            <label className="rede-campo">
                              <span>Plano</span>
                              <select className="input" value={limites.planoId} onChange={(e) => setLimites({ ...limites, planoId: e.target.value })} autoFocus>{opcoes(o.plano?.id, limites.condicoesAtuais ? null : o.plano)}</select>
                            </label>
                            <label className="rede-campo">
                              <span>Exceção: máximo de usuários</span>
                              <input className="input" type="number" min={1} max={100000} step={1} placeholder={doPlano('usuarios')} value={limites.usuarios} onChange={(e) => setLimites({ ...limites, usuarios: e.target.value })} />
                            </label>
                            <label className="rede-campo">
                              <span>Exceção: máximo de unidades</span>
                              <input className="input" type="number" min={1} max={100000} step={1} placeholder={doPlano('unidades')} value={limites.unidades} onChange={(e) => setLimites({ ...limites, unidades: e.target.value })} />
                            </label>
                          </div>
                          {mantem && contratado?.mudou && planoHoje && (
                            <label className="plat-atualizar">
                              <input type="checkbox" checked={limites.condicoesAtuais} onChange={(e) => setLimites({ ...limites, condicoesAtuais: e.target.checked })} />
                              <span>
                                Passar para as condições atuais do plano
                                <small>Contratado: {resumo(contratado)}. Hoje: {resumo(planoHoje)}.</small>
                              </span>
                            </label>
                          )}
                          <small className="pg-mudo">Vazio segue o plano. Preencha só para dar a esta organização um limite diferente. Um limite menor que o uso atual não remove ninguém, só impede novos.</small>
                          <div className="pg-form-acoes">
                            <button type="button" className="pg-btn" onClick={() => setAberta(null)}>Cancelar</button>
                            <button type="submit" className="pg-btn is-primario" disabled={ocupado}>Salvar</button>
                          </div>
                        </form>
                      )}
                      {aberta?.id === o.id && aberta.modo === 'suspender' && (
                        <form className="pg-linha-edicao" onSubmit={(e) => { e.preventDefault(); agir(() => pedir(`/organizacoes/${o.id}/suspender`, 'POST', { motivo }), `${o.nome} foi suspensa.`); }}>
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
