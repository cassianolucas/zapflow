// Pastas de arquivos de cada organização. A padrão continua nas pastas de sempre (nada muda de
// lugar para quem já usava); as outras ficam em data/tenants/<id>, fora de qualquer pasta servida.
import fs from 'node:fs';
import path from 'node:path';
import { BASE, ErroDeTenant, tenantAtualId } from '../db.mjs';
import { DATA_DIR } from '../pastas.mjs';

const ANTIGAS = { audio: ['audio'], avatars: ['uploads', 'avatars'] };

/** @param {'audio'|'avatars'} tipo */
export function pastaDoTenant(tipo) {
  const id = tenantAtualId();
  if (!id) throw new ErroDeTenant('Pedido sem organização definida.', 403, 'SEM_TENANT');
  const padrao = id === 'local' || id === BASE?.tenantId;
  const pasta = padrao ? path.join(DATA_DIR, ...ANTIGAS[tipo]) : path.join(DATA_DIR, 'tenants', id.replace(/[^\w-]/g, ''), tipo);
  fs.mkdirSync(pasta, { recursive: true });
  return pasta;
}
