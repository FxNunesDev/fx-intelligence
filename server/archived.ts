// Sessões arquivadas no OpenCode: o cache local do painel (agentes recentes) não deve trazê-las de volta.
// Fica em data/archived-sessions.json e é alimentado pela rota de arquivamento.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export class ArchivedSessionStore {
  private ids = new Set<string>();
  constructor(private readonly file?: string) { this.load(); }

  add(sessionId: string): void {
    const id = typeof sessionId === 'string' ? sessionId.trim().slice(0, 300) : '';
    if (!id || this.ids.has(id)) return;
    this.ids.add(id);
    this.persist();
  }

  list(): string[] {
    return [...this.ids];
  }

  private load(): void {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '')) as { ids?: unknown[] };
      for (const raw of parsed.ids ?? []) {
        if (typeof raw === 'string' && raw.trim()) this.ids.add(raw.trim());
      }
    } catch { /* arquivo novo */ }
  }

  private persist(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, ids: this.list() }, null, 2), 'utf8');
      renameSync(temp, this.file);
    } catch { /* estado auxiliar */ }
  }
}
