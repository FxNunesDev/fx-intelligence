import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setQuiet } from '../log';
import { KnownRoomsStore } from './known-rooms';
import { NameStore } from './names';
import { Office } from './office';

setQuiet(true);

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function officeWithRooms(file: string | null) {
  const known = new KnownRoomsStore(file);
  known.load();
  let clock = 1_000_000;
  const office = new Office({
    names: new NameStore(null),
    knownRooms: known,
    version: 't',
    startedAt: clock,
    accounts: () => [],
    sources: () => [],
    accountName: () => undefined,
    now: () => clock,
  });
  return { office, known, advance: (ms: number) => (clock += ms) };
}

describe('salas fixas', () => {
  it('persiste as salas criadas e uma sala vazia continua montada depois que o agente sai', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fx-known-rooms-'));
    dirs.push(dir);
    const file = join(dir, 'office-rooms.json');
    const { office, known, advance } = officeWithRooms(file);
    office.addMain({ id: 'opencode:s1', provider: 'opencode', account: 'opencode', sessionId: 's1', cwd: '/projetos/alfa', role: 'Agente', startedAt: 1, status: 'working' });
    expect(office.commit().snapshot.rooms.map((r) => r.id)).toEqual(['/projetos/alfa']);

    const noticesBefore = office.commit().notices.length;
    office.closeMain('opencode:s1', { quiet: true });
    advance(60_000);
    office.tick();
    const after = office.commit();
    expect(after.snapshot.agents).toHaveLength(0);
    expect(after.snapshot.rooms.map((r) => r.id)).toEqual(['/projetos/alfa']);
    expect(after.notices.slice(noticesBefore).some((n) => n.text.includes('encerrou a sessão'))).toBe(false);

    // Outro processo (reinício) carrega o arquivo e as salas continuam montadas, mesmo sem agentes.
    const again = officeWithRooms(file);
    expect(again.office.commit().snapshot.rooms.map((r) => r.id)).toEqual(['/projetos/alfa']);
    expect(known.list().map((r) => r.id)).toEqual(['/projetos/alfa']);
  });
});
