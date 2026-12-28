import { describe, expect, it } from 'vitest';
import { DirectorQueue } from './director-queue';

describe('DirectorQueue', () => {
  it('DIRQ-01: mantém FIFO por diretor sem bloquear outro diretor', () => {
    const q = new DirectorQueue();
    const a = q.enqueue('d1', 'primeira');
    const b = q.enqueue('d1', 'segunda');
    const c = q.enqueue('d2', 'outra');
    expect(q.list('d1').map((x) => x.text)).toEqual(['primeira', 'segunda']);
    expect(q.list('d2').map((x) => x.text)).toEqual(['outra']);
    expect(q.head('d1')?.id).toBe(a.id);
    q.remove('d1', a.id);
    expect(q.head('d1')?.id).toBe(b.id);
    expect(q.head('d2')?.id).toBe(c.id);
  });

  it('DIRQ-02: falha e retry preservam a gravação já feita e a ordem', () => {
    const q = new DirectorQueue();
    const first = q.enqueue('d1', 'oi');
    const second = q.enqueue('d1', 'complemento');
    q.markSending('d1', first.id);
    q.markRecorded('d1', first.id, 123);
    q.markFailed('d1', first.id, 'falhou');
    expect(q.head('d1')?.id).toBe(second.id);
    expect(q.list('d1')[0].status).toBe('failed');
    expect(q.retry('d1', first.id)).toBe(true);
    expect(q.head('d1')?.status).toBe('pending');
    expect(q.head('d1')?.recorded).toBe(true);
    expect(q.head('d1')?.recordedAt).toBe(123);
    expect(q.list('d1')[1].id).toBe(second.id);
  });

  it('DIRQ-03: descartar a falha libera a próxima mensagem', () => {
    const q = new DirectorQueue();
    const first = q.enqueue('d1', 'a');
    const second = q.enqueue('d1', 'b');
    q.markFailed('d1', first.id, 'erro');
    expect(q.remove('d1', first.id)).toBe(true);
    expect(q.head('d1')?.id).toBe(second.id);
  });
});
