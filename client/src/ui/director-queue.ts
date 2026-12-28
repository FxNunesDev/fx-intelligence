// Fila de mensagens por diretor: o CEO pode enviar varias mensagens enquanto o diretor
// ainda responde. Cada diretor tem sua propria fila FIFO; um diretor nao bloqueia o outro.
export type DirectorQueueStatus = 'pending' | 'sending' | 'failed';
import type { DirectorCooperation } from '../../../shared/director-cooperation';
import type { DirectorHandoff } from '../../../shared/director-handoff';
import type { PromptImage } from '../../../shared/prompt-images';

export interface QueuedDirectorMessage {
  /** Identificador estável compartilhado com a fila persistida. */
  id: string;
  text: string;
  files?: PromptImage[];
  createdAt: number;
  status: DirectorQueueStatus;
  /** A mensagem do CEO ja foi gravada no thread do diretor? (retry nao duplica) */
  recorded: boolean;
  /** Horario da mensagem gravada no thread, para marcar o balao certo na UI. */
  recordedAt?: number;
  error?: string;
  cooperation?: DirectorCooperation;
  handoff?: DirectorHandoff;
  dispatchStarted?: boolean;
}

export class DirectorQueue {
  private readonly queues = new Map<string, QueuedDirectorMessage[]>();
  private seq = 0;

  constructor(private readonly nextId: () => string = () => `q_${Date.now().toString(36)}_${++this.seq}_${Math.random().toString(36).slice(2, 7)}`) {}

  list(directorId: string): readonly QueuedDirectorMessage[] {
    return this.queues.get(directorId) ?? [];
  }

  restore(directorId: string, items: QueuedDirectorMessage[]): void {
    this.queues.set(directorId, items.map(item => ({ ...item })));
  }

  head(directorId: string): QueuedDirectorMessage | undefined {
    return this.queues.get(directorId)?.find(item => item.status !== 'failed');
  }

  has(directorId: string): boolean {
    return (this.queues.get(directorId)?.length ?? 0) > 0;
  }

  enqueue(directorId: string, text: string, now = Date.now()): QueuedDirectorMessage {
    const item: QueuedDirectorMessage = {
      id: this.nextId(),
      text: text.trim(),
      createdAt: now,
      status: 'pending',
      recorded: false,
    };
    const queue = this.queues.get(directorId) ?? [];
    queue.push(item);
    this.queues.set(directorId, queue);
    return item;
  }

  markSending(directorId: string, id: string): void {
    const item = this.find(directorId, id);
    if (!item || item.status === 'failed') return;
    item.status = 'sending';
    item.error = undefined;
  }

  markRecorded(directorId: string, id: string, at: number): void {
    const item = this.find(directorId, id);
    if (!item) return;
    item.recorded = true;
    item.recordedAt = at;
  }

  markFailed(directorId: string, id: string, error: string): void {
    const item = this.find(directorId, id);
    if (!item) return;
    item.status = 'failed';
    item.error = error;
  }

  /** Recoloca a mensagem falha na frente da fila para tentar de novo (sem gravar de novo se ja gravada). */
  retry(directorId: string, id: string): boolean {
    const item = this.find(directorId, id);
    if (!item || item.status !== 'failed') return false;
    item.status = 'pending';
    item.error = undefined;
    return true;
  }

  remove(directorId: string, id: string): boolean {
    const queue = this.queues.get(directorId);
    if (!queue) return false;
    const index = queue.findIndex((item) => item.id === id);
    if (index < 0) return false;
    queue.splice(index, 1);
    if (!queue.length) this.queues.delete(directorId);
    return true;
  }

  private find(directorId: string, id: string): QueuedDirectorMessage | undefined {
    return this.queues.get(directorId)?.find((item) => item.id === id);
  }
}
