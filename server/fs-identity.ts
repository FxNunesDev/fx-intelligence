/**
 * Compara o volume de duas leituras do mesmo arquivo. No Windows, o Node 22.12 devolve `dev` 0 quando consulta pelo
 * caminho (lstat/stat) e o número real quando consulta pelo descritor (fstat). Zero ali significa "não informado", e a
 * identidade continua garantida por inode, tamanho e caminho real, que quem chama também confere.
 */
export function sameDevice(a: number | string, b: number | string, platform: NodeJS.Platform = process.platform): boolean {
  if (String(a) === String(b)) return true;
  return platform === 'win32' && (String(a) === '0' || String(b) === '0');
}
