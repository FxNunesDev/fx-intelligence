import { closeSync, constants, lstatSync, openSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AuditEvent } from './journal';
import { redactSecrets } from '../knowledge/redact';

/** Exportação explícita para uma pasta existente do cofre, configurada pelo operador. */
export class ReviewedKnowledgeExporter {
  constructor(private readonly root?: string, private readonly directory?: string) {}

  private destination(): string | undefined {
    if (!this.root || !this.directory || isAbsolute(this.directory) || /^[a-z]:/i.test(this.directory)) return undefined;
    const parts = this.directory.split(/[\\/]+/);
    if (parts.some(p => !p || p === '.' || p === '..' || p.startsWith('.') || p.includes(':'))) return undefined;
    try {
      const root = realpathSync(this.root);
      let current = root;
      for (const part of parts) {
        current = join(current, part);
        const stat = lstatSync(current);
        if (!stat.isDirectory() || stat.isSymbolicLink()) return undefined;
      }
      const actual = realpathSync(current);
      const rel = relative(root, actual);
      if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || resolve(current) !== resolve(actual)) return undefined;
      return actual;
    } catch { return undefined; }
  }

  available(): boolean { return !!this.destination(); }

  save(event: AuditEvent): 'saved' | 'exists' | 'unavailable' {
    const dir = this.destination();
    if (!dir || event.kind !== 'verified' || !event.project || !event.summary || !event.evidence ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(event.id)) return 'unavailable';
    const file = join(dir, 'FX-' + event.id + '.md');
    const line = (value: string) => redactSecrets(value).replace(/[\r\n]+/g, ' ').slice(0, 1000);
    const content = ['# Conhecimento verificado pelo FX', '', 'Projeto: ' + line(event.project),
      'Revisor: ' + line(event.actor || ''), 'Referência da auditoria: ' + event.reference,
      '', '## Solução', line(event.summary), '', '## Evidência', line(event.evidence), ''].join('\n');
    let fd: number | undefined;
    try {
      fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
      writeFileSync(fd, content, 'utf8');
      return 'saved';
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'exists' : 'unavailable';
    } finally { if (fd !== undefined) closeSync(fd); }
  }
}
