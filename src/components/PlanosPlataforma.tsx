import React, { useState } from 'react';
import { Archive, ArchiveRestore, Pencil, Plus } from 'lucide-react';

export type Plano = { id: string; nome: string; precoCentavos: number | null; usuarios: number | null; unidades: number | null; ativo: boolean; organizacoes: number };
type Rascunho = { id: string | null; nome: string; preco: string; usuarios: string; unidades: string };

export const precoDoPlano = (c: number | null) => (c === null ? 'Sem preço' : `${(c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}/mês`);

/** "1.299,90", "1299.90" ou "99" em centavos. Vazio é nulo; NaN quando não dá para entender. */
function centavos(texto: string): number | null {
  const t = texto.replace(/R\$|\s/g, '');
  if (!t) return null;
  const s = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t;
  return /^\d+(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : NaN;
}

/** Planos da plataforma: nome, preço (só informativo) e limites. */
export function PlanosPlataforma({ planos, ocupado, salvar, arquivar, onErro }: {
  planos: Plano[];
  ocupado: boolean;
  salvar: (id: string | null, corpo: unknown) => Promise<boolean>;
  arquivar: (p: Plano) => void;
  onErro: (m: string) => void;
}) {
  const [r, setR] = useState<Rascunho | null>(null);
  const editado = r?.id ? planos.find((p) => p.id === r.id) : null;

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    if (!r) return;
    const precoCentavos = centavos(r.preco);
    if (Number.isNaN(precoCentavos)) return onErro('Preço inválido. Use, por exemplo, 99,90.');
    if (await salvar(r.id, { nome: r.nome, precoCentavos, usuarios: r.usuarios, unidades: r.unidades })) setR(null);
  }

  const formulario = r && (
    <form className={r.id ? 'pg-linha-edicao' : 'pg-form'} onSubmit={enviar}>
      <strong>{r.id ? `Editar ${editado?.nome}` : 'Novo plano'}</strong>
      <div className="plat-campos">
        <label className="rede-campo">
          <span>Nome</span>
          <input className="input" required minLength={2} maxLength={60} placeholder="Ex.: Básico" value={r.nome} onChange={(e) => setR({ ...r, nome: e.target.value })} autoFocus />
        </label>
        <label className="rede-campo">
          <span>Preço por mês (R$)</span>
          <input className="input" inputMode="decimal" placeholder="Ex.: 99,90" value={r.preco} onChange={(e) => setR({ ...r, preco: e.target.value })} />
        </label>
        <label className="rede-campo">
          <span>Máximo de usuários</span>
          <input className="input" type="number" min={1} max={100000} placeholder="Sem limite" value={r.usuarios} onChange={(e) => setR({ ...r, usuarios: e.target.value })} />
        </label>
        <label className="rede-campo">
          <span>Máximo de unidades</span>
          <input className="input" type="number" min={1} max={100000} placeholder="Sem limite" value={r.unidades} onChange={(e) => setR({ ...r, unidades: e.target.value })} />
        </label>
      </div>
      <small className="pg-mudo">
        O preço é só informativo: o sistema não cobra.
        {editado && editado.organizacoes > 0 && ` ${editado.organizacoes === 1 ? 'A organização que já está neste plano mantém' : `As ${editado.organizacoes} organizações que já estão neste plano mantêm`} o preço e os limites contratados. A mudança vale só para quem entrar depois.`}
      </small>
      <div className="pg-form-acoes">
        <button type="button" className="pg-btn" onClick={() => setR(null)}>Cancelar</button>
        <button type="submit" className="pg-btn is-primario" disabled={ocupado}>Salvar plano</button>
      </div>
    </form>
  );

  return (
    <>
      <div className="pg-barra">
        <span className="pg-conta">{planos.filter((p) => p.ativo).length} em oferta</span>
        <button type="button" className="pg-btn is-primario" onClick={() => setR({ id: null, nome: '', preco: '', usuarios: '', unidades: '' })}>
          <Plus size={14} aria-hidden /> Novo plano
        </button>
      </div>
      {r && !r.id && formulario}
      <div className="pg-tabela is-planos" role="table" aria-label="Planos">
        <div className="pg-linha is-cabeca" role="row">
          <span role="columnheader">Plano</span>
          <span role="columnheader">Preço</span>
          <span role="columnheader">Usuários</span>
          <span role="columnheader">Unidades</span>
          <span role="columnheader">Organizações</span>
          <span role="columnheader" className="pg-sr">Ações</span>
        </div>
        {planos.map((p) => (
          <React.Fragment key={p.id}>
            <div className={`pg-linha ${p.ativo ? '' : 'is-apagada'}`} role="row">
              <span role="cell" className="pg-unidade">
                <strong>{p.nome}</strong>
                {!p.ativo && <span className="pg-etiqueta">Arquivado</span>}
              </span>
              <span role="cell" data-rotulo="Preço">{precoDoPlano(p.precoCentavos)}</span>
              <span role="cell" data-rotulo="Usuários">{p.usuarios ?? 'Sem limite'}</span>
              <span role="cell" data-rotulo="Unidades">{p.unidades ?? 'Sem limite'}</span>
              <span role="cell" data-rotulo="Organizações">{p.organizacoes}</span>
              <span role="cell" className="pg-acoes">
                <button type="button" className="pg-btn is-quieto" disabled={ocupado} aria-label={`Editar ${p.nome}`} onClick={() => setR({ id: p.id, nome: p.nome, preco: p.precoCentavos === null ? '' : (p.precoCentavos / 100).toFixed(2).replace('.', ','), usuarios: p.usuarios?.toString() || '', unidades: p.unidades?.toString() || '' })}>
                  <Pencil size={14} aria-hidden /> Editar
                </button>
                <button type="button" className="pg-btn is-quieto" disabled={ocupado} aria-label={`${p.ativo ? 'Arquivar' : 'Reativar'} ${p.nome}`} title={p.ativo ? 'Sai da lista de escolha. Quem já está nele continua.' : undefined} onClick={() => arquivar(p)}>
                  {p.ativo ? <Archive size={14} aria-hidden /> : <ArchiveRestore size={14} aria-hidden />} {p.ativo ? 'Arquivar' : 'Reativar'}
                </button>
              </span>
            </div>
            {r?.id === p.id && formulario}
          </React.Fragment>
        ))}
        {!planos.length && <div className="pg-vazio">Nenhum plano ainda. Sem plano, a organização não tem limite.</div>}
      </div>
    </>
  );
}
