// Especialistas sob demanda do FX Intelligence: tipos, papéis, política de custo e retorno estruturado.
// Sem chamadas externas; o servidor é a fonte de verdade da autorização e do ledger.

export const SPECIALIST_ROLES = ['investigacao', 'implementacao', 'revisao'] as const;
export type SpecialistRole = typeof SPECIALIST_ROLES[number];

export const SPECIALIST_COST_POLICIES = ['free-only', 'paid-approval', 'codex-plan'] as const;
export type SpecialistCostPolicy = typeof SPECIALIST_COST_POLICIES[number];

export type SpecialistCostKind = 'free' | 'paid' | 'codex-plan' | 'unknown';
export type SpecialistEngine = 'codex' | 'opencode';

export type SpecialistStatus = 'proposed' | 'authorized' | 'starting' | 'working' | 'cancelling' | 'timed-out' | 'done' | 'failed' | 'cancelled';
export type SpecialistTargetKind = 'local-codex' | 'local-opencode' | 'fx';

/** Proposta de projeto novo, sem autorização de execução ou caminho operacional. */
export interface SpecialistProjectProposal {
  id: string;
  name: string;
  objective: string;
  context: string;
  role: SpecialistRole;
  actor: string;
  createdAt: number;
}

export const SPECIALIST_ACTIVE_STATUSES: readonly SpecialistStatus[] = ['proposed', 'authorized', 'starting', 'working', 'cancelling'];
export const SPECIALIST_TERMINAL_STATUSES: readonly SpecialistStatus[] = ['done', 'failed', 'cancelled', 'timed-out'];

/** Um alvo continua bloqueado enquanto houver execução pendente, mesmo após cancelamento/timeout pedido. */
export function isSpecialistLocked(invocation: Pick<SpecialistInvocation, 'status' | 'executionPending'>): boolean {
  return invocation.executionPending === true || (SPECIALIST_ACTIVE_STATUSES as readonly string[]).includes(invocation.status);
}

export interface SpecialistProfile {
  id: string;
  name: string;
  role: SpecialistRole;
  description: string;
  charter: string;
  /** Desligado por padrão; só perfis explicitamente habilitados podem ser convocados. */
  enabled: boolean;
  allowedPcs: string[];
  allowedProjects: string[];
  engine: SpecialistEngine;
  modelID: string;
  providerID?: string;
  effort: string;
  /** investigacao e revisao são sempre plan (somente leitura); implementacao aceita plan/build. */
  mode: 'plan' | 'build';
  costPolicy: SpecialistCostPolicy;
  maxRounds: number;
  maxParallel: number;
  timeoutMs: number;
  maxCostUsd?: number;
  maxTokensIn?: number;
  maxTokensOut?: number;
  ephemeral: boolean;
  reuseWindowMs?: number;
  createdAt: number;
  updatedAt: number;
}

export interface SpecialistCostEstimate {
  input?: number;
  output?: number;
}

export type SpecialistProfileAuditAction = 'create' | 'update' | 'enable' | 'disable' | 'remove';

export interface SpecialistProfileAuditChange {
  field: string;
  from?: string;
  to?: string;
}

/** Trilha de auditoria das alterações de perfis operacionais. */
export interface SpecialistProfileAuditEntry {
  id: string;
  at: number;
  actor: string;
  action: SpecialistProfileAuditAction;
  profileId: string;
  profileName: string;
  summary: string;
  changes: SpecialistProfileAuditChange[];
  confirmedSensitive: boolean;
}

