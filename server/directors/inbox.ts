// Caixa de entrada por diretor: fila FIFO persistente em JSON das mensagens do CEO que ainda
// não foram entregues/confirmadas no thread do diretor. Espelha a fila do cliente
// (client/src/ui/director-queue.ts) para que o estado sobreviva a reinício do servidor.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DirectorCooperation } from '../../shared/director-cooperation';
import type { DirectorHandoff } from '../../shared/director-handoff';
import { parsePromptImages, type PromptImage } from '../../shared/prompt-images';

export type InboxStatus = 'pending' | 'sending' | 'failed';

// Compatível com QueuedDirectorMessage de client/src/ui/director-queue.ts (mesmos campos).
export interface InboxItem {
  id: string;
  /** Identificador do pedido original, preservado nos encaminhamentos. */
  trace?: string;
  text: string;
  /** Modo escolhido pelo usuário para o agente delegado neste pedido. */
  executionMode?: 'plan' | 'build';
  files?: PromptImage[];
  createdAt: number;
  status: InboxStatus;
  /** A mensagem do CEO já foi gravada no thread do diretor? (retry não duplica). */
  recorded: boolean;
  /** Horário da mensagem gravada no thread, para marcar o balão certo na UI. */
  recordedAt?: number;
  error?: string;
  startedAt?: number;
  cooperation?: DirectorCooperation;
  handoff?: DirectorHandoff;
  dispatchStarted?: boolean;
}

export const INBOX_FILE_VERSION = 1;
const MAX_ITEMS = 100;
const MAX_TEXT = 20_000;
const RECOVERED_ERROR = 'restart';

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
function textOf(value: unknown, max: number): string | undefined {
  const text = clean(value, max);
  return text || undefined;
}

function sanitize(raw: unknown): InboxItem | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  if (value.executionMode !== undefined && value.executionMode !== 'plan' && value.executionMode !== 'build') return undefined;
  const id = clean(value.id, 120);
  const text = clean(value.text, MAX_TEXT);
  if (!id || !text) return undefined;
  const files = parsePromptImages(value.files);
  if (!files) return undefined;
  const status: InboxStatus = value.status === 'sending' || value.status === 'failed' || value.status === 'pending' ? value.status : 'pending';
  const recorded = value.recorded === true;
  const recordedAt = typeof value.recordedAt === 'number' && Number.isFinite(value.recordedAt) ? value.recordedAt : undefined;
  const error = textOf(value.error, 2_000);
  const rawCooperation = value.cooperation as Partial<DirectorCooperation> | undefined;
  const cooperation = rawCooperation && typeof rawCooperation === 'object'
    && clean(rawCooperation.sourceId, 120) && clean(rawCooperation.targetId, 120)
    && clean(rawCooperation.projectId, 120) && clean(rawCooperation.projectPath, 2_000) && clean(rawCooperation.modelKey, 2_000)
    && ['free', 'paid', 'codex-plan', 'claude-plan'].includes(rawCooperation.costKind ?? '')
    ? {
        sourceId: clean(rawCooperation.sourceId, 120), targetId: clean(rawCooperation.targetId, 120),
        projectId: clean(rawCooperation.projectId, 120), projectPath: clean(rawCooperation.projectPath, 2_000), modelKey: clean(rawCooperation.modelKey, 2_000),
        costKind: rawCooperation.costKind!,
      } : undefined;
  // Metadados incompletos nunca viram mensagens comuns executáveis.
  if (value.cooperation !== undefined && !cooperation) return undefined;
  const rawHandoff = value.handoff as Partial<DirectorHandoff> | undefined;
  const handoff = rawHandoff && clean(rawHandoff.sourceId, 120) && clean(rawHandoff.targetId, 120) &&
    Array.isArray(rawHandoff.chain) && rawHandoff.chain.length >= 2 && rawHandoff.chain.length <= 5 &&
    rawHandoff.chain.every(entry => typeof entry === 'string' && !!clean(entry, 120)) &&
    new Set(rawHandoff.chain).size === rawHandoff.chain.length &&
    rawHandoff.chain.at(-1) === rawHandoff.targetId && rawHandoff.chain.at(-2) === rawHandoff.sourceId
    ? { sourceId: rawHandoff.sourceId!, targetId: rawHandoff.targetId!, chain: rawHandoff.chain } : undefined;
  if (value.handoff !== undefined && !handoff) return undefined;
  return {
    id,
    ...(value.executionMode === 'plan' || value.executionMode === 'build' ? { executionMode: value.executionMode } : {}),
    ...(typeof value.trace === 'string' && /^[a-zA-Z0-9_-]{1,110}$/.test(value.trace) ? { trace: value.trace } : {}),
    text,
    ...(files.length ? { files } : {}),
    createdAt: num(value.createdAt, Date.now()),
    status,
    recorded,
    ...(recordedAt !== undefined ? { recordedAt } : {}),
    ...(typeof value.startedAt === 'number' ? { startedAt: value.startedAt } : {}),
    ...(error ? { error } : {}),
    ...(cooperation ? { cooperation } : {}),
    ...(handoff ? { handoff } : {}),
    ...(value.dispatchStarted === true ? { dispatchStarted: true } : {}),
  };
}

