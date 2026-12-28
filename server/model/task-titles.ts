// Títulos personalizados de tarefas de agentes locais (por sessão/agente), persistidos em
// <dataDir>/local-task-titles.json. O título da fonte (OpenCode/Codex) continua sendo o padrão;
// um título salvo aqui tem prioridade e não é sobrescrito quando a sessão atualiza.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const MAX_TASK_TITLE = 120;

interface StoredTitle { title: string; at: number }
interface TitlesFile { version: 1; titles: Record<string, StoredTitle> }

function cleanTitle(raw: unknown): { ok: true; title: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'Informe o nome da tarefa.' };
  const title = raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if ([...title].length > MAX_TASK_TITLE) return { ok: false, error: `O nome da tarefa deve ter no máximo ${MAX_TASK_TITLE} caracteres.` };
  return { ok: true, title };
}

export class TaskTitleStore {
  private titles = new Map<string, StoredTitle>();
  private readonly now: () => number;

  /** `file` null = só em memória (testes). */
  constructor(private readonly file: string | null, opts: { now?: () => number } = {}) {
    this.now = opts.now ?? Date.now;
  }

  load(): void {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<TitlesFile>;
      for (const [key, value] of Object.entries(parsed.titles ?? {})) {
        if (!key || !value || typeof value.title !== 'string') continue;
        const cleaned = cleanTitle(value.title);
        if (!cleaned.ok || !cleaned.title) continue;
        this.titles.set(key, { title: cleaned.title, at: typeof value.at === 'number' ? value.at : 0 });
      }
    } catch { /* arquivo ausente/ilegível: começa sem overrides */ }
  }

  /** Primeiro título salvo encontrado entre as chaves informadas (ex.: sessionId, depois agentId). */
  get(...keys: Array<string | undefined>): string | undefined {
    for (const key of keys) {
      if (!key) continue;
      const stored = this.titles.get(key);
      if (stored) return stored.title;
    }
    return undefined;
  }

  /** Salva um título; string vazia remove o override e devolve o título ao padrão da fonte. */
  set(key: string, raw: unknown): { ok: true; title?: string } | { ok: false; error: string } {
    if (!key) return { ok: false, error: 'Agente inválido.' };
    if (typeof raw !== 'string') return { ok: false, error: 'Informe o nome da tarefa.' };
    const cleaned = cleanTitle(raw);
    if (!cleaned.ok) return cleaned;
    if (!cleaned.title) {
      this.titles.delete(key);
      this.save();
      return { ok: true };
    }
    this.titles.set(key, { title: cleaned.title, at: this.now() });
    this.save();
    return { ok: true, title: cleaned.title };
  }

  private save(): void {
    if (!this.file) return;
    const data: TitlesFile = { version: 1, titles: Object.fromEntries(this.titles) };
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(data), 'utf8');
      renameSync(tmp, this.file);
    } catch { /* falha de disco: o override vale nesta execução */ }
  }
}
