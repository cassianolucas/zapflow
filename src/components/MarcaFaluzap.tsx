import React from 'react';

/* Marca do Faluzap CRM. Cada arte tem a versão clara e a escura; o CSS mostra a do tema. */
function Arte({ nome, alt, className, style }: { nome: 'logo' | 'simbolo'; alt: string; className: string; style: React.CSSProperties }) {
  return (
    <span className={`fz-arte ${className}`} style={style}>
      <img className="fz-claro" src={`/marca/${nome}-claro.png`} alt={alt} draggable={false} />
      <img className="fz-escuro" src={`/marca/${nome}-escuro.png`} alt={alt} draggable={false} />
    </span>
  );
}

export function LogoFaluzap({ altura = 30, className = '' }: { altura?: number; className?: string }) {
  return <Arte nome="logo" alt="Faluzap CRM" className={className} style={{ height: altura }} />;
}

export function SimboloFaluzap({ tamanho = 40, className = '' }: { tamanho?: number; className?: string }) {
  return <Arte nome="simbolo" alt="" className={className} style={{ width: tamanho, height: tamanho }} />;
}
