// Organizações (tenants) da pessoa logada. Só existem no modo SaaS (PostgreSQL); na instalação
// local o servidor responde listas vazias e nada disto aparece na tela.
import { useCallback, useEffect, useState } from 'react';
import { guardarUnidadeDaAba } from './unidade-da-aba';

export type Organizacao = { id: string; nome: string; papel?: string };
export type Organizacoes = { atual: Organizacao | null; tenants: Organizacao[]; convites: Organizacao[]; suspensas: string[] };

const VAZIO: Organizacoes = { atual: null, tenants: [], convites: [], suspensas: [] };

async function pedir(caminho: string, metodo = 'GET', corpo?: unknown): Promise<Organizacoes> {
  const r = await fetch(caminho, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: metodo === 'GET' ? undefined : JSON.stringify(corpo ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Não foi possível concluir.');
  return { atual: j.atual || null, tenants: j.tenants || [], convites: j.convites || [], suspensas: j.suspensas || [] };
}

/** Entrou, mas falta dizer em qual organização (ou ainda não participa de nenhuma). */
export function faltaEscolher(st: { multiTenant?: boolean; authenticated?: boolean; atual?: unknown }): boolean {
  return Boolean(st.multiTenant && st.authenticated && !st.atual);
}

export async function abrirOrganizacao(id: string) {
  await pedir(`/api/auth/tenants/${encodeURIComponent(id)}/ativar`, 'POST');
  // A unidade guardada nesta aba é da organização anterior.
  guardarUnidadeDaAba(null);
  window.location.assign('/');
}

export const responderConvite = (id: string, aceitar: boolean) => pedir(`/api/auth/tenants/${encodeURIComponent(id)}/${aceitar ? 'aceitar' : 'recusar'}`, 'POST');

export function useOrganizacoes() {
  const [org, setOrg] = useState<Organizacoes>(VAZIO);
  const [carregado, setCarregado] = useState(false);
  const recarregar = useCallback(
    () =>
      pedir('/api/auth/tenants')
        .then(setOrg)
        .catch(() => {})
        .finally(() => setCarregado(true)),
    []
  );
  useEffect(() => {
    recarregar();
  }, [recarregar]);
  return { ...org, carregado, setOrg, recarregar };
}
