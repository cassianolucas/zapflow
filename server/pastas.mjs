// Pasta dos dados locais (SQLite, chaves, sessões de WhatsApp, mídia). ZAPFLOW_DATA_DIR troca o lugar
// (usado pela migração, que trabalha sempre numa cópia).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DATA_DIR = path.resolve(process.env.ZAPFLOW_DATA_DIR || fileURLToPath(new URL('../data', import.meta.url)));
