import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MEETING_FILE_VERSION,
  MEETING_MAX_MESSAGES,
  emptyCostSummary,
  normalizeStoredLimits,
  type MeetingRecord,
} from '../../shared/meetings';
import { MeetingStore, sanitizeMeeting } from './store';

const dirs: string[] = [];
function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fx-meetings-store-'));
  dirs.push(dir);
  return join(dir, 'meetings.json');
}
function meeting(id: string, over: Partial<MeetingRecord> = {}): MeetingRecord {
  const now = 1_700_000_000_000;
  return {
    version: MEETING_FILE_VERSION,
    id,
    title: `Reunião ${id}`,
    createdBy: 'human',
    createdAt: now,
    updatedAt: now,
    status: 'draft',
    phase: 'opening',
    currentRound: 0,
    agenda: { objective: 'Objetivo', topics: ['Tópico'], successCriteria: [], constraints: [], requiredOutputs: ['propostas'] },
    limits: normalizeStoredLimits(undefined),
    costPolicy: 'free-only',
    participants: [],
    contextRequests: [],
    messages: [],
    proposals: [],
    divergences: [],
    decisions: [],
    actions: [],
    approvals: [],
    cost: emptyCostSummary(),
    ...over,
  };
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('MeetingStore', () => {
  it('MR-ST01: persiste atomicamente e recarrega o registro', () => {
    const file = tempFile();
    const store = new MeetingStore(file);
    store.add(meeting('m1', {
      title: 'Alinhamento',
      proposals: [{ id: 'p1', round: 1, authorParticipantId: 'x', title: 'P', text: 'T', status: 'open' }],
    }));
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { version: number; meetings: MeetingRecord[] };
    expect(raw.version).toBe(MEETING_FILE_VERSION);
    expect(raw.meetings).toHaveLength(1);
    const again = new MeetingStore(file);
    expect(again.get('m1')).toMatchObject({ title: 'Alinhamento', proposals: [{ id: 'p1' }] });
    expect(again.list()[0]).toMatchObject({ id: 'm1', proposalCount: 1, status: 'draft' });
  });

  it('MR-ST02: carga tolerante ignora lixo e normaliza campos inválidos', () => {
    const file = tempFile();
    writeFileSync(file, JSON.stringify({
      version: 1,
      meetings: [
        meeting('ok', { limits: { maxRounds: 999 } as never }),
        { id: 'sem-titulo' },
        null,
        { id: 'sem-agenda', title: 'X' },
      ],
    }), 'utf8');
    const store = new MeetingStore(file);
    expect(store.list().map((m) => m.id)).toEqual(['ok']);
    expect(store.get('ok')?.limits.maxRounds).toBe(3);
    writeFileSync(file, '{ arquivo corrompido', 'utf8');
    expect(() => new MeetingStore(file)).not.toThrow();
    expect(new MeetingStore(file).list()).toEqual([]);
  });

  it('MR-ST03: limita mensagens, valida e arquiva sem apagar', () => {
    const file = tempFile();
    const messages = Array.from({ length: MEETING_MAX_MESSAGES + 25 }, (_, i) => ({
      id: `m${i}`, meetingId: 'big', round: 1, phase: 'round' as const, role: 'participant' as const,
      kind: 'argument' as const, text: `fala ${i}`, at: i,
    }));
    const store = new MeetingStore(file);
    store.add(meeting('big', { messages }));
    expect(store.get('big')?.messages.length).toBe(MEETING_MAX_MESSAGES);
    expect(store.get('big')?.messages[0].text).toBe('fala 25');
    store.add(meeting('closed', { status: 'closed', closedAt: 10 }));
    store.archive('closed', 20);
    expect(store.list().map((m) => m.id)).toEqual(['big']);
    expect(store.list({ includeArchived: true }).map((m) => m.id)).toContain('closed');
    expect(store.get('closed')?.archivedAt).toBe(20);
    // Reabrir do disco preserva arquivamento lógico.
    expect(new MeetingStore(file).get('closed')?.status).toBe('closed');
  });

  it('MR-ST04: ao atingir o teto arquiva a reunião encerrada mais antiga sem apagar', () => {
    const file = tempFile();
    const meetings = Array.from({ length: 200 }, (_, i) => meeting(`m${String(i).padStart(3, '0')}`, {
      status: 'closed',
      createdAt: 1000 + i,
      updatedAt: 1000 + i,
      closedAt: 1000 + i,
    }));
    writeFileSync(file, JSON.stringify({ version: 1, meetings }), 'utf8');
    const store = new MeetingStore(file);
    store.add(meeting('novo', { createdAt: 5000, updatedAt: 5000 }));
    expect(store.count(true)).toBe(201);
    expect(store.get('m000')?.archivedAt).toBeDefined();
    expect(store.count(false)).toBe(200);
    // Se todas estiverem ativas (não encerradas), recusa em vez de apagar.
    writeFileSync(file, JSON.stringify({
      version: 1,
      meetings: Array.from({ length: 200 }, (_, i) => meeting(`a${i}`, { status: 'running' })),
    }), 'utf8');
    const busy = new MeetingStore(file);
    expect(() => busy.add(meeting('outra'))).toThrow(/Limite de reuniões/);
  });

  it('MR-ST05: sanitização rejeita participante/proposta inválidos e preserva dados bons', () => {
    const sanitized = sanitizeMeeting({
      id: 'x',
      title: 'X',
      agenda: { objective: 'O', topics: ['T'] },
      participants: [{ id: 'p1', kind: 'director', refId: 'd', name: 'N', pc: 'local', project: 'C:/p' }, { id: '' }],
      proposals: [{ id: 'pr', round: 1, authorParticipantId: 'p1', title: 'T', text: 'X', status: 'open' }],
      decisions: [{ id: 'd1', title: 'D', text: 'T', status: 'proposed' }],
    });
    expect(sanitized?.participants).toHaveLength(1);
    expect(sanitized?.proposals).toHaveLength(1);
    expect(sanitized?.decisions[0]).toMatchObject({ requiresHumanApproval: true, status: 'proposed' });
    expect(sanitized?.messages).toEqual([]);
  });
});