export class DirectorInbox {
  private readError?: unknown;
  private readonly inboxes = new Map<string, InboxItem[]>();
  constructor(private readonly file: string) { this.load(); }

  /** Fila do diretor em ordem FIFO (mais antiga primeiro). */
  list(id: string): InboxItem[] {
    const queue = this.inboxes.get(clean(id, 120));
    return queue ? structuredClone(queue) : [];
  }

  /**
   * Upsert idempotente por item.id: se já existir, atualiza sem duplicar e sem mudar a posição
   * (ordem estável), preservando recorded/recordedAt já gravados. Valida os dados; itens novos
   * entram no fim da fila até o limite, sem descartar pendências.
   */
  put(id: string, item: InboxItem): InboxItem | undefined {
    const directorId = clean(id, 120);
    if (!directorId) return undefined;
    const incoming = sanitize(item as unknown);
    if (!incoming) return undefined;
    const queue = [...(this.inboxes.get(directorId) ?? [])];
    const index = queue.findIndex((entry) => entry.id === incoming.id);
    if (index >= 0) {
      const existing = queue[index];
      const merged: InboxItem = {
        ...incoming,
        recorded: existing.recorded || incoming.recorded,
        ...((existing.recordedAt ?? incoming.recordedAt) !== undefined
          ? { recordedAt: existing.recordedAt ?? incoming.recordedAt }
          : {}),
      };
      queue[index] = merged;
      this.commit(directorId, queue);
      return structuredClone(merged);
    }
    if (queue.length >= MAX_ITEMS) return undefined;
    queue.push(incoming);
    this.commit(directorId, queue);
    return structuredClone(incoming);
  }

  remove(id: string, itemId: string): boolean {
    const directorId = clean(id, 120);
    const queue = this.inboxes.get(directorId);
    if (!queue) return false;
    const index = queue.findIndex((entry) => entry.id === itemId);
    if (index < 0) return false;
    this.commit(directorId, queue.filter((_, i) => i !== index));
    return true;
  }

  private commit(id: string, next: InboxItem[]): void {
    if (this.readError) throw this.readError;
    const previous = this.inboxes.get(id);
    if (next.length) this.inboxes.set(id, next);
    else this.inboxes.delete(id);
    try { this.persist(); }
    catch (error) {
      if (previous) this.inboxes.set(id, previous);
      else this.inboxes.delete(id);
      throw error;
    }
  }

  private load(): void {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '')) as { inboxes?: unknown[] };
      let recovered = false;
      for (const raw of parsed.inboxes ?? []) {
        if (!raw || typeof raw !== 'object') continue;
        const value = raw as Record<string, unknown>;
        const directorId = clean(value.id, 120);
        if (!directorId) continue;
        const items: InboxItem[] = [];
        for (const entry of Array.isArray(value.items) ? value.items : []) {
          const item = sanitize(entry);
          if (!item) continue;
          // Um envio em andamento na hora do desligamento não pode ficar preso em 'sending':
          // vira 'failed' e NÃO é reenviado automaticamente (sem retry implícito).
          if (item.status === 'sending') {
            item.status = 'failed';
            if (!item.error) item.error = RECOVERED_ERROR;
            recovered = true;
          }
          items.push(item);
        }

        if (items.length) this.inboxes.set(directorId, items);
      }
      if (recovered) this.persist();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.readError = error;
    }
  }

  private persist(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({
      version: INBOX_FILE_VERSION,
      inboxes: [...this.inboxes.entries()].map(([id, items]) => ({ id, items })),
    }), 'utf8');
    renameSync(temp, this.file);
  }
}
