// Somente a data do dia no nome do arquivo; sem glob, regex ou varredura de diretórios.
export function expandDatedEvidencePath(path: string, now: number): { kind: 'fixed' | 'dated'; path: string } | { kind: 'invalid' } {
  const split = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const directory = path.slice(0, split + 1);
  const name = path.slice(split + 1);
  if (/\{YYYY-MM-DD\}|\{DD-MM-YYYY\}/.test(directory)) return { kind: 'invalid' };
  if (!/[{}]/.test(name)) return { kind: 'fixed', path };
  const tokens = name.match(/\{YYYY-MM-DD\}|\{DD-MM-YYYY\}/g);
  if (tokens?.length !== 1 || /[{}]/.test(name.replace(tokens[0], ''))) return { kind: 'invalid' };
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) return { kind: 'invalid' };
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const value = tokens[0] === '{YYYY-MM-DD}' ? `${year}-${month}-${day}` : `${day}-${month}-${year}`;
  return { kind: 'dated', path: directory + name.replace(tokens[0], value) };
}
