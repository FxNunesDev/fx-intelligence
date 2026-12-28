// Catálogo de perfis e ledger de invocações de especialistas sob demanda.
// Arquivo local atômico (data/specialists.json), sem segredos; perfis nascem desabilitados.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  isSpecialistLocked,
  normalizeCostPolicy,
  normalizeProjectKey,
  normalizeSpecialistRole,
  specialistEffectiveMode,
  type SpecialistEngine,
  type SpecialistInvocation,
  type SpecialistProfile,
  type SpecialistProfileAuditAction,
  type SpecialistProfileAuditChange,
  type SpecialistProfileAuditEntry,
  type SpecialistProjectProposal,
} from '../../shared/specialists';
import { tr } from '../../shared/i18n';

export class SpecialistError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'SpecialistError';
  }
}

export const SPECIALISTS_FILE_VERSION = 1;
const MAX_PROFILES = 100;
const MAX_INVOCATIONS = 500;
const ID_RE = /^[a-z0-9][a-z0-9_-]{1,59}$/;

interface StoredState {
  version: number;
  profiles: SpecialistProfile[];
  invocations: SpecialistInvocation[];
  audit?: SpecialistProfileAuditEntry[];
  proposals?: SpecialistProjectProposal[];
}

const MAX_PROFILE_AUDIT = 500;
const SENSITIVE_PROFILE_FIELDS = ['engine', 'modelID', 'providerID', 'costPolicy', 'allowedPcs', 'allowedProjects'] as const;

function auditValue(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (Array.isArray(value)) return value.join('\n');
  if (typeof value === 'string') return value || undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

function profileAuditSnapshot(profile: SpecialistProfile): Record<string, unknown> {
  return {
    name: profile.name,
    role: profile.role,
    description: profile.description,
    charter: profile.charter,
    enabled: profile.enabled,
    engine: profile.engine,
    modelID: profile.modelID,
    providerID: profile.providerID ?? '',
    effort: profile.effort,
    mode: profile.mode,
    costPolicy: profile.costPolicy,
    allowedPcs: profile.allowedPcs,
    allowedProjects: profile.allowedProjects,
    maxRounds: profile.maxRounds,
    maxParallel: profile.maxParallel,
    timeoutMs: profile.timeoutMs,
    maxCostUsd: profile.maxCostUsd ?? '',
    maxTokensIn: profile.maxTokensIn ?? '',
    maxTokensOut: profile.maxTokensOut ?? '',
    ephemeral: profile.ephemeral,
    reuseWindowMs: profile.reuseWindowMs ?? '',
  };
}

function profileAuditChanges(previous: SpecialistProfile | undefined, next: SpecialistProfile): SpecialistProfileAuditChange[] {
  const before = previous ? profileAuditSnapshot(previous) : {};
  const after = profileAuditSnapshot(next);
  const changes: SpecialistProfileAuditChange[] = [];
  for (const [field, value] of Object.entries(after)) {
    const from = auditValue(before[field]);
    const to = auditValue(value);
    if (from === to) continue;
    changes.push({ field, ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) });
  }
  return changes;
}

/** Campos sensíveis: alteração em perfil habilitado exige confirmação explícita (UI/servidor). */
export function sensitiveSpecialistProfileChanges(previous: SpecialistProfile, next: SpecialistProfile): SpecialistProfileAuditChange[] {
  const sensitive = new Set<string>(SENSITIVE_PROFILE_FIELDS);
  return profileAuditChanges(previous, next).filter((change) => sensitive.has(change.field));
}

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function cleanText(value: unknown, max: number): string | undefined {
  const text = clean(value, max);
  return text || undefined;
}

function cleanList(value: unknown, maxItems: number, maxLen: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.flatMap((item) => {
    const text = clean(item, maxLen);
    return text ? [text] : [];
  });
  return [...new Set(out)].slice(0, maxItems);
}

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function optionalPositive(value: unknown, max: number): number | undefined {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN;
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.max(0.000001, Math.min(max, n));
}

function slugify(value: string): string {
  const base = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return base.length >= 2 ? base : `especialista-${Date.now().toString(36)}`;
}

