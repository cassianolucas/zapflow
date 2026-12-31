import React, { useState } from 'react';
import { ArrowRight, Building2, Check, LogOut, X } from 'lucide-react';
import { LogoFaluzap } from './MarcaFaluzap';
import { abrirOrganizacao, responderConvite, useOrganizacoes } from '../lib/organizacoes';

/** Depois do login, para quem participa de mais de uma organização (ou ainda de nenhuma). */
export function EscolhaOrganizacao({ nome, abrirOrganizacoes, onSair }: { nome: string; abrirOrganizacoes?: () => void; onSair: () => void }) {
  const org = useOrganizacoes();
  const [ocupado, setOcupado] = useState('');
  const [erro, setErro] = useState('');

  async function fazer(id: string, acao: () => Promise<unknown>) {
    setOcupado(id);
    setErro('');
    try {
      await acao();
    } catch (e) {
      setErro((e as Error).message);
    }
    setOcupado('');
  }
  const aceitar = (id: string) => fazer(id, async () => {
    await responderConvite(id, true);
    await abrirOrganizacao(id);
  });
  const recusar = (id: string) => fazer(id, async () => org.setOrg(await responderConvite(id, false)));

  return (
    <div className="auth-gate">
      <div className="auth-dots" aria-hidden="true" />
      <div className="auth-card">
        <div className="auth-brand">
          <div>
            <LogoFaluzap altura={34} />
            <span>Acesso protegido</span>
          </div>
        </div>
        <div className="auth-form">
          <div className="auth-head">
            <h1>{org.tenants.length ? 'Em qual organização?' : `Oi, ${nome.split(' ')[0] || 'tudo bem'}`}</h1>
            <p>{org.tenants.length ? 'Você participa de mais de uma. Dá para trocar depois, no menu.' : org.convites.length ? 'Você recebeu um convite.' : org.suspensas.length ? `O acesso de ${org.suspensas.join(', ')} está suspenso. Fale com o suporte.` : org.carregado ? 'Sua conta ainda não participa de nenhuma organização. Peça um convite para quem administra a sua.' : 'Carregando…'}</p>
          </div>
          {erro && <div className="auth-error" role="alert">{erro}</div>}
          <ul className="org-lista">
            {org.tenants.map((t) => (
              <li key={t.id}>
                <button type="button" className="org-item" disabled={Boolean(ocupado)} onClick={() => fazer(t.id, () => abrirOrganizacao(t.id))}>
                  <Building2 size={16} aria-hidden="true" />
                  <span>{t.nome}</span>
                  <small>{ocupado === t.id ? 'abrindo…' : t.papel === 'admin' ? 'administra' : ''}</small>
                  <ArrowRight size={15} aria-hidden="true" />
                </button>
              </li>
            ))}
            {org.convites.map((t) => (
              <li key={t.id} className="org-item is-convite">
                <Building2 size={16} aria-hidden="true" />
                <span>
                  {t.nome} <small>convidou você</small>
                </span>
                <button type="button" className="btn" disabled={Boolean(ocupado)} onClick={() => recusar(t.id)}>
                  <X size={14} /> Recusar
                </button>
                <button type="button" className="btn btn-acao" disabled={Boolean(ocupado)} onClick={() => aceitar(t.id)}>
                  <Check size={14} /> Aceitar
                </button>
              </li>
            ))}
          </ul>
          {abrirOrganizacoes && (
            <button type="button" className="btn" onClick={abrirOrganizacoes}>
              <Building2 size={14} /> Organizações da plataforma
            </button>
          )}
          <button type="button" className="btn" onClick={onSair}>
            <LogOut size={14} /> Sair da conta
          </button>
        </div>
      </div>
    </div>
  );
}