export interface SpecialistInvocation {
  id: string;
  directorId: string;
  profileId: string;
  profileName: string;
  role: SpecialistRole;
  project: string;
  projectName: string;
  /** Identidade estável do Cadastro de Projetos (ausente em invocações antigas). */
  projectId?: string;
  locationId?: string;
  computerId?: string;
  /** Fluxo do encaminhamento: catálogo integrado ou legado. */
  integrationMode?: 'catalog' | 'legacy';
  pc: string;
  pcName?: string;
  parentDelegationId?: string;
  chainId?: string;
  delegationId?: string;
  lockKey: string;
  reuseFromInvocationId?: string;
  requestText: string;
  objective: string;
  /** Caminhos relativos das notas consultadas para esta convocação. */
  knowledgeReferences?: string[];
  mode: 'plan' | 'build';
  engine: SpecialistEngine;
  modelID: string;
  providerID?: string;
  effort: string;
  costPolicy: SpecialistCostPolicy;
  costKind: SpecialistCostKind;
  paidApproved: boolean;
  approvedBy?: string;
  approvedAt?: number;
  estimatedCost?: SpecialistCostEstimate;
  status: SpecialistStatus;
  targetKind?: SpecialistTargetKind;
  targetKey?: string;
  targetName?: string;
  workerId?: string;
  taskId?: string;
  sessionId?: string;
  threadId?: string;
  startedAt?: number;
  finishedAt?: number;
  closedAt?: number;
  /** true até a promise de execução do runtime terminar (inclusive após cancelar/timeout). */
  executionPending?: boolean;
  cancelRequestedAt?: number;
  cancelFailed?: boolean;
  cancelError?: string;
  /** Motivo da execução remota ainda não confirmada (Worker/timeout/cancelamento). */
  pendingReason?: string;
  /** Se o runtime confirmou suporte a interrupção real (cancel/timeout). */
  interruptSupported?: boolean;
  /** Confirma que a execução do runtime terminou (sucesso, erro ou interrupção). */
  terminationConfirmed?: boolean;
  timedOutAt?: number;
  /** Resultado que chegou depois de cancelamento/timeout e não sobrescreveu o estado. */
  lateResultIgnored?: boolean;
  closure?: 'archived' | 'closed-only' | 'reused';
  result?: string;
  summary?: string;
  deliveries?: string[];
  evidence?: string[];
  risks?: string[];
  nextStep?: string;
  error?: string;
  cost?: number;
  tokensIn?: number;
  tokensOut?: number;
  createdAt: number;
  updatedAt: number;
}

export interface SpecialistInvokeInput {
  directorId: string;
  profileId: string;
  /** Quando informado, resolve computador/local autorizado no catálogo de projetos. */
  projectId?: string;
  locationId?: string;
  project: string;
  pc: string;
  objective: string;
  requestText?: string;
  parentDelegationId?: string;
  chainId?: string;
  complexity?: 'low' | 'medium' | 'high';
  mode?: 'plan' | 'build';
  paidApproved?: boolean;
  approvedBy?: string;
  maxCostUsd?: number;
}

export interface SpecialistProfileInput {
  id?: string;
  name: string;
  role: SpecialistRole;
  description?: string;
  charter?: string;
  enabled?: boolean;
  allowedPcs: string[];
  allowedProjects: string[];
  engine: SpecialistEngine;
  modelID: string;
  providerID?: string;
  effort?: string;
  mode?: 'plan' | 'build';
  costPolicy?: SpecialistCostPolicy;
  maxRounds?: number;
  maxParallel?: number;
  timeoutMs?: number;
  maxCostUsd?: number;
  maxTokensIn?: number;
  maxTokensOut?: number;
  ephemeral?: boolean;
  reuseWindowMs?: number;
}

