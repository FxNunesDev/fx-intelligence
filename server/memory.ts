// Memória de projeto do master: uma conversa alimenta o projeto dela.
// Guarda só texto e metadados, em arquivo local, sem segredos.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface MemoryConversation {
  id: string;
  kind: 'local' | 'fx';
  workerId?: string;
  taskId?: string;
  sessionId?: string;
  project: string;
  projectName: string;
  title: string;
  engine?: string;
  model?: string;
  updatedAt: number;
  summary: string;
}

export interface MemoryProject {
  path: string;
  name: string;
  updatedAt: number;
  conversations: MemoryConversation[];
}

const MAX_PER_PROJECT = 100;
const STOPWORDS = new Set(['que', 'para', 'com', 'uma', 'das', 'dos', 'por', 'como', 'mais', 'mas', 'foi', 'ser', 'tem', 'the', 'and', 'for', 'this', 'that', 'você', 'voce', 'aqui', 'agora', 'ainda', 'sobre', 'pelo', 'pela']);
function normalize(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}
function tokenize(value: string): string[] {
  return normalize(value).split(/[^a-z0-9]+/).filter((term) => term.length >= 3 && !STOPWORDS.has(term));
}

export class MemoryStore {
  private projects = new Map<string, MemoryProject>();

  constructor(private readonly file?: string) {
    this.load();
  }

  snapshot(): { projects: MemoryProject[] } {
    const projects = [...this.projects.values()]
      .map((project) => ({
        ...project,
        conversations: [...project.conversations].sort((a, b) => b.updatedAt - a.updatedAt),
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return { projects };
  }

  save(rows: MemoryConversation[]): { projects: MemoryProject[] } {
    for (const row of rows) {
      if (!row || typeof row.id !== 'string' || typeof row.project !== 'string' || !row.project) continue;
      const path = row.project.slice(0, 2_000);
      const project = this.projects.get(path) ?? { path, name: row.projectName || path, updatedAt: 0, conversations: [] };
      project.name = row.projectName || project.name;
      const previous = project.conversations.find((item) => item.id === row.id);
      if (!previous || row.updatedAt >= previous.updatedAt) {
        const entry: MemoryConversation = {
          id: row.id,
          kind: row.kind === 'fx' ? 'fx' : 'local',
          ...(typeof row.workerId === 'string' ? { workerId: row.workerId } : {}),
          ...(typeof row.taskId === 'string' ? { taskId: row.taskId } : {}),
          ...(typeof row.sessionId === 'string' ? { sessionId: row.sessionId } : {}),
          project: path,
          projectName: (row.projectName || path).slice(0, 300),
          title: String(row.title || row.id).slice(0, 200),
          ...(row.engine ? { engine: String(row.engine).slice(0, 40) } : {}),
          ...(row.model ? { model: String(row.model).slice(0, 160) } : {}),
          updatedAt: Number(row.updatedAt) || Date.now(),
          summary: String(row.summary || '').slice(0, 4_000),
        };
        if (previous) project.conversations[project.conversations.indexOf(previous)] = entry;
        else project.conversations.push(entry);
      }
      project.updatedAt = Math.max(project.updatedAt, Number(row.updatedAt) || 0);
      project.conversations.sort((a, b) => b.updatedAt - a.updatedAt);
      project.conversations = project.conversations.slice(0, MAX_PER_PROJECT);
      this.projects.set(path, project);
    }
    this.persist();
    return this.snapshot();
  }

  /** Busca lexical (BM25 simplificado) por projeto; conservadora. */
  search(project: string, query: string, limit = 3): { decision: 'high' | 'medium' | 'none'; score: number; text: string } {
    const terms = tokenize(query);
    if (!terms.length) return { decision: 'none', score: 0, text: '' };
    const conversations = this.projects.get(project)?.conversations ?? [];
    const phrase = normalize(query);
    const scored = conversations.map((item) => {
      const title = tokenize(item.title);
      const summary = tokenize(item.summary);
      const model = tokenize(item.model ?? '');
      let score = 0;
      for (const term of terms) {
        if (title.includes(term)) score += 3;
        if (summary.includes(term)) score += 2;
        if (model.includes(term)) score += 1;
      }
      if (phrase.length >= 12 && normalize(`${item.title} ${item.summary}`).includes(phrase)) score += 4;
      return { item, score };
    }).filter((row) => row.score > 0).sort((a, b) => b.score - a.score || b.item.updatedAt - a.item.updatedAt).slice(0, Math.max(1, Math.min(10, limit)));
    if (!scored.length) return { decision: 'none', score: 0, text: '' };
    const top = scored[0].score;
    const decision: 'high' | 'medium' | 'none' = top >= 6 ? 'high' : top >= 3 ? 'medium' : 'none';
    if (decision === 'none') return { decision, score: top, text: '' };
    const text = scored.map(({ item }) => {
      const when = new Date(item.updatedAt).toLocaleDateString('pt-BR');
      return `- ${when} · ${item.title}${item.model ? ` (${item.model})` : ''}: ${item.summary.replace(/\s+/g, ' ').slice(0, 500)}`;
    }).join('\n');
    return { decision, score: top, text: `[CONTEXTO DO PROJETO — recuperado automaticamente]\n${text}\n[FIM DO CONTEXTO]` };
  }

  /** Texto curto e reutilizável para dar contexto a uma nova conversa do projeto. */
  brief(project: string, limit = 5): string {
    const found = this.projects.get(project);
    if (!found) return '';
    const recent = found.conversations.slice(0, Math.max(1, Math.min(20, limit)));
    if (!recent.length) return '';
    const lines = recent.map((item) => {
      const when = new Date(item.updatedAt).toLocaleDateString('pt-BR');
      const summary = item.summary.replace(/\s+/g, ' ').slice(0, 500);
      return `- ${when} · ${item.title}${item.model ? ` (${item.model})` : ''}: ${summary}`;
    });
    return `Projeto ${found.name}. Conversas recentes:\n${lines.join('\n')}`;
  }

  private load(): void {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '')) as { projects?: MemoryProject[] };
      for (const project of parsed.projects ?? []) {
        if (!project || typeof project.path !== 'string') continue;
        this.projects.set(project.path, {
          path: project.path,
          name: String(project.name || project.path),
          updatedAt: Number(project.updatedAt) || 0,
          conversations: Array.isArray(project.conversations) ? project.conversations.slice(0, MAX_PER_PROJECT) : [],
        });
      }
    } catch {
      /* arquivo novo ou inválido: começa vazio */
    }
  }

  private persist(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.snapshot(), null, 2));
      renameSync(tmp, this.file);
    } catch {
      /* memória é auxiliar: falha de disco não derruba o painel */
    }
  }
}
