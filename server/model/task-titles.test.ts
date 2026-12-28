import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_TASK_TITLE, TaskTitleStore } from './task-titles';

const roots: string[] = [];
async function makeFile() {
  const root = await mkdtemp(join(tmpdir(), 'fx-task-titles-'));
  roots.push(root);
  return join(root, 'local-task-titles.json');
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('títulos de tarefas locais', () => {
  it('TITLE-01: salva, normaliza espaços, recarrega e busca por sessionId ou agentId', async () => {
    const file = await makeFile();
    const store = new TaskTitleStore(file);
    expect(store.set('ses_1', '  Revisar   notas  ')).toEqual({ ok: true, title: 'Revisar notas' });
    expect(store.get('ses_1')).toBe('Revisar notas');
    expect(store.get(undefined, 'ses_1')).toBe('Revisar notas');
    expect(store.get('outro')).toBeUndefined();

    const reloaded = new TaskTitleStore(file);
    reloaded.load();
    expect(reloaded.get('ses_1')).toBe('Revisar notas');
  });

  it('TITLE-02: vazio remove o override e restaura o padrão; título longo demais é recusado', async () => {
    const store = new TaskTitleStore(await makeFile());
    store.set('ses_1', 'Personalizado');
    expect(store.set('ses_1', '   ')).toEqual({ ok: true });
    expect(store.get('ses_1')).toBeUndefined();
    const tooLong = store.set('ses_1', 'x'.repeat(MAX_TASK_TITLE + 1));
    expect(tooLong.ok).toBe(false);
    expect(store.set('', 'abc').ok).toBe(false);
  });
});