export interface SpecialistProfileDraft {
  id?: string;
  name?: string;
  role?: unknown;
  description?: string;
  charter?: string;
  enabled?: boolean;
  allowedPcs?: unknown;
  allowedProjects?: unknown;
  engine?: unknown;
  modelID?: string;
  providerID?: string;
  effort?: string;
  mode?: unknown;
  costPolicy?: unknown;
  maxRounds?: number;
  maxParallel?: number;
  timeoutMs?: number;
  maxCostUsd?: number;
  maxTokensIn?: number;
  maxTokensOut?: number;
  ephemeral?: boolean;
  reuseWindowMs?: number;
}

export function sanitizeSpecialistProfile(raw: SpecialistProfileDraft, existing?: SpecialistProfile, now = Date.now()): SpecialistProfile {
  return sanitizeProfile(raw, existing, now);
}

function sanitizeProfile(raw: SpecialistProfileDraft, existing?: SpecialistProfile, now = Date.now()): SpecialistProfile {
  const role = normalizeSpecialistRole(raw.role ?? existing?.role);
  if (!role) throw new SpecialistError(400, tr('Papel de especialista inválido (use investigacao, implementacao ou revisao).'));
  const engineRaw = raw.engine ?? existing?.engine;
  if (engineRaw !== 'codex' && engineRaw !== 'opencode') throw new SpecialistError(400, tr('Motor do especialista inválido (use codex ou opencode).'));
  const engine = engineRaw as SpecialistEngine;
  const allowedPcs = cleanList(raw.allowedPcs, 40, 120) ?? existing?.allowedPcs ?? [];
  const allowedProjects = cleanList(raw.allowedProjects, 80, 2_000) ?? existing?.allowedProjects ?? [];
  const name = clean(raw.name ?? existing?.name, 120);
  if (!name) throw new SpecialistError(400, tr('Informe o nome do especialista.'));
  const modelID = clean(raw.modelID ?? existing?.modelID, 200);
  if (!modelID) throw new SpecialistError(400, tr('Informe o modelo do especialista.'));
  const enabled = raw.enabled === undefined ? (existing?.enabled ?? false) : raw.enabled === true;
  if (enabled && (!allowedPcs.length || !allowedProjects.length)) {
    throw new SpecialistError(400, tr('Perfil habilitado precisa de PCs e projetos autorizados.'));
  }
  const policyRaw = normalizeCostPolicy(raw.costPolicy ?? existing?.costPolicy);
  if (engine === 'codex') {
    if (policyRaw && policyRaw !== 'codex-plan') throw new SpecialistError(400, tr('Codex por assinatura usa costPolicy codex-plan.'));
  } else if (policyRaw === 'codex-plan') {
    throw new SpecialistError(400, tr('codex-plan só é válido para o motor codex.'));
  }
  const costPolicy = engine === 'codex' ? 'codex-plan' : (policyRaw ?? 'free-only');
  const mode = specialistEffectiveMode(role, raw.mode === 'plan' || raw.mode === 'build' ? raw.mode : existing?.mode);
  const idRaw = clean(raw.id ?? existing?.id, 60);
  const id = existing?.id ?? (idRaw && ID_RE.test(idRaw) ? idRaw : slugify(name));
  return {
    id,
    name,
    role,
    description: clean(raw.description ?? existing?.description, 4_000),
    charter: clean(raw.charter ?? existing?.charter, 12_000),
    enabled,
    allowedPcs,
    allowedProjects,
    engine,
    modelID,
    ...(cleanText(raw.providerID ?? existing?.providerID, 120) ? { providerID: clean(raw.providerID ?? existing?.providerID, 120) } : {}),
    effort: clean(raw.effort ?? existing?.effort, 40) || 'default',
    mode,
    costPolicy,
    maxRounds: boundedInt(raw.maxRounds ?? existing?.maxRounds, 1, 1, 5),
    maxParallel: boundedInt(raw.maxParallel ?? existing?.maxParallel, 1, 1, 10),
    timeoutMs: boundedInt(raw.timeoutMs ?? existing?.timeoutMs, 30 * 60_000, 1_000, 30 * 60_000),
    ...(optionalPositive(raw.maxCostUsd ?? existing?.maxCostUsd, 10_000) !== undefined ? { maxCostUsd: optionalPositive(raw.maxCostUsd ?? existing?.maxCostUsd, 10_000) } : {}),
    ...(optionalPositive(raw.maxTokensIn ?? existing?.maxTokensIn, 100_000_000) !== undefined ? { maxTokensIn: optionalPositive(raw.maxTokensIn ?? existing?.maxTokensIn, 100_000_000) } : {}),
    ...(optionalPositive(raw.maxTokensOut ?? existing?.maxTokensOut, 100_000_000) !== undefined ? { maxTokensOut: optionalPositive(raw.maxTokensOut ?? existing?.maxTokensOut, 100_000_000) } : {}),
    ephemeral: raw.ephemeral === undefined ? (existing?.ephemeral ?? true) : raw.ephemeral === true,
    ...(raw.reuseWindowMs ?? existing?.reuseWindowMs ? { reuseWindowMs: boundedInt(raw.reuseWindowMs ?? existing?.reuseWindowMs, 0, 0, 7 * 86_400_000) } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

function sanitizeInvocation(raw: SpecialistInvocation): SpecialistInvocation {
  return {
    ...raw,
    project: clean(raw.project, 2_000),
    projectName: clean(raw.projectName, 300) || raw.project,
    ...(raw.projectId ? { projectId: clean(raw.projectId, 120) } : {}),
    ...(raw.locationId ? { locationId: clean(raw.locationId, 120) } : {}),
    ...(raw.computerId ? { computerId: clean(raw.computerId, 120) } : {}),
    ...(raw.integrationMode === 'catalog' || raw.integrationMode === 'legacy' ? { integrationMode: raw.integrationMode } : {}),
    requestText: clean(raw.requestText, 4_000),
    objective: clean(raw.objective, 20_000),
    knowledgeReferences: Array.isArray(raw.knowledgeReferences)
      ? raw.knowledgeReferences.filter(p => typeof p === 'string' && !/^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(p))
        .slice(0, 3).map(p => clean(p, 600)) : undefined,
    modelID: clean(raw.modelID, 200),
    effort: clean(raw.effort, 40) || 'default',
    profileId: clean(raw.profileId, 60),
    profileName: clean(raw.profileName, 120),
    directorId: clean(raw.directorId, 120),
    pc: clean(raw.pc, 120),
    ...(raw.pcName ? { pcName: clean(raw.pcName, 120) } : {}),
    lockKey: clean(raw.lockKey, 500),
    ...(raw.targetKey ? { targetKey: clean(raw.targetKey, 500) } : {}),
    ...(raw.targetName ? { targetName: clean(raw.targetName, 200) } : {}),
    ...(raw.workerId ? { workerId: clean(raw.workerId, 120) } : {}),
    ...(raw.taskId ? { taskId: clean(raw.taskId, 120) } : {}),
    ...(raw.sessionId ? { sessionId: clean(raw.sessionId, 300) } : {}),
    ...(raw.threadId ? { threadId: clean(raw.threadId, 300) } : {}),
    ...(raw.summary ? { summary: clean(raw.summary, 4_000) } : {}),
    ...(raw.result ? { result: clean(raw.result, 80_000) } : {}),
    ...(raw.error ? { error: clean(raw.error, 2_000) } : {}),
    ...(raw.cancelError ? { cancelError: clean(raw.cancelError, 2_000) } : {}),
    ...(raw.pendingReason ? { pendingReason: clean(raw.pendingReason, 2_000) } : {}),
    ...(raw.nextStep ? { nextStep: clean(raw.nextStep, 4_000) } : {}),
    ...(typeof raw.executionPending === 'boolean' ? { executionPending: raw.executionPending } : {}),
    ...(typeof raw.cancelRequestedAt === 'number' && Number.isFinite(raw.cancelRequestedAt) ? { cancelRequestedAt: raw.cancelRequestedAt } : {}),
    ...(typeof raw.cancelFailed === 'boolean' ? { cancelFailed: raw.cancelFailed } : {}),
    ...(typeof raw.interruptSupported === 'boolean' ? { interruptSupported: raw.interruptSupported } : {}),
    ...(typeof raw.terminationConfirmed === 'boolean' ? { terminationConfirmed: raw.terminationConfirmed } : {}),
    ...(typeof raw.timedOutAt === 'number' && Number.isFinite(raw.timedOutAt) ? { timedOutAt: raw.timedOutAt } : {}),
    ...(typeof raw.lateResultIgnored === 'boolean' ? { lateResultIgnored: raw.lateResultIgnored } : {}),
  };
}

export class SpecialistStore {
  private profiles = new Map<string, SpecialistProfile>();
  private invocations: SpecialistInvocation[] = [];
  private audit: SpecialistProfileAuditEntry[] = [];
  private proposals: SpecialistProjectProposal[] = [];
  private readonly now: () => number;
  private readonly auditSink?: AuditSink;
  private readonly complete?: CompletionSink;

  constructor(
    private readonly file?: string,
    opts: { now?: () => number; audit?: AuditSink; complete?: CompletionSink } = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.auditSink = opts.audit;
    this.complete = opts.complete;
    this.load();
  }

  listProfiles(): SpecialistProfile[] {
    return [...this.profiles.values()].map((item) => structuredClone(item)).sort((a, b) => a.name.localeCompare(b.name));
  }

  listProposals(): SpecialistProjectProposal[] {
    return this.proposals.map((item) => structuredClone(item));
  }

  createProposal(raw: Record<string, unknown>): SpecialistProjectProposal {
    if (this.proposals.length >= 200) throw new SpecialistError(409, tr('Limite de propostas atingido.'));
    const name = clean(raw.name, 120);
    const objective = clean(raw.objective, 4_000);
    const role = normalizeSpecialistRole(raw.role);
    if (!name || !objective || !role) throw new SpecialistError(400, tr('Informe nome, objetivo e papel da proposta.'));
    const at = this.now();
    const proposal: SpecialistProjectProposal = {
      id: `proposal_${at.toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
      name, objective, role, context: clean(raw.context, 8_000),
      actor: clean(raw.actor, 120) || 'operador-local', createdAt: at,
    };
    this.proposals.push(proposal);
    this.persist();
    return structuredClone(proposal);
  }

  removeProposal(id: string): boolean {
    const index = this.proposals.findIndex((item) => item.id === id);
    if (index < 0) return false;
    this.proposals.splice(index, 1);
    this.persist();
    return true;
  }

  getProfile(id: string): SpecialistProfile | undefined {
    const found = this.profiles.get(id);
    return found ? structuredClone(found) : undefined;
  }

  createProfile(raw: SpecialistProfileDraft, meta: { actor?: string } = {}): SpecialistProfile {
    if (this.profiles.size >= MAX_PROFILES) throw new SpecialistError(409, tr('Limite de perfis de especialista atingido.'));
    const now = this.now();
    const profile = sanitizeProfile({ ...raw, enabled: raw.enabled === true }, undefined, now);
    if (this.profiles.has(profile.id)) throw new SpecialistError(409, tr('Já existe um perfil com este identificador.'));
    this.profiles.set(profile.id, profile);
    this.pushProfileAudit(now, meta.actor, 'create', profile, profileAuditChanges(undefined, profile), false);
    this.persist();
    return structuredClone(profile);
  }

  updateProfile(id: string, patch: SpecialistProfileDraft, meta: { actor?: string; confirmSensitive?: boolean } = {}): SpecialistProfile {
    const existing = this.profiles.get(id);
    if (!existing) throw new SpecialistError(404, tr('Perfil de especialista não encontrado.'));
    const now = this.now();
    const updated = sanitizeProfile({ ...patch, id }, existing, now);
    const changes = profileAuditChanges(existing, updated);
    const sensitive = sensitiveSpecialistProfileChanges(existing, updated);
    if (existing.enabled && sensitive.length && meta.confirmSensitive !== true) {
      throw new SpecialistError(409, tr('Alterações sensíveis em perfil habilitado exigem confirmação explícita (modelo, política de custo ou escopo).'), {
        requiresConfirmation: true,
        changes: sensitive,
      });
    }
    if (!changes.length) return structuredClone(existing);
    const action: SpecialistProfileAuditAction = !existing.enabled && updated.enabled
      ? 'enable'
      : existing.enabled && !updated.enabled ? 'disable' : 'update';
    this.profiles.set(id, updated);
    this.pushProfileAudit(now, meta.actor, action, updated, changes, sensitive.length > 0 && meta.confirmSensitive === true);
    this.persist();
    return structuredClone(updated);
  }

  removeProfile(id: string, meta: { actor?: string } = {}): boolean {
    const existing = this.profiles.get(id);
    const removed = this.profiles.delete(id);
    if (removed) {
      if (existing) this.pushProfileAudit(this.now(), meta.actor, 'remove', existing, profileAuditChanges(existing, { ...existing, enabled: false }), false);
      this.persist();
    }
    return removed;
  }

  listProfileAudit(profileId?: string): SpecialistProfileAuditEntry[] {
    const items = profileId ? this.audit.filter((entry) => entry.profileId === profileId) : this.audit;
    return items.map((entry) => structuredClone(entry));
  }

  private pushProfileAudit(
    at: number,
    actorRaw: string | undefined,
    action: SpecialistProfileAuditAction,
    profile: SpecialistProfile,
    changes: SpecialistProfileAuditChange[],
    confirmedSensitive: boolean,
  ): void {
    const actor = clean(actorRaw, 120) || 'operador-local';
    const changedFields = changes.map((change) => change.field);
    const entry: SpecialistProfileAuditEntry = {
      id: `aud_${at.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      at,
      actor,
      action,
      profileId: profile.id,
      profileName: profile.name,
      summary: `${action === 'create' ? 'Perfil criado' : action === 'enable' ? 'Perfil habilitado' : action === 'disable' ? 'Perfil desabilitado' : action === 'remove' ? 'Perfil removido' : 'Perfil atualizado'}${changedFields.length ? ` (${changedFields.join(', ')})` : ''}.`,
      changes,
      confirmedSensitive,
    };
    this.audit.push(entry);
    if (this.audit.length > MAX_PROFILE_AUDIT) this.audit = this.audit.slice(-MAX_PROFILE_AUDIT);
  }

  listInvocations(filter: { directorId?: string; profileId?: string; status?: string } = {}): SpecialistInvocation[] {
    return this.invocations
      .filter((item) => (!filter.directorId || item.directorId === filter.directorId)
        && (!filter.profileId || item.profileId === filter.profileId)
        && (!filter.status || item.status === filter.status))
      .map((item) => structuredClone(item))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  getInvocation(id: string): SpecialistInvocation | undefined {
    const found = this.invocations.find((item) => item.id === id);
    return found ? structuredClone(found) : undefined;
  }

  addInvocation(invocation: SpecialistInvocation): SpecialistInvocation {
    const record = sanitizeInvocation({ ...invocation, createdAt: this.now(), updatedAt: this.now() });
    this.invocations.push(record);
    if (this.invocations.length > MAX_INVOCATIONS) {
      const active = this.invocations.filter((item) => isSpecialistLocked(item));
      const terminal = this.invocations.filter((item) => !isSpecialistLocked(item));
      this.invocations = [...active, ...terminal.slice(-(MAX_INVOCATIONS - active.length))].slice(-MAX_INVOCATIONS);
    }
    this.persist();
    this.auditSink?.({ area: 'specialist', kind: 'requested', reference: record.id, project: record.project,
      actor: record.directorId, target: record.profileName, summary: record.objective });
    return structuredClone(record);
  }

  updateInvocation(id: string, patch: Partial<SpecialistInvocation>): SpecialistInvocation | undefined {
    const index = this.invocations.findIndex((item) => item.id === id);
    if (index < 0) return undefined;
    const current = this.invocations[index];
    const merged = sanitizeInvocation({
      ...current,
      ...patch,
      id: current.id,
      createdAt: current.createdAt,
      updatedAt: this.now(),
    });
    this.invocations[index] = merged;
    this.persist();
    if (current.status !== merged.status) {
      if (merged.status === 'done') this.complete?.('specialist:' + merged.id);
      const kinds: Record<string, AuditKind | undefined> = { starting: 'forwarded', working: 'started', done: 'reported', failed: 'failed', cancelled: 'cancelled', 'timed-out': 'failed' };
      const kind = kinds[merged.status];
      if (kind) this.auditSink?.({ area: 'specialist', kind, reference: merged.id, project: merged.project,
        actor: merged.profileName, target: merged.directorId, summary: kind === 'reported' ? merged.result : undefined,
        reason: kind === 'failed' ? merged.status : undefined });
    }
    return structuredClone(merged);
  }

  activeInvocations(): SpecialistInvocation[] {
    return this.invocations.filter((item) => isSpecialistLocked(item)).map((item) => structuredClone(item));
  }

  spentSince(profileId: string, since: number): number {
    return this.invocations
      .filter((item) => item.profileId === profileId && item.createdAt >= since && typeof item.cost === 'number' && Number.isFinite(item.cost))
      .reduce((sum, item) => sum + (item.cost ?? 0), 0);
  }

  findReusableInvocation(profileId: string, pc: string, project: string, now: number): SpecialistInvocation | undefined {
    const projectKey = normalizeProjectKey(project);
    const candidates = this.invocations
      .filter((item) => item.profileId === profileId
        && item.pc === pc
        && normalizeProjectKey(item.project) === projectKey
        && !item.closedAt
        && item.executionPending !== true
        && (item.status === 'done' || item.status === 'failed')
        && (item.taskId || item.sessionId || item.threadId))
      .sort((a, b) => (b.finishedAt ?? b.updatedAt) - (a.finishedAt ?? a.updatedAt));
    return candidates[0] ? structuredClone(candidates[0]) : undefined;
  }

  private load(): void {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '')) as Partial<StoredState>;
      this.proposals = (Array.isArray(parsed.proposals) ? parsed.proposals : []).slice(0, 200).flatMap((item) => {
        if (!item || typeof item !== 'object') return [];
        const id = clean(item.id, 120), name = clean(item.name, 120), objective = clean(item.objective, 4_000);
        const role = normalizeSpecialistRole(item.role);
        if (!id || !name || !objective || !role || !Number.isFinite(item.createdAt)) return [];
        return [{ id, name, objective, role, context: clean(item.context, 8_000), actor: clean(item.actor, 120) || 'operador-local', createdAt: item.createdAt }];
      });
      for (const raw of Array.isArray(parsed.profiles) ? parsed.profiles : []) {
        if (!raw || typeof raw !== 'object') continue;
        try {
          const profile = sanitizeProfile(raw as SpecialistProfileDraft, undefined, Number(raw.createdAt) || this.now());
          this.profiles.set(profile.id, profile);
        } catch {
          // Um perfil inválido no arquivo não derruba os demais.
        }
      }
      for (const raw of Array.isArray(parsed.invocations) ? parsed.invocations : []) {
        if (raw && typeof raw === 'object' && typeof (raw as SpecialistInvocation).id === 'string') {
          this.invocations.push(sanitizeInvocation(raw as SpecialistInvocation));
        }
      }
      this.invocations = this.invocations.slice(-MAX_INVOCATIONS);
      this.audit = Array.isArray(parsed.audit)
        ? parsed.audit.flatMap((raw): SpecialistProfileAuditEntry[] => {
            if (!raw || typeof raw !== 'object') return [];
            const value = raw as unknown as Record<string, unknown>;
            const id = clean(value.id, 120);
            const profileId = clean(value.profileId, 60);
            const action = value.action === 'create' || value.action === 'update' || value.action === 'enable' || value.action === 'disable' || value.action === 'remove' ? value.action : undefined;
            if (!id || !profileId || !action) return [];
            const changes = Array.isArray(value.changes)
              ? value.changes.flatMap((change): SpecialistProfileAuditChange[] => {
                  if (!change || typeof change !== 'object') return [];
                  const c = change as Record<string, unknown>;
                  const field = clean(c.field, 80);
                  if (!field) return [];
                  return [{ field, ...(cleanText(c.from, 2_000) ? { from: cleanText(c.from, 2_000) } : {}), ...(cleanText(c.to, 2_000) ? { to: cleanText(c.to, 2_000) } : {}) }];
                }).slice(0, 80)
              : [];
            return [{
              id,
              at: typeof value.at === 'number' && Number.isFinite(value.at) ? value.at : this.now(),
              actor: clean(value.actor, 120) || 'operador-local',
              action,
              profileId,
              profileName: clean(value.profileName, 120) || profileId,
              summary: clean(value.summary, 500),
              changes,
              confirmedSensitive: value.confirmedSensitive === true,
            }];
          }).slice(-MAX_PROFILE_AUDIT)
        : [];
    } catch {
      // Arquivo novo/ilegível: começa vazio sem gravar por cima.
    }
  }

  private persist(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: SPECIALISTS_FILE_VERSION, profiles: this.listProfiles(), invocations: this.invocations, proposals: this.proposals, audit: this.audit.slice(-MAX_PROFILE_AUDIT) }, null, 2), 'utf8');
      renameSync(tmp, this.file);
    } catch {
      // Estado auxiliar: falha de disco não derruba o painel.
    }
  }
}
import type { CompletionSink } from '../notifications/completion-sound';
import type { AuditSink, AuditKind } from '../audit/journal';
