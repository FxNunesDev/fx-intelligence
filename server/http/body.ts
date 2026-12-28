import { isUtf8 } from 'node:buffer';

/**
 * Decodifica o corpo de uma requisição HTTP como texto.
 *
 * O padrão é UTF-8. Clientes antigos (PowerShell 5.1, por exemplo) mandam JSON com bytes
 * Latin-1/Windows-1252 sem declarar charset; interpretar esses bytes como UTF-8 troca cada
 * acento por U+FFFD e o texto fica corrompido para sempre. Se o buffer não for UTF-8 válido,
 * decodificamos como Windows-1252, que cobre o português.
 */
export function decodeBody(buf: Buffer, contentType?: string): string {
  const declared = /charset\s*=\s*"?([^";]+)"?/i.exec(contentType ?? '')?.[1]?.trim().toLowerCase();
  if (declared && declared !== 'utf-8' && declared !== 'utf8') {
    try { return new TextDecoder(declared).decode(buf); } catch { /* charset desconhecido: usa a heurística */ }
  }
  if (isUtf8(buf)) return buf.toString('utf8');
  try { return new TextDecoder('windows-1252').decode(buf); } catch { return buf.toString('utf8'); }
}
