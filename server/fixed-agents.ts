// Agentes fixos: identidade estável (nome/projeto/diretor) com sessão atual renovável.
// A renovação arquiva a sessão antiga e cria uma nova com resumo de passagem, preservando o total gasto.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type FixedAgentRef =
  | { kind: 'fx'; workerId: string; taskId: string; sessionId?: string }
  | { kind: 'local-opencode'; sessionId: string; agentId?: string };

export interface FixedAgentRenewal {
  at: number;
  oldRef: FixedAgentRef;
  newRef: FixedAgentRef;
  summary: string;
  oldCost: number;
  oldTokensIn: number;
  oldTokensOut: number;
}

export interface FixedAgentRecord {
  id: string;
  name: string;
  look?: 'f' | 'm';
  pc: string;
  project: string;
  directorId?: string;
  direct: FixedAgentRef;
  delegation?: FixedAgentRef;
  carriedCost?: number;
  carriedTokensIn?: number;
  carriedTokensOut?: number;
  policy?: { autoRenew?: boolean; maxTokens?: number; maxTurns?: number };
  lastRenewal?: FixedAgentRenewal;
  createdAt: number;
  updatedAt: number;
}

export interface FixedAgentView extends FixedAgentRecord {
  currentCost: number;
  currentTokensIn: number;
  currentTokensOut: number;
  totalCost: number;
  totalTokensIn: number;
  totalTokensOut: number;
}

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}
function refOf(raw: unknown): FixedAgentRef | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  if (value.kind === 'fx') {
    const workerId = clean(value.workerId, 120);
    const taskId = clean(value.taskId, 120);
    if (!workerId || !taskId) return undefined;
    return { kind: 'fx', workerId, taskId, ...(clean(value.sessionId, 200) ? { sessionId: clean(value.sessionId, 200) } : {}) };
  }
  if (value.kind === 'local-opencode') {
    const sessionId = clean(value.sessionId, 300);
    if (!sessionId) return undefined;
    return { kind: 'local-opencode', sessionId, ...(clean(value.agentId, 300) ? { agentId: clean(value.agentId, 300) } : {}) };
  }
  return undefined;
}
function renewalOf(raw: unknown): FixedAgentRenewal | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const oldRef = refOf(value.oldRef);
  const newRef = refOf(value.newRef);
  if (!oldRef || !newRef) return undefined;
  return {
    at: num(value.at), oldRef, newRef, summary: clean(value.summary, 20_000),
    oldCost: num(value.oldCost), oldTokensIn: num(value.oldTokensIn), oldTokensOut: num(value.oldTokensOut),
  };
}
function parse(raw: unknown): FixedAgentRecord | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const id = clean(value.id, 120);
  const name = clean(value.name, 80);
  const pc = clean(value.pc, 120);
  const project = clean(value.project, 2_000);
  const direct = refOf(value.direct);
  if (!id || !name || !pc || !project || !direct) return undefined;
  const policyRaw = value.policy && typeof value.policy === 'object' ? value.policy as Record<string, unknown> : {};
  const policy: FixedAgentRecord['policy'] = {};
  if (policyRaw.autoRenew === true) policy.autoRenew = true;
  if (typeof policyRaw.maxTokens === 'number' && Number.isFinite(policyRaw.maxTokens)) policy.maxTokens = Math.max(1_000, Math.trunc(policyRaw.maxTokens));
  if (typeof policyRaw.maxTurns === 'number' && Number.isFinite(policyRaw.maxTurns)) policy.maxTurns = Math.max(1, Math.trunc(policyRaw.maxTurns));
  return {
    id, name, pc, project, direct,
    ...(value.look === 'f' || value.look === 'm' ? { look: value.look } : {}),
    ...(clean(value.directorId, 120) ? { directorId: clean(value.directorId, 120) } : {}),
    ...(refOf(value.delegation) ? { delegation: refOf(value.delegation) } : {}),
    ...(num(value.carriedCost) ? { carriedCost: num(value.carriedCost) } : {}),
    ...(num(value.carriedTokensIn) ? { carriedTokensIn: num(value.carriedTokensIn) } : {}),
    ...(num(value.carriedTokensOut) ? { carriedTokensOut: num(value.carriedTokensOut) } : {}),
    ...(Object.keys(policy).length ? { policy } : {}),
    ...(renewalOf(value.lastRenewal) ? { lastRenewal: renewalOf(value.lastRenewal) } : {}),
    createdAt: num(value.createdAt) || Date.now(),
    updatedAt: num(value.updatedAt) || Date.now(),
  };
}

export interface FixedAgentSettings {
  autoFixNewProjects: boolean;
  autoFixSince?: number;
}

export class FixedAgentStore {
  private records = new Map<string, FixedAgentRecord>();
  private autoFixNewProjects = false;
  private autoFixSince?: number;

  constructor(private readonly file?: string) { this.load(); }

  list(): FixedAgentRecord[] {
    return [...this.records.values()].sort((a, b) => a.createdAt - b.createdAt).map((record) => structuredClone(record));
  }
  get(id: string): FixedAgentRecord | undefined {
    const record = this.records.get(id);
    return record ? structuredClone(record) : undefined;
  }
  settings(): FixedAgentSettings {
    return { autoFixNewProjects: this.autoFixNewProjects, ...(this.autoFixSince ? { autoFixSince: this.autoFixSince } : {}) };
  }
  setAutoFix(enabled: boolean): FixedAgentSettings {
    if (enabled && !this.autoFixNewProjects) this.autoFixSince = Date.now();
    if (!enabled) delete this.autoFixSince;
    this.autoFixNewProjects = enabled;
    this.persist();
    return this.settings();
  }
  remove(id: string): boolean {
    if (!this.records.delete(id)) return false;
    this.persist();
    return true;
  }
  create(raw: unknown): FixedAgentRecord | undefined {
    const record = parse({ ...(raw && typeof raw === 'object' ? raw as object : {}), createdAt: Date.now(), updatedAt: Date.now() });
    if (!record) return undefined;
    this.records.set(record.id, record);
    this.persist();
    return structuredClone(record);
  }
  update(id: string, patch: Partial<FixedAgentRecord>): FixedAgentRecord | undefined {
    const current = this.records.get(id);
    if (!current) return undefined;
    const merged = parse({ ...current, ...patch, id: current.id, createdAt: current.createdAt, updatedAt: Date.now() });
    if (!merged) return undefined;
    this.records.set(id, merged);
    this.persist();
    return structuredClone(merged);
  }
  private load(): void {
    if (!this.file) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '')) as {
        agents?: unknown[]; settings?: { autoFixNewProjects?: unknown; autoFixSince?: unknown };
      };
      for (const item of raw.agents ?? []) {
        const record = parse(item);
        if (record) this.records.set(record.id, record);
      }
      this.autoFixNewProjects = raw.settings?.autoFixNewProjects === true;
      if (typeof raw.settings?.autoFixSince === 'number' && Number.isFinite(raw.settings.autoFixSince)) this.autoFixSince = raw.settings.autoFixSince;
    } catch { /* arquivo novo */ }
  }
  private persist(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, agents: this.list(), settings: this.settings() }, null, 2), 'utf8');
      renameSync(temp, this.file);
    } catch { /* estado auxiliar */ }
  }
}
