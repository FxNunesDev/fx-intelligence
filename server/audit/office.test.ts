import { describe, expect, it } from 'vitest';
import type { OfficeSnapshot } from '../../shared/types';
import type { AuditInput } from './journal';
import { OfficeAuditObserver } from './office';

describe('observação do escritório', () => {
  it('registra somente o nome da ferramenta observada uma vez, sem argumentos', () => {
    const events: AuditInput[] = [];
    const observer = new OfficeAuditObserver(e => events.push(e));
    const snapshot = { meta: { demo: false }, rooms: [{ id: 'r', path: 'P' }], agents: [
      { id: 'a', roomId: 'r', name: 'Ana', sessionId: 's', status: 'working', statusSince: 1, recent: [] },
    ] } as unknown as OfficeSnapshot;
    observer.ingest(snapshot);
    snapshot.agents[0].recent = [{ id: 'tool1', kind: 'edit', tool: 'Edit', text: 'segredo', detail: 'credencial' }] as OfficeSnapshot['agents'][number]['recent'];
    observer.ingest(snapshot); observer.ingest(snapshot);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'observed', summary: 'edit: Edit', trace: 'office:a:s' });
    expect(JSON.stringify(events)).not.toMatch(/segredo|credencial/);
  });
  it('registra transições e erros novos uma vez, sem copiar comandos', () => {
    const events: AuditInput[] = [];
    const observer = new OfficeAuditObserver(e => events.push(e));
    const snapshot = { meta: { demo: false }, rooms: [{ id: 'r', path: 'P' }], agents: [
      { id: 'a', roomId: 'r', name: 'Ana', sessionId: 's', status: 'idle', statusSince: 1, recent: [] },
    ] } as unknown as OfficeSnapshot;
    observer.ingest(snapshot);
    snapshot.agents[0].status = 'working'; snapshot.agents[0].statusSince = 2;
    snapshot.agents[0].recent = [{ id: 'err', kind: 'error', text: 'segredo' }] as OfficeSnapshot['agents'][number]['recent'];
    observer.ingest(snapshot); observer.ingest(snapshot);
    expect(events.map(e => e.kind)).toEqual(['observed', 'failed']);
    expect(events[0]).toMatchObject({ trace: 'office:a:s', summary: 'idle → working' });
    expect(JSON.stringify(events)).not.toContain('segredo');
  });
});
