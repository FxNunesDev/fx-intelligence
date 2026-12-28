import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuditInput } from '../audit/journal';
import { DirectorInbox } from './inbox';
import { applyInboxCommand } from './inbox-commands';
import { DirectorStore } from './store';

const roots: string[] = [];
async function root() {
  const path = await mkdtemp(join(tmpdir(), 'fx-trace-'));
  roots.push(path);
  return path;
}
afterEach(async () => { for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true }); });

function director(store: DirectorStore, name: string) {
  const result = store.create({ pc: name, pcName: name, name, engine: 'codex', modelID: 'test',
    effort: 'medium', mode: 'plan', directory: 'C:\\Projetos\\App',
    ref: { kind: 'fx', workerId: name, taskId: 'task-' + name } });
  if (!result.ok) throw new Error(result.error);
  return result.director.id;
}

describe('rastro entre diretores', () => {
  it('preserva pedido e confirma entrega ao diretor raiz somente após salvar a resposta', async () => {
    const path = await root();
    const events: AuditInput[] = [];
    const audit = (event: AuditInput) => { events.push(event); };
    const store = new DirectorStore(join(path, 'directors.json'), audit);
    const first = director(store, 'ATLAS');
    const second = director(store, 'ORION');
    const inbox = new DirectorInbox(join(path, 'inbox.json'));
    expect(applyInboxCommand(inbox, store, first, { action: 'enqueue', key: 'pedido1', text: 'Investigue a lentidão' }, audit)).toBe(true);
    expect(applyInboxCommand(inbox, store, first, { action: 'claim', key: 'pedido1' }, audit)).toBe(true);
    expect(applyInboxCommand(inbox, store, first, { action: 'handoff', key: 'pedido1', targetId: second, text: 'Investigue a lentidão' }, audit)).toBe(true);
    expect(applyInboxCommand(inbox, store, first, { action: 'complete', key: 'pedido1', deferReturn: true }, audit)).toBe(true);
    const child = inbox.list(second)[0];
    expect(child.trace).toBe('pedido1');
    expect(applyInboxCommand(inbox, store, second, { action: 'claim', key: child.id }, audit)).toBe(true);
    expect(events.some(e => e.kind === 'delivered')).toBe(false);
    expect(applyInboxCommand(inbox, store, second, { action: 'complete', key: child.id, text: 'Causa identificada.' }, audit)).toBe(true);
    expect(events).toContainEqual(expect.objectContaining({ kind: 'delivered', trace: 'pedido1', target: 'CEO' }));
    const reloaded = new DirectorStore(join(path, 'directors.json'));
    expect(reloaded.get(first)?.thread.at(-1)).toMatchObject({ text: 'Causa identificada.', trace: 'pedido1' });
  });

  it('não confirma retorno se a conversa não puder ser gravada', async () => {
    const path = await root();
    const events: AuditInput[] = [];
    const store = new DirectorStore(path, event => { events.push(event); }); // diretório no lugar do arquivo
    const id = director(store, 'ATLAS');
    expect(store.append(id, { role: 'director', kind: 'return', text: 'Resposta', trace: 'pedido1' })).toBeUndefined();
    expect(store.get(id)?.thread).toHaveLength(0);
    expect(events.some(e => e.kind === 'delivered' || e.kind === 'reported')).toBe(false);
  });
});
