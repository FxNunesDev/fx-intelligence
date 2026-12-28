import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkerManager } from './manager';
import { workerCommandKind } from './gateway';

const roots: string[] = [];
async function makeFile(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'fx-worker-automation-'));
  roots.push(root);
  return join(root, 'fx-workers.json');
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('protocolo de automações dos Workers', () => {
  it('AUT-W01: gateway reconhece os comandos novos e continua recusando comando arbitrário', () => {
    expect(workerCommandKind('automation-list')).toBe(true);
    expect(workerCommandKind('automation-info')).toBe(true);
    expect(workerCommandKind('automation-refresh')).toBe(true);
    expect(workerCommandKind('evidence-check')).toBe(true);
    expect(workerCommandKind('powershell')).toBe(false);
    expect(workerCommandKind('exec')).toBe(false);
    expect(workerCommandKind('setup-claude-credentials')).toBe(false);
  });

  it('AUT-W02: enqueue/poll/respond funciona para automation-list sem mudar o protocolo existente', async () => {
    let clock = 1_700_000_000_000;
    const manager = new WorkerManager(await makeFile(), { now: () => clock });
    manager.setGateway({ available: true, url: 'https://note.tail.ts.net:4752' });
    const address = '100.64.0.10';
    const pair = manager.createPair({ id: 'nodekey:1', name: 'SRV', address, dnsName: 'srv.tail.ts.net' });
    const paired = manager.pair({ code: pair.code, nodeId: 'nodekey:1', name: 'SRV', os: 'Windows', version: '1.1.77', opencode: '2.x' }, address)!;
    const worker = manager.authenticate(paired.workerId, paired.token, address)!;
    manager.heartbeat(worker, { version: '1.1.77', opencode: '2.x' });

    const pending = manager.enqueue(paired.workerId, 'automation-list', { mode: 'status' }, 5_000);
    const commands = await manager.poll(paired.workerId, 0);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ kind: 'automation-list', payload: { mode: 'status' } });
    expect(manager.respond(commands[0].id, { ok: true, tasks: [], collectedAt: clock })).toBe(true);
    await expect(pending).resolves.toEqual({ ok: true, tasks: [], collectedAt: clock });

    const infoPending = manager.enqueue(paired.workerId, 'automation-info', { taskName: 'Rotina', taskPath: '\\FX\\' }, 5_000);
    const infoCommands = await manager.poll(paired.workerId, 0);
    expect(infoCommands[0].kind).toBe('automation-info');
    manager.respond(infoCommands[0].id, { ok: true, task: { taskName: 'Rotina' } });
    await expect(infoPending).resolves.toMatchObject({ ok: true, task: { taskName: 'Rotina' } });

    const evidencePending = manager.enqueue(paired.workerId, 'evidence-check', { tasks: [{ taskName: 'Rotina', taskPath: '\\FX\\', criteria: [] }] }, 5_000);
    const evidenceCommands = await manager.poll(paired.workerId, 0);
    expect(evidenceCommands[0].kind).toBe('evidence-check');
    manager.respond(evidenceCommands[0].id, { ok: true, results: [] });
    await expect(evidencePending).resolves.toMatchObject({ ok: true, results: [] });
  });
});
