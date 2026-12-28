import React, { useEffect, useRef, useState } from 'react';

/* Logo: os olhos seguem o cursor */
export function ZapFlowLogo({
  size = 42,
  onClick,
  title = 'Faluzap CRM',
  className = '',
  hero = false,
}: {
  size?: number;
  onClick?: () => void;
  title?: string;
  className?: string;
  hero?: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [look, setLook] = useState({ x: 0, y: 0 });
  const [blink, setBlink] = useState(false);
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height / 2);
      const dist = Math.hypot(dx, dy) || 1;
      const factor = Math.min(1, dist / 240);
      setLook({ x: (dx / dist) * 2.6 * factor, y: (dy / dist) * 2.6 * factor });
    };
    window.addEventListener('mousemove', onMove, { passive: true });
    const iv = window.setInterval(() => {
      setBlink(true);
      window.setTimeout(() => setBlink(false), 140);
    }, 4200);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.clearInterval(iv);
    };
  }, []);

  const gid = hero ? 'zf-hero' : 'zf';
  const eyeFill = '#d8f852';

  return (
    <div
      ref={ref}
      className={['zf-logo', hero ? 'zf-logo-hero' : '', className].filter(Boolean).join(' ')}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      title={hero ? undefined : title}
      onClick={onClick}
      onKeyDown={(e) => e.key === 'Enter' && onClick?.()}
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        cursor: onClick || hero ? 'pointer' : 'default',
        display: 'grid',
        placeItems: 'center',
        position: 'relative',
      }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        fill="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`${gid}-body`} x1="4" y1="4" x2="44" y2="44" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={'#3b82f6'} />
            <stop offset="55%" stopColor={'#4f46e5'} />
            <stop offset="100%" stopColor={'#7c3aed'} />
          </linearGradient>
          <linearGradient id={`${gid}-visor`} x1="10" y1="14" x2="38" y2="34" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={'#12141c'} />
            <stop offset="100%" stopColor={'#1e2230'} />
          </linearGradient>
        </defs>
        <g className="zf-logo-antenna">
          <path d="M24 3v5" stroke={'#d8f852'} strokeWidth="3" strokeLinecap="round" />
          <circle cx="24" cy="3.5" r="2.5" fill={'#d8f852'} />
        </g>
        <rect className="zf-logo-body" x="4" y="8" width="40" height="36" rx="14" fill={`url(#${gid}-body)`} />
        <rect x="9" y="15" width="30" height="20" rx="9" fill={`url(#${gid}-visor)`} />
        <g className="zf-logo-eyes" transform={`translate(${look.x.toFixed(2)}, ${look.y.toFixed(2)})`}>
          {blink ? (
            <>
              <rect x="14.5" y="24" width="6.5" height="2" rx="1" fill={eyeFill} />
              <rect x="27" y="24" width="6.5" height="2" rx="1" fill={eyeFill} />
            </>
          ) : (
            <>
              <rect x="15" y="20.5" width="5.5" height="8.5" rx="2.75" fill={eyeFill} />
              <rect x="27.5" y="20.5" width="5.5" height="8.5" rx="2.75" fill={eyeFill} />
              <circle cx="16.8" cy="22.8" r="1.1" fill="#ffffff" />
              <circle cx="29.3" cy="22.8" r="1.1" fill="#ffffff" />
            </>
          )}
        </g>
      </svg>
    </div>
  );

}
