import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { auditedAction, observeHttpAction } from './http';
import type { AuditInput } from './journal';

describe('observação de ações HTTP', () => {
  it('limita as rotas e não registra caminhos ou conteúdo privados', () => {
    expect(auditedAction('/api/directors/segredo/inbox', 'POST')).toBe('POST /api/directors');
    expect(auditedAction('/api/audit/screen', 'POST')).toBeUndefined();
    expect(auditedAction('/api/directors/segredo', 'GET')).toBeUndefined();
    expect(auditedAction('/api/directors-malicioso', 'POST')).toBeUndefined();
  });
  it('distingue resposta HTTP, falha e conexão encerrada', () => {
    const events: AuditInput[] = [];
    const res = Object.assign(new EventEmitter(), { statusCode: 202, setHeader: vi.fn() });
    observeHttpAction({ method: 'POST' } as IncomingMessage, res as unknown as ServerResponse,
      '/api/directors/id/inbox', e => events.push(e));
    res.emit('finish'); res.emit('close');
    expect(events.map(e => e.kind)).toEqual(['requested', 'observed']);
    expect(events[1].summary).toBe('HTTP 202');
    expect(events[0].trace).toBe(events[1].trace);
    const aborted = Object.assign(new EventEmitter(), { setHeader: vi.fn() });
    observeHttpAction({ method: 'POST' } as IncomingMessage, aborted as unknown as ServerResponse,
      '/api/projects', e => events.push(e));
    aborted.emit('close');
    expect(events.at(-1)?.kind).toBe('cancelled');
  });
});
