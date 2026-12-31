import React, { useState } from 'react';
import { KeyRound, LogOut } from 'lucide-react';
import { LogoFaluzap } from './MarcaFaluzap';

/** Primeiro acesso com senha provisória: o servidor não libera mais nada até a troca. */
export function TrocaSenhaProvisoria({ nome, onSair }: { nome: string; onSair: () => void }) {
  const [senha, setSenha] = useState({ atual: '', nova: '', confirma: '' });
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState('');

  async function trocar(e: React.FormEvent) {
    e.preventDefault();
    if (senha.nova !== senha.confirma) return setErro('As senhas não coincidem.');
    setOcupado(true);
    setErro('');
    try {
      const r = await fetch('/api/auth/change-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currentPassword: senha.atual, newPassword: senha.nova }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Não foi possível trocar a senha.');
      window.location.assign('/');
    } catch (err) {
      setErro((err as Error).message);
      setOcupado(false);
    }
  }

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
        <form className="auth-form" onSubmit={trocar}>
          <div className="auth-head">
            <h1>Crie a sua senha</h1>
            <p>{nome.split(' ')[0] || 'Oi'}, você entrou com uma senha provisória. Escolha uma só sua para continuar.</p>
          </div>
          {erro && <div className="auth-error" role="alert">{erro}</div>}
          <label className="auth-field">
            <span>Senha provisória</span>
            <input className="input" type="password" autoComplete="current-password" required autoFocus value={senha.atual} onChange={(e) => setSenha({ ...senha, atual: e.target.value })} />
          </label>
          <label className="auth-field">
            <span>Nova senha (8 caracteres ou mais, com letra e número)</span>
            <input className="input" type="password" autoComplete="new-password" required minLength={8} value={senha.nova} onChange={(e) => setSenha({ ...senha, nova: e.target.value })} />
          </label>
          <label className="auth-field">
            <span>Repita a nova senha</span>
            <input className="input" type="password" autoComplete="new-password" required value={senha.confirma} onChange={(e) => setSenha({ ...senha, confirma: e.target.value })} />
          </label>
          <button type="submit" className="btn btn-acao" disabled={ocupado}>
            <KeyRound size={14} /> {ocupado ? 'Salvando…' : 'Salvar e entrar'}
          </button>
          <button type="button" className="btn" onClick={onSair}>
            <LogOut size={14} /> Sair da conta
          </button>
        </form>
      </div>
    </div>
  );
}
