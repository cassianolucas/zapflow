import React from 'react';
import { SimboloFaluzap } from './MarcaFaluzap';

export type PoseMascote = 'normal' | 'acena' | 'feliz' | 'aponta' | 'pensa';

/* Onde havia o mascote agora vai o símbolo da marca. A pose fica aceita para não mudar quem chama. */
export function Mascote({ tamanho = 120, className = '' }: { pose?: PoseMascote; tamanho?: number; seguirMouse?: boolean; className?: string }) {
  return <SimboloFaluzap tamanho={tamanho} className={className} />;
}
