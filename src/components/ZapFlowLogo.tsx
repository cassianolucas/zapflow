import React from 'react';
import { SimboloFaluzap } from './MarcaFaluzap';

export function ZapFlowLogo({
  size = 42,
  onClick,
  title = 'Faluzap CRM',
  className = '',
}: {
  size?: number;
  onClick?: () => void;
  title?: string;
  className?: string;
  hero?: boolean;
}) {
  return (
    <div
      className={['zf-logo', className].filter(Boolean).join(' ')}
      role={onClick ? 'button' : 'img'}
      aria-label={title}
      title={title}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={(e) => e.key === 'Enter' && onClick?.()}
      style={{ flexShrink: 0, cursor: onClick ? 'pointer' : 'default', display: 'grid', placeItems: 'center' }}
    >
      <SimboloFaluzap tamanho={size} />
    </div>
  );
}
