// Documentação estruturada por projeto (brief do projeto): fica no app, em arquivo local, e é
// usada como contexto curto pelo diretor para rotear e acompanhar sem reler arquivos/histórico.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface ProjectDoc {
  project: string;
  name: string;
  text: string;
  updatedAt: number;
}

const MAX_DOC = 120_000;

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export class ProjectDocStore {
  private docs = new Map<string, ProjectDoc>();
  constructor(private readonly file?: string) { this.load(); }

  list(): ProjectDoc[] {
    return [...this.docs.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }
  get(project: string): ProjectDoc | undefined {
    return this.docs.get(project);
  }
  save(project: string, text: string, name?: string): ProjectDoc | undefined {
    const path = clean(project, 2_000);
    if (!path) return undefined;
    const doc: ProjectDoc = {
      project: path,
      name: clean(name, 300) || this.docs.get(path)?.name || path,
      text: clean(text, MAX_DOC),
      updatedAt: Date.now(),
    };
    this.docs.set(path, doc);
    this.persist();
    return structuredClone(doc);
  }
  /** Acrescenta uma seção ao final do documento (usado no retorno das delegações). */
  append(project: string, heading: string, body: string, name?: string): ProjectDoc | undefined {
    const path = clean(project, 2_000);
    if (!path) return undefined;
    const current = this.docs.get(path);
    const title = clean(heading, 200);
    const content = clean(body, 20_000);
    if (!content) return current ? structuredClone(current) : undefined;
    const block = `${title ? `\n\n## ${title}\n` : '\n\n'}${content}`;
    const base = current?.text ?? `# Documentação do projeto — ${clean(name, 300) || path}\n`;
    const merged = `${base}${block}`.slice(-MAX_DOC);
    return this.save(path, merged, name);
  }
  remove(project: string): boolean {
    const ok = this.docs.delete(project);
    if (ok) this.persist();
    return ok;
  }

  private load(): void {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '')) as { docs?: unknown[] };
      for (const raw of parsed.docs ?? []) {
        if (!raw || typeof raw !== 'object') continue;
        const value = raw as Record<string, unknown>;
        const project = clean(value.project, 2_000);
        if (!project) continue;
        this.docs.set(project, {
          project,
          name: clean(value.name, 300) || project,
          text: clean(value.text, MAX_DOC),
          updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : Date.now(),
        });
      }
    } catch { /* arquivo novo */ }
  }

  private persist(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, docs: this.list() }, null, 2), 'utf8');
      renameSync(temp, this.file);
    } catch { /* estado auxiliar */ }
  }
}