function normalizeText(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function normalizeSpecialistRole(value: unknown): SpecialistRole | undefined {
  return value === 'investigacao' || value === 'implementacao' || value === 'revisao' ? value : undefined;
}

export function normalizeCostPolicy(value: unknown): SpecialistCostPolicy | undefined {
  return value === 'free-only' || value === 'paid-approval' || value === 'codex-plan' ? value : undefined;
}

export function normalizeProjectKey(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** Papéis de investigação/revisão nunca executam em build (somente leitura). */
export function specialistEffectiveMode(role: SpecialistRole, requested?: string): 'plan' | 'build' {
  if (role === 'investigacao' || role === 'revisao') return 'plan';
  return requested === 'plan' ? 'plan' : 'build';
}

export function specialistTargetKind(pc: string, engine: SpecialistEngine): SpecialistTargetKind {
  if (pc !== 'local') return 'fx';
  return engine === 'codex' ? 'local-codex' : 'local-opencode';
}

export interface SpecialistStructuredReturn {
  ok: boolean;
  status?: 'OK' | 'ERRO';
  /** Motivo objetivo quando o retorno não é aceito como concluído. */
  reason?: string;
  raw: string;
  text: string;
  summary: string;
  deliveries: string[];
  evidence: string[];
  risks: string[];
  nextStep: string;
}

export interface SpecialistReturnContext {
  role?: SpecialistRole;
  mode?: 'plan' | 'build';
}

function listFromSection(value: string): string[] {
  const items = value.split(/\r?\n|[;•]/).flatMap((line) => line.split(/\s{2,}/)).map((line) => line.replace(/^\s*(?:[-*]|\d+[.)])\s*/, '').trim()).filter(Boolean);
  return items.filter((item) => !/^(nenhum|nenhuma|nada|n\/a|na)$/i.test(normalizeText(item)));
}

const SECTION_PATTERNS: Array<{ key: 'summary' | 'deliveries' | 'evidence' | 'risks' | 'nextStep'; re: RegExp }> = [
  { key: 'summary', re: /^resumo\s*:\s*(.*)$/i },
  { key: 'deliveries', re: /^entregas(?:\s*\/\s*arquivos|\s+e\s+arquivos)?\s*:\s*(.*)$/i },
  { key: 'evidence', re: /^(?:evid[eê]ncias?|evidencias?)\s*:\s*(.*)$/i },
  { key: 'risks', re: /^riscos(?:\s+e\s+pend[eê]ncias?)?\s*:\s*(.*)$/i },
  { key: 'nextStep', re: /^pr[oó]ximo\s+passo\s*:\s*(.*)$/i },
];

function normalizedHeadingLine(line: string): { key: 'summary' | 'deliveries' | 'evidence' | 'risks' | 'nextStep'; rest: string } | undefined {
  const clean = line.trim().replace(/^#+\s*/, '');
  for (const entry of SECTION_PATTERNS) {
    const match = entry.re.exec(clean);
    if (match) return { key: entry.key, rest: match[1] ?? '' };
  }
  return undefined;
}

/**
 * Extrai o retorno estruturado exigido do especialista (FX_STATUS + seções).
 * Sem FX_STATUS=OK o retorno não é concluído; em implementação/build também exige Entregas/arquivos e Evidências.
 */
export function parseSpecialistReturn(raw: string, context: SpecialistReturnContext = {}): SpecialistStructuredReturn {
  const text = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  let status: 'OK' | 'ERRO' | undefined;
  const lines = text.split('\n');
  const statusIndex = lines.findIndex((line) => /^\s*FX_STATUS\s*=\s*(OK|ERRO)\s*$/i.test(line));
  if (statusIndex >= 0) {
    status = /ERRO/i.test(lines[statusIndex]) ? 'ERRO' : 'OK';
    lines.splice(statusIndex, 1);
  }
  const sections: Record<'summary' | 'deliveries' | 'evidence' | 'risks' | 'nextStep', string[]> = {
    summary: [],
    deliveries: [],
    evidence: [],
    risks: [],
    nextStep: [],
  };
  let current: keyof typeof sections | undefined;
  const loose: string[] = [];
  for (const line of lines) {
    const heading = normalizedHeadingLine(line);
    if (heading) {
      current = heading.key;
      if (heading.rest.trim()) sections[current].push(heading.rest.trim());
      continue;
    }
    if (current) sections[current].push(line);
    else if (line.trim()) loose.push(line.trim());
  }
  const summaryText = sections.summary.join('\n').trim();
  const summary = summaryText || loose.join(' ').trim();
  const deliveries = listFromSection(sections.deliveries.join('\n'));
  const evidence = listFromSection(sections.evidence.join('\n'));
  const risks = listFromSection(sections.risks.join('\n'));
  const nextStep = sections.nextStep.join('\n').trim();
  const bodyWithoutStatus = lines.join('\n').trim();
  let reason: string | undefined;
  if (!status) reason = 'Retorno sem FX_STATUS=OK; resultado não confirmado.';
  else if (status === 'ERRO') reason = summary || 'Especialista retornou FX_STATUS=ERRO.';
  else if (!summaryText && !bodyWithoutStatus) reason = 'Retorno vazio.';
  let ok = status === 'OK' && (!!summaryText || !!bodyWithoutStatus);
  const effectiveMode = context.role === 'implementacao' ? specialistEffectiveMode(context.role, context.mode) : context.mode;
  if (ok && context.role === 'implementacao' && effectiveMode === 'build') {
    if (!deliveries.length || !evidence.length) {
      ok = false;
      reason = !deliveries.length && !evidence.length
        ? 'Papel de implementação em build exige Entregas/arquivos e Evidências.'
        : !deliveries.length
          ? 'Papel de implementação em build exige Entregas/arquivos.'
          : 'Papel de implementação em build exige Evidências.';
    }
  }
  return {
    ok,
    ...(status ? { status } : {}),
    ...(reason ? { reason } : {}),
    raw: text,
    text: bodyWithoutStatus,
    summary: summary || '(sem resumo)',
    deliveries,
    evidence,
    risks,
    nextStep,
  };
}

export function formatSpecialistReturnMessage(profileName: string, parsed: SpecialistStructuredReturn): string {
  const join = (items: string[]) => (items.length ? items.map((item) => `- ${item}`).join('\n') : '- nenhum');
  return [
    `Retorno do especialista ${profileName}:`,
    `Resumo: ${parsed.summary}`,
    `Entregas/arquivos:\n${join(parsed.deliveries)}`,
    `Evidências:\n${join(parsed.evidence)}`,
    `Riscos e pendências:\n${join(parsed.risks)}`,
    `Próximo passo: ${parsed.nextStep || 'nenhum'}`,
  ].join('\n');
}
