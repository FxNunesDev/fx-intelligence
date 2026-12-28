// Estado e autenticação individual dos FX Workers. O token completo só é devolvido no pareamento.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FX_WORKER_VERSION } from '../../shared/fx-worker';
import { nameKey, parseCharacterName } from '../../shared/appearance';
import { pickName, uniqueName } from '../../shared/names';
import { modelPriceState, normalizeModelCost, normalizeModelVariants, type ModelPriceState, type NormalizedModelCost } from '../../shared/model-normalize';

export type WorkerCommandKind = 'browse' | 'models' | 'codex-models' | 'claude-models' | 'model' | 'switch' | 'start' | 'prompt' | 'mode' | 'cancel' | 'permission' | 'update' | 'mcp-status' | 'setup-mcp' | 'setup-claude' | 'setup-claude-credentials' | 'automation-list' | 'automation-info' | 'automation-refresh' | 'evidence-check';
export interface WorkerMcpStatus { rea?: boolean; ghidra?: boolean; java?: boolean; node?: boolean; opencodeConfig?: boolean; opencode?: boolean; opencodeMcp?: boolean; codex?: boolean; ready?: boolean; message?: string }
export interface WorkerCommand { id: string; kind: WorkerCommandKind; payload: Record<string, unknown> }
export interface WorkerTaskEvent { at: number; kind: string; text: string; detail?: string; model?: string; cost?: number; permission?: Record<string, unknown> }
/** Causa explícita classificada pelo Worker (mesmo conjunto usado pela Diretoria). */
export type WorkerFailureKind = 'transport' | 'path' | 'permission' | 'project-rule' | 'executor' | 'timeout' | 'validation';
export const WORKER_FAILURE_KINDS: readonly WorkerFailureKind[] = ['transport', 'path', 'permission', 'project-rule', 'executor', 'timeout', 'validation'];
export function workerFailureKindOf(value: unknown): WorkerFailureKind | undefined {
  return typeof value === 'string' && (WORKER_FAILURE_KINDS as readonly string[]).includes(value) ? value as WorkerFailureKind : undefined;
}
export interface WorkerProviderError { type: string; message: string; status?: number; retryAfterMs?: number; at: number; failureKind?: WorkerFailureKind }
export type WorkerModelPolicy = 'auto' | 'paid' | 'free';
export interface WorkerTask {
  auditTrace?: string;
  directDirectorId?: string;
  directResult?: string;
  directNotified?: 'delivered' | 'failed';
  /** Turno iniciado diretamente pelo usuário na conversa do agente. */
  auditDirect?: boolean;
  /** Identificadores de relatórios confirmados, para reenvio seguro após perda da resposta HTTP. */
  reportIds?: string[];
  pendingAnswer?: boolean;
  id: string; workerId: string; project: string; prompt: string; title: string; state: 'starting' | 'working' | 'waiting' | 'idle' | 'interrupted' | 'failed';
  sessionId?: string; model?: string; provider?: string; free?: boolean; createdAt: number; updatedAt: number; error?: string; events: WorkerTaskEvent[];
  /** Última falha real do provedor (OpenCode/Codex/DeepSeek), visível no painel. */
  providerError?: WorkerProviderError;
  /** Causa explícita devolvida pelo Worker (prevalece sobre a inferência por texto no cliente). */
  failureKind?: WorkerFailureKind;
  /** Política de modelo da conversa: auto = grátis escolhida, outra grátis como fallback e paga só com autorização; paid = paga direto; free = só grátis. */
  modelPolicy?: WorkerModelPolicy;
  /** Marca de retomada automática pendente/em andamento (evita duplicar o mesmo turno). */
  resume?: { at: number; attempts: number; mode: 'switch' | 'retry'; reason: string; prompt: string };
  /** Motor da tarefa: OpenCode (API), Codex (Plus) ou Claude Code (CLI). */
  engine?: 'opencode' | 'codex' | 'claude';
  /** Nível de raciocínio do Codex (low/medium/high/xhigh/max/ultra). */
  effort?: string;
  /** Contexto resumido a enviar na próxima mensagem após trocar de motor. */
  context?: string;
  /** Modo do agente: planejar (read-only) ou executar. */
  mode?: 'plan' | 'build';
  /** Consumo do último turno (relatado pelo Worker ao concluir). */
  cost?: number; tokensIn?: number; tokensOut?: number;
  /** Consumo acumulado da sessão atual da tarefa (soma dos turnos), usado no gasto da conversa. */
  sessionCost?: number; sessionTokensIn?: number; sessionTokensOut?: number;
  /** Contexto revogado por renovação do agente fixo: não reutilizar esta sessão nas próximas delegações. */
  contextRevoked?: boolean;
  /** Nome humano único do agente desta tarefa (fonte canônica para Escritório, Diretoria, Conversas e cena). */
  agentName?: string;
  /** Nome reservado de identidade fixa: preservado mesmo quando há nome igual em sessão arquivada/externa. */
  fixedAgentName?: boolean;
  /** Arquivada: sai da lista do painel sem apagar a tarefa nem o histórico no Worker. */
  archived?: boolean;
  /** Tarefa interna da Diretoria: executa a delegação isolada, sem compartilhar a conversa direta do agente. */
  delegationOnly?: boolean;
}
export interface WorkerCodexUsage {
  fetchedAt: number;
  windows: Array<{ windowMinutes: number; usedPercent: number; resetsAt?: number }>;
  noQuota?: boolean;
  plan?: string;
}
export interface WorkerInfo {
  id: string; nodeId: string; name: string; address: string; dnsName?: string; os: string; version: string; opencode?: string; codex?: string; codexVersion?: string; claude?: string; claudeVersion?: string; session?: number; desktop?: boolean;
  /** Último uso do plano Codex lido dos rollouts deste PC (heartbeat). */
  codexUsage?: WorkerCodexUsage;
  status: 'online' | 'offline' | 'setup-required'; lastSeen: number; currentTasks: string[]; models?: Array<{ id: string; providerID: string; name: string; cost?: NormalizedModelCost; free: boolean; price?: ModelPriceState; variants?: string[] }>;
  /** Quando o Worker enviou o último catálogo no heartbeat (permite usar cache curto sem comando lento). */
  modelsAt?: number;
  mcp?: WorkerMcpStatus;
  /** Sessões do OpenCode no PC, inclusive as paradas no terminal. */
  sessions?: Array<{ id: string; title: string; project: string; model?: string; mode?: string; updatedAt?: number; active?: boolean }>;
}
interface StoredWorker extends WorkerInfo { tokenHash: string }
interface PairCode { hash: string; nodeId: string; name: string; address: string; dnsName?: string; expiresAt: number }
interface Pending { workerId: string; command: WorkerCommand; resolve: (value: Record<string, unknown>) => void; timer: ReturnType<typeof setTimeout> }
/** Estado do gateway exposto ao painel; `attempts`/`nextRetryAt` ajudam a diagnosticar o boot. */
export interface GatewayStatus { available: boolean; url?: string; message?: string; attempts?: number; nextRetryAt?: number }

// Tolera uma perda transitória de heartbeat sem declarar o PC offline.
const ONLINE_MS = 60_000;
const PAIR_MS = 10 * 60_000;
const MAX_EVENTS = 300;
/** ACK tardio de comando entregue ao Worker depois de reinício do painel continua válido por este tempo. */
const COMMAND_DELIVERED_KEEP_MS = 10 * 60_000;
/** Ids de comandos concluídos ficam persistidos para confirmar reenvio do outbox do Worker. */
const COMMAND_COMPLETED_KEEP_MS = 60 * 60_000;
/** Tarefa marcada como interrompida só porque o painel reiniciou; atividade posterior do Worker a revive. */
export const RESTART_INTERRUPT_ERROR = 'FX reiniciado; confirme antes de retomar para evitar duplicar chamadas.';
const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
function safeHashEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex'); const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}
function cleanText(value: unknown, max = 500): string { return typeof value === 'string' ? value.slice(0, max) : ''; }
function normalizeIp(value: string | undefined): string { return (value ?? '').replace(/^::ffff:/i, '').replace(/^\[|\]$/g, ''); }
/** Conjunto de nomes comparados sem diferenciar caixa/acentos (pickName/uniqueName só usam `has`). */
class FoldedNameSet extends Set<string> {
  private folded = new Set<string>();
  override add(value: string): this {
    this.folded?.add(nameKey(value));
    return super.add(value);
  }
  override has(value: string): boolean {
    return this.folded?.has(nameKey(value)) ?? super.has(value);
  }
  override delete(value: string): boolean {
    this.folded?.delete(nameKey(value));
    return super.delete(value);
  }
}

export class WorkerManager {
  private workers = new Map<string, StoredWorker>();
  private pairs = new Map<string, PairCode>();
  private tasks = new Map<string, WorkerTask>();
  private commands = new Map<string, WorkerCommand[]>();
  private pending = new Map<string, Pending>();
  /** Metadados de comandos ainda não entregues (para sobreviver a reinício com prazo). */
  private commandMeta = new Map<string, { workerId: string; createdAt: number; expiresAt: number }>();
  /** Comandos já entregues no /poll e aguardando resposta: não são reenviados após reinício. */
  private deliveredCommands = new Map<string, { workerId: string; at: number; expiresAt: number }>();
  /** Respostas de comandos já processadas: reenvio após perda do HTTP recebe o mesmo ACK. */
  private completedCommands = new Map<string, number>();
  private updating = new Map<string, { version: string; expiresAt: number }>();
  private waiters = new Map<string, Array<() => void>>();
  private gateway: GatewayStatus = { available: false, message: 'Gateway FX Worker não inicializado.' };
  private externalNames: (() => Iterable<string>) | undefined;
  private readonly now: () => number;
  private readonly audit?: AuditSink;
  private readonly complete?: CompletionSink;
  private readonly directNotice?: (task: WorkerTask, phase: 'delivered' | 'failed', text: string) => boolean;
  /** Atraso opcional para gravações não críticas (produção); 0 mantém gravação síncrona (testes). */
  private readonly saveDelayMs: number;
  private pendingSave: ReturnType<typeof setTimeout> | null = null;
  /** Última gravação causada por heartbeat de cada Worker (evita reescrever o JSON inteiro a cada batida). */
  private readonly heartbeatSavedAt = new Map<string, number>();

  constructor(private readonly file: string, opts: { now?: () => number; audit?: AuditSink; complete?: CompletionSink;
    directNotice?: (task: WorkerTask, phase: 'delivered' | 'failed', text: string) => boolean; saveDelayMs?: number } = {}) {
    this.now = opts.now ?? Date.now;
    this.audit = opts.audit;
    this.complete = opts.complete;
    this.directNotice = opts.directNotice;
    this.saveDelayMs = Math.max(0, Math.min(5_000, opts.saveDelayMs ?? 0));
    this.load();
    this.loadCommands();
  }

  setGateway(value: GatewayStatus): void { this.gateway = value; }
  gatewayStatus(): GatewayStatus { return { ...this.gateway }; }

  createPair(node: { id: string; name: string; address: string; dnsName?: string }): { code: string; expiresAt: number; gateway: ReturnType<WorkerManager['gatewayStatus']> } {
    if (!this.gateway.available || !this.gateway.url) throw new Error(this.gateway.message ?? 'Gateway FX Worker indisponível.');
    if (!/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(node.address)) throw new Error('Este computador não possui um endereço IPv4 Tailscale compatível.');
    // Hex avoids base64url '_'/'-' characters that the receiver normalizes away.
    const raw = randomBytes(24).toString('hex');
    const code = raw.match(/.{1,6}/g)!.join('-').toUpperCase();
    const expiresAt = this.now() + PAIR_MS;
    this.pairs.set(hash(code.replaceAll('-', '')), { hash: hash(code.replaceAll('-', '')), nodeId: node.id, name: node.name, address: node.address, dnsName: node.dnsName, expiresAt });
    return { code, expiresAt, gateway: this.gatewayStatus() };
  }

  pair(input: { code: string; nodeId: string; name: string; os: string; version: string; opencode?: string }, remoteAddress?: string): { workerId: string; token: string; name: string } | undefined {
    const code = input.code.replace(/[^a-z0-9]/gi, '').toUpperCase();
    const pair = this.pairs.get(hash(code));
    if (!pair || pair.expiresAt < this.now() || pair.nodeId !== input.nodeId || normalizeIp(remoteAddress) !== pair.address) return undefined;
    this.pairs.delete(pair.hash);
    const id = randomUUID(); const token = randomBytes(32).toString('base64url');
    const worker: StoredWorker = {
      id, nodeId: pair.nodeId, name: cleanText(input.name, 80) || pair.name, address: pair.address, ...(pair.dnsName ? { dnsName: pair.dnsName } : {}),
      os: cleanText(input.os, 40), version: cleanText(input.version, 40), ...(input.opencode ? { opencode: cleanText(input.opencode, 40) } : {}),
      status: 'offline', lastSeen: 0, currentTasks: [], tokenHash: hash(token),
    };
    this.workers.set(id, worker); this.commands.set(id, []); this.save();
    return { workerId: id, token, name: worker.name };
  }

  pairFailure(input: { code: string; nodeId: string }, remoteAddress?: string): string {
    const code = input.code.replace(/[^a-z0-9]/gi, '').toUpperCase();
    const pair = this.pairs.get(hash(code));
    if (!pair || pair.expiresAt < this.now()) return 'Código inválido, expirado ou já utilizado.';
    if (pair.nodeId !== input.nodeId) return 'Este código foi emitido para outro computador.';
    if (normalizeIp(remoteAddress) !== pair.address) return 'A conexão não veio do computador Tailscale selecionado.';
    return 'Pareamento recusado.';
  }

  authenticate(workerId: string, token: string | undefined, remoteAddress?: string): StoredWorker | undefined {
    const worker = this.workers.get(workerId); if (!worker || !token) return undefined;
    if (!safeHashEqual(worker.tokenHash, hash(token)) || normalizeIp(remoteAddress) !== worker.address) return undefined;
    worker.lastSeen = this.now(); worker.status = worker.opencode ? 'online' : 'setup-required';
    return worker;
  }

  heartbeat(worker: StoredWorker, info: { os?: string; version?: string; opencode?: string; codex?: string; codexVersion?: string; claude?: string; claudeVersion?: string; session?: number; desktop?: boolean; models?: WorkerInfo['models']; sessions?: WorkerInfo['sessions']; mcp?: WorkerMcpStatus; codexUsage?: WorkerCodexUsage }): void {
    const previous = {
      version: worker.version, opencode: worker.opencode, codex: worker.codex,
      codexVersion: worker.codexVersion, claude: worker.claude, claudeVersion: worker.claudeVersion,
      session: worker.session, desktop: worker.desktop,
    };
    const now = this.now();
    worker.lastSeen = now;
    if (info.mcp && typeof info.mcp === 'object') {
      const flag = (value: unknown) => value === true;
      worker.mcp = {
        rea: flag(info.mcp.rea), ghidra: flag(info.mcp.ghidra), java: flag(info.mcp.java), node: flag(info.mcp.node),
        opencodeConfig: flag(info.mcp.opencodeConfig), opencode: flag(info.mcp.opencode), opencodeMcp: flag(info.mcp.opencodeMcp), codex: flag(info.mcp.codex),
        ready: flag(info.mcp.ready), ...(typeof info.mcp.message === 'string' ? { message: cleanText(info.mcp.message, 240) } : {}),
      };
    }
    if (info.codexUsage && typeof info.codexUsage === 'object') {
      const raw = info.codexUsage as unknown as Record<string, unknown>;
      const fetchedAt = typeof raw.fetchedAt === 'number' && Number.isFinite(raw.fetchedAt) ? Math.trunc(raw.fetchedAt) : 0;
      const windows = Array.isArray(raw.windows) ? raw.windows.slice(0, 8).flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return [];
        const w = entry as Record<string, unknown>;
        const minutes = typeof w.windowMinutes === 'number' && Number.isFinite(w.windowMinutes) ? Math.trunc(w.windowMinutes) : 0;
        const used = typeof w.usedPercent === 'number' && Number.isFinite(w.usedPercent) ? Math.min(100, Math.max(0, w.usedPercent)) : undefined;
        if (minutes <= 0 || used === undefined) return [];
        const resets = typeof w.resetsAt === 'number' && Number.isFinite(w.resetsAt) ? Math.trunc(w.resetsAt) : undefined;
        return [{ windowMinutes: minutes, usedPercent: used, ...(resets !== undefined ? { resetsAt: resets } : {}) }];
      }) : [];
      if (fetchedAt > 0 && (windows.length || raw.noQuota === true)) {
        worker.codexUsage = {
          fetchedAt, windows,
          ...(raw.noQuota === true ? { noQuota: true } : {}),
          ...(typeof raw.plan === 'string' && raw.plan.trim() ? { plan: cleanText(raw.plan, 40) } : {}),
        };
      }
    }
    if (info.os) worker.os = cleanText(info.os, 40);
    if (info.version) worker.version = cleanText(info.version, 40);
    if (typeof info.opencode === 'string') worker.opencode = cleanText(info.opencode, 40);
    if (typeof info.codex === 'string') worker.codex = cleanText(info.codex, 40);
    if (typeof info.codexVersion === 'string') worker.codexVersion = cleanText(info.codexVersion, 80);
    if (typeof info.claude === 'string') worker.claude = cleanText(info.claude, 40);
    if (typeof info.claudeVersion === 'string') worker.claudeVersion = cleanText(info.claudeVersion, 80);
    if (typeof info.session === 'number' && Number.isFinite(info.session)) worker.session = Math.max(0, Math.trunc(info.session));
    if (typeof info.desktop === 'boolean') worker.desktop = info.desktop;
    if (info.version && this.updating.get(worker.id)?.version === info.version) this.updating.delete(worker.id);
    if (Array.isArray(info.models)) {
      worker.models = info.models.slice(0, 1_000).map((m) => {
        const cost = normalizeModelCost(m.cost);
        const variants = normalizeModelVariants(m.variants);
        // Classificar antes de reduzir os custos recebidos, incluindo tarifas de cache.
        const price = modelPriceState({ cost: m.cost, ...(typeof (m as { free?: unknown }).free === 'boolean' ? { free: (m as { free: boolean }).free } : {}) });
        return { id: cleanText(m.id, 160), providerID: cleanText(m.providerID, 80), name: cleanText(m.name, 160), ...(cost ? { cost } : {}), ...(variants.length ? { variants } : {}), free: price === 'free', price };
      });
      worker.modelsAt = this.now();
    }
    if (Array.isArray(info.sessions)) {
      worker.sessions = info.sessions.slice(0, 50).map((session) => ({
        id: cleanText(session.id, 200),
        title: cleanText(session.title, 200),
        project: cleanText(session.project, 2_000),
        ...(session.model ? { model: cleanText(session.model, 160) } : {}),
        ...(session.mode ? { mode: cleanText(session.mode, 20) } : {}),
        ...(typeof session.updatedAt === 'number' ? { updatedAt: session.updatedAt } : {}),
        active: session.active === true,
      })).filter((session) => session.id);
    }
    worker.status = worker.opencode ? 'online' : 'setup-required';
    // Heartbeat chega a cada poucos segundos: grava o estado completo no primeiro contato, quando metadados
    // relevantes mudam e, no máximo, a cada 30 s para atualizar lastSeen. Evita reescrever vários MB por batida.
    const lastSaved = this.heartbeatSavedAt.get(worker.id);
    const metadataChanged = previous.version !== worker.version || previous.opencode !== worker.opencode
      || previous.codex !== worker.codex || previous.codexVersion !== worker.codexVersion
      || previous.claude !== worker.claude || previous.claudeVersion !== worker.claudeVersion
      || previous.session !== worker.session || previous.desktop !== worker.desktop
      || (info.models !== undefined && lastSaved === undefined);
    if (lastSaved === undefined || metadataChanged || now - lastSaved >= 30_000) {
      this.heartbeatSavedAt.set(worker.id, now);
      this.save();
    }
  }

  list(): WorkerInfo[] {
    const now = this.now();
    return [...this.workers.values()].map(({ tokenHash: _secret, ...worker }) => ({ ...worker, status: worker.status === 'setup-required' ? 'setup-required' : (now - worker.lastSeen <= ONLINE_MS ? 'online' : 'offline') }));
  }

  latestVersion(): string { return FX_WORKER_VERSION; }

  async update(workerId: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const pendingUpdate = this.updating.get(workerId);
    if (pendingUpdate && pendingUpdate.expiresAt > this.now()) return { ok: false, error: 'A atualização deste computador já está em andamento.' };
    if (pendingUpdate) this.updating.delete(workerId);
    // A decisão de adiar por sessão ativa é do próprio Worker (activeSessions/codexJobs e gerações do OpenCode):
    // o estado local do painel pode ficar defasado e bloquearia a cascata mesmo com o PC ocioso.
    const worker = this.workers.get(workerId);
    if (!worker || worker.status !== 'online' || this.now() - worker.lastSeen > ONLINE_MS) return { ok: false, error: 'Este computador está desconectado.' };
    if (worker.version === FX_WORKER_VERSION) return { ok: true, alreadyUpdated: true, version: FX_WORKER_VERSION };
    this.updating.set(workerId, { version: FX_WORKER_VERSION, expiresAt: this.now() + 3 * 60_000 });
    const result = await this.enqueue(workerId, 'update', payload, 45_000);
    if (result.ok === false) this.updating.delete(workerId);
    return result;
  }

  revoke(id: string): boolean {
    const worker = this.workers.get(id); if (!worker) return false;
    this.workers.delete(id); this.commands.delete(id);
    for (const [commandId, meta] of this.commandMeta) if (meta.workerId === id) this.commandMeta.delete(commandId);
    for (const [commandId, meta] of this.deliveredCommands) if (meta.workerId === id) this.deliveredCommands.delete(commandId);
    for (const [commandId, pending] of this.pending) if (pending.workerId === id) { clearTimeout(pending.timer); pending.resolve({ ok: false, error: 'Worker revogado.' }); this.pending.delete(commandId); }
    for (const task of this.tasks.values()) if (task.workerId === id && ['starting', 'working', 'waiting'].includes(task.state)) { task.state = 'interrupted'; task.error = 'Worker revogado.'; task.updatedAt = this.now(); }
    this.persistCommands();
    this.save(); return true;
  }

  enqueue(workerId: string, kind: WorkerCommandKind, payload: Record<string, unknown>, timeoutMs = 30_000): Promise<Record<string, unknown>> {
    // O refresh token OAuth é de uso único: copiar o login de um PC para outro invalida o login de origem.
    if (kind === 'setup-claude-credentials') {
      return Promise.resolve({
        ok: false,
        error: 'Não copie o login do Claude entre PCs: cada computador precisa rodar "claude auth login" no próprio PC.',
      });
    }
    const updateLock = this.updating.get(workerId);
    if (updateLock && updateLock.expiresAt > this.now() && kind !== 'update') return Promise.resolve({ ok: false, error: 'O computador está atualizando o FX Worker.' });
    if (updateLock && updateLock.expiresAt <= this.now()) this.updating.delete(workerId);
    const worker = this.workers.get(workerId);
    if (!worker || worker.status !== 'online' || this.now() - worker.lastSeen > ONLINE_MS) return Promise.resolve({ ok: false, error: 'FX Worker está desconectado.' });
    const command = { id: randomUUID(), kind, payload };
    const createdAt = this.now();
    const expiresAt = createdAt + Math.max(1_000, timeoutMs);
    const queue = this.commands.get(workerId) ?? []; queue.push(command); this.commands.set(workerId, queue);
    this.commandMeta.set(command.id, { workerId, createdAt, expiresAt });
    this.persistCommands();
    const result = new Promise<Record<string, unknown>>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(command.id);
        const wasQueued = this.commandMeta.delete(command.id);
        const queued = this.commands.get(workerId) ?? [];
        const rest = queued.filter((item) => item.id !== command.id);
        if (rest.length !== queued.length) this.commands.set(workerId, rest);
        if (wasQueued) this.persistCommands();
        resolve({ ok: false, error: 'O Worker não respondeu a tempo.' });
      }, timeoutMs); timer.unref?.();
      this.pending.set(command.id, { workerId, command, resolve, timer });
    });
    for (const wake of this.waiters.get(workerId) ?? []) wake();
    return result;
  }

  poll(workerId: string, waitMs = 20_000): Promise<WorkerCommand[]> {
    const take = () => {
      const now = this.now();
      const queue = this.commands.get(workerId) ?? [];
      if (!queue.length) return [];
      this.commands.set(workerId, []);
      const out: WorkerCommand[] = [];
      for (const command of queue) {
        const meta = this.commandMeta.get(command.id);
        this.commandMeta.delete(command.id);
        if (meta && meta.expiresAt <= now) continue;
        out.push(command);
        if (meta) {
          this.deliveredCommands.set(command.id, {
            workerId, at: now,
            expiresAt: Math.max(meta.expiresAt, now + COMMAND_DELIVERED_KEEP_MS),
          });
        }
      }
      this.pruneCommands(now);
      this.persistCommands();
      return out;
    };
    const first = take(); if (first.length || waitMs <= 0) return Promise.resolve(first);
    return new Promise((resolve) => {
      const wake = () => { clearTimeout(timer); this.waiters.set(workerId, (this.waiters.get(workerId) ?? []).filter((fn) => fn !== wake)); resolve(take()); };
      const timer = setTimeout(wake, Math.min(waitMs, 25_000)); timer.unref?.();
      this.waiters.set(workerId, [...(this.waiters.get(workerId) ?? []), wake]);
    });
  }

  respond(commandId: string, result: Record<string, unknown>): boolean {
    const pending = this.pending.get(commandId);
    // O Worker pode reenviar o resultado se a resposta HTTP se perder. O comando já
    // respondido continua confirmado e não é executado de novo.
    if (!pending) {
      // Após reinício, um comando já entregue ou concluído recebe ACK true para o Worker
      // remover o relatório do outbox, sem executar nada de novo.
      const known = this.completedCommands.has(commandId) || this.deliveredCommands.has(commandId);
      if (known) {
        this.deliveredCommands.delete(commandId);
        if (!this.completedCommands.has(commandId)) this.completedCommands.set(commandId, this.now());
        this.trimCompleted();
        this.persistCommands();
      }
      return known;
    }
    // Preserva a causa explícita do Worker, descartando valores fora do conjunto conhecido.
    if (result && typeof result === 'object' && 'failureKind' in result) {
      const kind = workerFailureKindOf(result.failureKind);
      if (kind) result.failureKind = kind;
      else delete result.failureKind;
    }
    clearTimeout(pending.timer); this.pending.delete(commandId); pending.resolve(result);
    this.commandMeta.delete(commandId);
    this.deliveredCommands.delete(commandId);
    this.completedCommands.set(commandId, this.now());
    this.trimCompleted();
    this.persistCommands();
    return true;
  }

  private trimCompleted(): void {
    while (this.completedCommands.size > 4_096) {
      const oldest = this.completedCommands.keys().next().value;
      if (oldest === undefined) break;
      this.completedCommands.delete(oldest);
    }
  }

  addTask(workerId: string, value: Omit<WorkerTask, 'id' | 'workerId' | 'createdAt' | 'updatedAt' | 'events'>): WorkerTask {
    const now = this.now(); const task: WorkerTask = { ...value, id: randomUUID(), workerId, createdAt: now, updatedAt: now, events: [] };
    this.tasks.set(task.id, task);
    this.ensureTaskNames();
    this.save();
    this.audit?.({ area: 'worker', kind: 'requested', reference: task.id, trace: task.auditTrace || task.id, project: task.project,
      actor: task.agentName, target: workerId, summary: task.title });
    return task;
  }

  /** Nomes locais (names.json) que os agentes de Worker também precisam evitar. */
  setUsedNames(provider: () => Iterable<string>): void {
    this.externalNames = provider;
    if (this.ensureTaskNames()) this.save();
  }

  /** Nomes humanos atualmente usados pelas tarefas visíveis de Worker. */
  activeAgentNames(): string[] {
    return [...this.tasks.values()].filter((task) => !task.archived && task.agentName).map((task) => task.agentName!);
  }

  /** Nomes já usados por tarefas visíveis (exceto a própria tarefa) e pelos agentes locais. */
  private usedTaskNames(exceptTaskId?: string): FoldedNameSet {
    const used = new FoldedNameSet();
    for (const name of this.externalNames?.() ?? []) used.add(name);
    for (const task of this.tasks.values()) {
      if (task.id === exceptTaskId || task.archived) continue;
      if (task.agentName) used.add(task.agentName);
    }
    return used;
  }

  /** Garante nome humano único para toda tarefa visível; preserva os nomes existentes e desempata repetidos. */
  private ensureTaskNames(): boolean {
    const used = new FoldedNameSet();
    for (const name of this.externalNames?.() ?? []) used.add(name);
    let changed = false;
    // Empate no mesmo milissegundo segue a ordem de criação (o sort é estável): a tarefa mais nova não toma o nome da outra.
    const ordered = [...this.tasks.values()].sort((a, b) => a.createdAt - b.createdAt);
    for (const task of ordered) {
      if (task.archived) continue;
      const requested = parseCharacterName(task.agentName);
      let next: string;
      if (requested && (task.fixedAgentName === true || !used.has(requested))) next = requested;
      else {
        const base = requested || pickName(task.id, used).name;
        next = used.has(base) ? uniqueName(base, used) : base;
      }
      if (task.agentName !== next) { task.agentName = next; changed = true; }
      used.add(next);
    }
    return changed;
  }

  /** Renomeia o título da tarefa (nome da tarefa exibido em Escritório, Conversas, Diretoria e cena). */
  renameTaskTitle(workerId: string, taskId: string, rawTitle: unknown): { ok: true; title: string } | { ok: false; error: string } {
    const task = this.tasks.get(taskId);
    if (!task || task.workerId !== workerId) return { ok: false, error: 'Tarefa não encontrada.' };
    if (typeof rawTitle !== 'string') return { ok: false, error: 'Informe o nome da tarefa.' };
    const title = rawTitle.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!title) return { ok: false, error: 'Informe o nome da tarefa.' };
    if ([...title].length > 120) return { ok: false, error: 'O nome da tarefa deve ter no máximo 120 caracteres.' };
    task.title = title;
    task.updatedAt = this.now();
    this.save();
    return { ok: true, title };
  }

  /** Renomeia o agente de uma tarefa, mantendo o nome único entre as tarefas visíveis. */
  renameTaskAgent(workerId: string, taskId: string, rawName: unknown): { ok: true; name: string } | { ok: false; error: string } {
    const task = this.tasks.get(taskId);
    if (!task || task.workerId !== workerId) return { ok: false, error: 'Tarefa não encontrada.' };
    const name = parseCharacterName(rawName);
    if (!name) return { ok: false, error: 'Nome inválido: use de 1 a 24 caracteres, sem quebras de linha.' };
    const used = this.usedTaskNames(task.id);
    if (used.has(name)) return { ok: false, error: `Já existe um agente chamado ${name}.` };
    task.agentName = name;
    task.updatedAt = this.now();
    this.save();
    return { ok: true, name };
  }
  task(id: string): WorkerTask | undefined { const t = this.tasks.get(id); return t ? structuredClone(t) : undefined; }
  removeTask(id: string): boolean {
    const deleted = this.tasks.delete(id);
    if (deleted) this.save();
    return deleted;
  }
  /** Tira a tarefa da lista do painel sem apagar o registro nem o histórico no Worker. */
  archiveTask(id: string): boolean {
    const task = this.tasks.get(id);
    if (!task) return false;
    task.archived = true;
    task.updatedAt = this.now();
    this.save();
    return true;
  }
  /** Recoloca na lista uma tarefa arquivada (ex.: vínculo ativo da Diretoria). */
  unarchiveTask(id: string): boolean {
    const task = this.tasks.get(id);
    if (!task) return false;
    delete task.archived;
    task.updatedAt = this.now();
    this.save();
    return true;
  }
  tasksFor(workerId: string): WorkerTask[] { return [...this.tasks.values()].filter((t) => t.workerId === workerId && !t.archived).map((t) => structuredClone(t)).sort((a, b) => b.updatedAt - a.updatedAt); }
  allTasksFor(workerId: string): WorkerTask[] { return [...this.tasks.values()].filter((t) => t.workerId === workerId).map((t) => structuredClone(t)).sort((a, b) => b.updatedAt - a.updatedAt); }
  updateTask(id: string, patch: Partial<WorkerTask>): void {
    const task = this.tasks.get(id); if (!task) return;
    const previous = task.state;
    const next: Partial<WorkerTask> = { ...patch };
    if ('failureKind' in next) {
      const kind = workerFailureKindOf(next.failureKind);
      if (kind) next.failureKind = kind; else delete next.failureKind;
    }
    if (next.providerError && typeof next.providerError === 'object') {
      const kind = workerFailureKindOf(next.providerError.failureKind);
      next.providerError = { ...next.providerError, ...(kind ? { failureKind: kind } : {}) };
      if (!kind) delete next.providerError.failureKind;
    }
    Object.assign(task, next, { updatedAt: this.now() });
    if ('failureKind' in patch && !('failureKind' in next)) delete task.failureKind;
    this.save();
    if (previous !== task.state) this.auditState(task);
    if (previous !== 'failed' && task.state === 'failed' && task.auditDirect && task.directDirectorId)
      this.notifyDirect(task, 'failed', task.error || task.providerError?.message || 'Execução não concluída.');
  }

  private notifyDirect(task: WorkerTask, phase: 'delivered' | 'failed', text: string): void {
    if (!task.auditDirect || !task.directDirectorId || task.directNotified === phase) return;
    if (this.directNotice?.(task, phase, text)) {
      task.directNotified = phase;
      this.save();
    }
  }

  /** Reenvia somente avisos locais de resultados persistidos, nunca a tarefa. */
  recoverDirectNotices(): void {
    for (const task of this.tasks.values()) {
      if (!task.auditDirect || !task.directDirectorId || this.now() - task.updatedAt > 86_400_000) continue;
      if (task.state === 'idle' && task.directResult) this.notifyDirect(task, 'delivered', task.directResult);
      if (task.state === 'failed') this.notifyDirect(task, 'failed', task.error || 'Execução não concluída.');
    }
  }

  /** A confirmação do comando pode chegar depois dos eventos do próprio Worker. */
  acknowledgeStart(id: string, patch: Partial<WorkerTask>): void {
    const task = this.tasks.get(id); if (!task) return;
    if (task.state === 'starting') { this.updateTask(id, patch); return; }
    if (patch.state !== 'working') return;
    const metadata: Partial<WorkerTask> = {};
    if (!task.sessionId && patch.sessionId) metadata.sessionId = patch.sessionId;
    if (!task.model && patch.model) metadata.model = patch.model;
    if (!task.provider && patch.provider) metadata.provider = patch.provider;
    if (task.free === undefined && patch.free !== undefined) metadata.free = patch.free;
    if (!task.effort && patch.effort) metadata.effort = patch.effort;
    if (Object.keys(metadata).length) this.updateTask(id, metadata);
  }

  private auditState(task: WorkerTask): void {
    const kind = task.state === 'working' ? 'started' : task.state === 'failed' ? 'failed'
      : task.state === 'interrupted' ? 'cancelled' : undefined;
      if (kind) this.audit?.({ area: 'worker', kind, reference: task.id, trace: task.auditTrace || task.id, project: task.project,
      actor: task.agentName, target: task.workerId, reason: kind === 'failed' ? task.providerError?.type || 'worker-failed' : undefined });
  }
  /** Define a política de modelo visível da conversa (auto = grátis com fallback grátis; paid = pago explícito; free). */
  setModelPolicy(id: string, policy: unknown): WorkerModelPolicy | undefined {
    const task = this.tasks.get(id); if (!task) return undefined;
    task.modelPolicy = policy === 'paid' || policy === 'free' ? policy : 'auto';
    task.updatedAt = this.now(); this.save();
    return task.modelPolicy;
  }
  /** Histórico completo: eventos arquivados (mais antigos) + os atuais, sem o corte de 300. */
  taskHistory(id: string): WorkerTaskEvent[] {
    const task = this.tasks.get(id); if (!task) return [];
    return [...this.readArchivedEvents(id), ...task.events];
  }
  private historyFile(taskId: string): string { return join(dirname(this.file), 'history', `${taskId}.jsonl`); }
  private archiveEvents(taskId: string, events: WorkerTaskEvent[]): void {
    if (!events.length) return;
    try {
      const file = this.historyFile(taskId);
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, events.map((event) => JSON.stringify(event)).join('\n') + '\n', 'utf8');
    } catch { /* arquivo de histórico é auxiliar: não derruba o servidor */ }
  }
  private readArchivedEvents(taskId: string): WorkerTaskEvent[] {
    try {
      const raw = readFileSync(this.historyFile(taskId), 'utf8');
      return raw.split('\n').flatMap((line) => {
        if (!line.trim()) return [];
        try { return [JSON.parse(line) as WorkerTaskEvent]; } catch { return []; }
      });
    } catch { return []; }
  }
  event(workerId: string, raw: Record<string, unknown>): boolean {
    const task = this.tasks.get(cleanText(raw.taskId, 64)); if (!task || task.workerId !== workerId) return false;
    const reportId = typeof raw.reportId === 'string' && /^[0-9a-f]{32}$/.test(raw.reportId) ? raw.reportId : undefined;
    if (reportId && task.reportIds?.includes(reportId)) return true;
    // Relatórios atrasados de outro motor não podem mudar o estado do turno atual.
    const eventEngine = raw.engine === 'codex' || raw.engine === 'opencode' || raw.engine === 'claude' ? raw.engine : undefined;
    const staleOtherEngine = !!task.engine && !!eventEngine && eventEngine !== task.engine;
    const staleOpencodeSession = task.engine === 'codex' && typeof raw.sessionId === 'string' && raw.sessionId.startsWith('ses_');
    if (staleOtherEngine || staleOpencodeSession) return true;
    const beforeTask = reportId || (task.auditDirect && (raw.kind === 'answer' || (raw.kind === 'state' && raw.text === 'idle')))
      ? structuredClone(task) : undefined;
    const previousState = task.state;
    let notifyCompletion = false;
    const kind = cleanText(raw.kind, 40); const text = cleanText(raw.text, kind === 'answer' ? 700000 : 20000);
    if (kind === 'state' && ['starting', 'working', 'waiting', 'idle', 'interrupted', 'failed'].includes(text)) {
      task.state = text as WorkerTask['state'];
      if (text !== 'failed' && text !== 'interrupted') { delete task.error; delete task.providerError; delete task.failureKind; }
      else if (text === 'failed') {
        const failureKind = workerFailureKindOf(raw.failureKind);
        if (failureKind) task.failureKind = failureKind;
      }
    }
    else {
      let permission: Record<string, unknown> | undefined;
      if (kind === 'permission' && raw.permission && typeof raw.permission === 'object') {
        const p = raw.permission as Record<string, unknown>;
        permission = {};
        for (const key of ['requestId', 'sessionId', 'permission', 'title', 'tool', 'patterns']) {
          const value = p[key];
          if (typeof value === 'string') permission[key] = cleanText(value, 500);
          else if (Array.isArray(value)) permission[key] = value.slice(0, 30).map((v) => cleanText(v, 200));
        }
      }
      task.events.push({ at: this.now(), kind, text, ...(typeof raw.detail === 'string' ? { detail: cleanText(raw.detail, 300) } : {}), ...(typeof raw.model === 'string' ? { model: cleanText(raw.model, 160) } : {}), ...(typeof raw.cost === 'number' && Number.isFinite(raw.cost) ? { cost: Math.max(0, raw.cost) } : {}), ...(permission ? { permission } : {}) });
      // Permissão pendente é "precisa de você": sem isto a tarefa ficava só "trabalhando", o contador do topo não
      // somava e o boneco do Worker nunca mostrava o balão de espera. A resposta volta para "trabalhando".
      if (kind === 'permission') task.state = 'waiting';
      else if (kind === 'permission-result' && task.state === 'waiting') task.state = 'working';
      if (kind === 'provider_error' || kind === 'error') {
        const errorType = cleanText(raw.errorType, 80) || 'provider.error';
        const message = cleanText(raw.errorMessage, 2000) || text || 'Falha do provedor.';
        const status = typeof raw.status === 'number' && Number.isFinite(raw.status) ? Math.trunc(raw.status) : undefined;
        const retryAfterMs = typeof raw.retryAfterMs === 'number' && Number.isFinite(raw.retryAfterMs) ? Math.max(0, Math.trunc(raw.retryAfterMs)) : undefined;
        const failureKind = workerFailureKindOf(raw.failureKind);
        task.providerError = { type: errorType, message, at: this.now(), ...(status !== undefined ? { status } : {}), ...(retryAfterMs !== undefined ? { retryAfterMs } : {}), ...(failureKind ? { failureKind } : {}) };
        if (failureKind) task.failureKind = failureKind; else delete task.failureKind;
        task.error = message;
        task.state = 'failed';
      }
      if (kind === 'answer') {
        delete task.providerError;
        delete task.error;
        delete task.failureKind;
        delete task.resume;
      }
      if (kind === 'usage') {
        if (typeof raw.cost === 'number' && Number.isFinite(raw.cost)) {
          task.cost = Math.max(0, raw.cost);
          task.sessionCost = Math.round(((task.sessionCost ?? 0) + Math.max(0, raw.cost)) * 1e8) / 1e8;
        }
        if (typeof raw.tokensIn === 'number' && Number.isFinite(raw.tokensIn)) {
          task.tokensIn = Math.max(0, Math.trunc(raw.tokensIn));
          task.sessionTokensIn = (task.sessionTokensIn ?? 0) + Math.max(0, Math.trunc(raw.tokensIn));
        }
        if (typeof raw.tokensOut === 'number' && Number.isFinite(raw.tokensOut)) {
          task.tokensOut = Math.max(0, Math.trunc(raw.tokensOut));
          task.sessionTokensOut = (task.sessionTokensOut ?? 0) + Math.max(0, Math.trunc(raw.tokensOut));
        }
      }
    }
    // O Worker continuou trabalhando depois de um reinício do painel: o estado volta a "trabalhando".
    if (task.state === 'interrupted' && task.error === RESTART_INTERRUPT_ERROR
      && (kind === 'activity' || kind === 'usage' || kind === 'answer' || kind === 'note' || kind === 'permission')) {
      task.state = 'working';
      delete task.error;
      delete task.failureKind;
    }
    if (task.events.length > MAX_EVENTS) {
      const overflow = task.events.splice(0, task.events.length - MAX_EVENTS);
      this.archiveEvents(task.id, overflow);
    }
    task.updatedAt = this.now();
    // Eventos atrasados do motor antigo (ex.: OpenCode concluindo depois de trocar para Codex)
    // não podem sobrescrever a sessão/modelo do motor atual.
    if (!staleOtherEngine && !staleOpencodeSession) {
      if (kind === 'answer' && text) {
        task.pendingAnswer = true;
        if (task.auditDirect && task.directDirectorId)
          task.directResult = (reportId ? Buffer.from(text, 'base64').toString('utf8') : text).slice(0, 18_000);
      }
      if (kind === 'state' && text === 'idle' && task.pendingAnswer) {
        delete task.pendingAnswer;
        // A conclusão só é anunciada depois de persistir o estado abaixo.
        notifyCompletion = true;
      }
      if (task.state === 'failed' || task.state === 'interrupted') delete task.pendingAnswer;
      if (typeof raw.sessionId === 'string' && raw.sessionId) task.sessionId = cleanText(raw.sessionId, 200);
      if (typeof raw.model === 'string' && raw.model.trim()) task.model = cleanText(raw.model, 160);
      if (typeof raw.effort === 'string') task.effort = cleanText(raw.effort, 20);
      if (raw.engine === 'codex' || raw.engine === 'opencode' || raw.engine === 'claude') task.engine = raw.engine;
      if (raw.mode === 'plan' || raw.mode === 'build') task.mode = raw.mode;
      if (typeof raw.provider === 'string' && raw.provider.trim()) task.provider = cleanText(raw.provider, 80);
      if (typeof raw.free === 'boolean') task.free = raw.free;
    }
    if (reportId) {
      task.reportIds = [...(task.reportIds ?? []), reportId].slice(-512);
      try { this.save(true); }
      catch (error) {
        // Sem persistência confirmada, desfaz a mutação em memória para o reenvio
        // aplicar o evento exatamente uma vez.
        if (beforeTask) {
          const mutable = task as unknown as Record<string, unknown>;
          for (const key of Object.keys(mutable)) delete mutable[key];
          Object.assign(mutable, beforeTask);
        }
        throw error;
      }
    } else if (task.auditDirect && (kind === 'answer' || notifyCompletion)) {
      try { this.save(true); }
      catch (error) {
        if (beforeTask) {
          const mutable = task as unknown as Record<string, unknown>;
          for (const key of Object.keys(mutable)) delete mutable[key];
          Object.assign(mutable, beforeTask);
        }
        throw error;
      }
    } else this.save();
    if (notifyCompletion) this.complete?.('worker:' + task.id);
    if (!staleOtherEngine && !staleOpencodeSession) {
      if (previousState !== task.state) this.auditState(task);
      if (task.auditDirect && task.directDirectorId && previousState !== 'failed' && task.state === 'failed')
        this.notifyDirect(task, 'failed', task.error || task.providerError?.message || 'Execução não concluída.');
      if (kind === 'answer' && text) {
        this.audit?.({ area: 'worker', kind: 'reported', reference: task.id, trace: task.auditTrace || task.id,
          project: task.project, actor: task.agentName, target: task.workerId,
          summary: reportId ? Buffer.from(text, 'base64').toString('utf8') : text });
      }
      if (task.auditDirect && notifyCompletion) this.audit?.({ area: 'worker', kind: 'delivered', reference: task.id,
        trace: task.auditTrace || task.id, project: task.project, actor: task.agentName, target: 'CEO' });
      if (task.auditDirect && task.directDirectorId && notifyCompletion && task.directResult)
        this.notifyDirect(task, 'delivered', task.directResult);
    }
    return true;
  }

  private load(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as { workers?: StoredWorker[]; tasks?: WorkerTask[] };
      for (const worker of parsed.workers ?? []) { worker.status = 'offline'; this.workers.set(worker.id, worker); this.commands.set(worker.id, []); }
      for (const task of parsed.tasks ?? []) {
        if (['starting', 'working', 'waiting'].includes(task.state)) { task.state = 'interrupted'; task.error = RESTART_INTERRUPT_ERROR; }
        else if (task.error && (task.state === 'idle' || task.state === 'working')) delete task.error;
        if (!task.mode) task.mode = 'build';
        // Correção de metadados legados: engine codex com sessão OpenCode (`ses_...`) é na verdade OpenCode.
        if (task.engine === 'codex' && typeof task.sessionId === 'string' && task.sessionId.startsWith('ses_')) {
          task.engine = 'opencode';
          if (task.provider === 'codex') task.provider = task.model?.startsWith('deepseek') ? 'deepseek' : undefined;
          if (task.free === undefined && task.model) task.free = /free/i.test(task.model);
        }
        if (!task.model) {
          const last = [...(task.events ?? [])].reverse().find((event) => typeof event.model === 'string' && event.model.trim());
          if (last?.model) task.model = last.model;
        }
        if ('failureKind' in task) {
          const kind = workerFailureKindOf(task.failureKind);
          if (kind) task.failureKind = kind; else delete task.failureKind;
        }
        if (task.providerError && typeof task.providerError === 'object' && 'failureKind' in task.providerError) {
          const kind = workerFailureKindOf(task.providerError.failureKind);
          if (kind) task.providerError.failureKind = kind; else delete task.providerError.failureKind;
        }
        // Consumo acumulado da sessão atual: soma os eventos de uso (inclusive os já arquivados no histórico).
        const usage = [...this.readArchivedEvents(task.id), ...(task.events ?? [])].filter((event) => event.kind === 'usage');
        if (usage.length) {
          let cost = 0; let tokensIn = 0; let tokensOut = 0;
          for (const event of usage) {
            if (typeof event.cost === 'number' && Number.isFinite(event.cost)) cost += Math.max(0, event.cost);
            const match = /(\d+)\s*tokens de entrada\s*\/\s*(\d+)\s*de saída/i.exec(event.text ?? '');
            if (match) { tokensIn += Number(match[1]) || 0; tokensOut += Number(match[2]) || 0; }
          }
          task.sessionCost = Math.round(cost * 1e8) / 1e8;
          task.sessionTokensIn = tokensIn;
          task.sessionTokensOut = tokensOut;
        }
        this.tasks.set(task.id, task);
      }
      if (this.ensureTaskNames()) this.save();
    } catch { /* Estado ausente/corrompido: nenhuma credencial é criada ou inferida. */ }
  }

  private commandFile(): string {
    return join(dirname(this.file), 'fx-worker-commands.json');
  }

  /** Restaura comandos ainda não entregues e histórico recente de ACK de comandos após reinício do painel. */
  private loadCommands(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.commandFile(), 'utf8')) as { queued?: unknown[]; delivered?: unknown[]; completed?: unknown[] };
      const now = this.now();
      const obj = (value: unknown): Record<string, unknown> | undefined =>
        value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
      for (const raw of Array.isArray(parsed.queued) ? parsed.queued : []) {
        const item = obj(raw);
        const command = obj(item?.command);
        const workerId = typeof item?.workerId === 'string' ? item.workerId : '';
        const createdAt = typeof item?.createdAt === 'number' ? item.createdAt : NaN;
        const expiresAt = typeof item?.expiresAt === 'number' ? item.expiresAt : NaN;
        if (!workerId || !this.workers.has(workerId) || !command || typeof command.id !== 'string'
          || typeof command.kind !== 'string' || command.kind === 'setup-claude-credentials' || !obj(command.payload)) continue;
        if (!Number.isFinite(createdAt) || !Number.isFinite(expiresAt) || expiresAt <= now) continue;
        const queue = this.commands.get(workerId) ?? [];
        if (queue.some((existing) => existing.id === command.id)) continue;
        queue.push(command as unknown as WorkerCommand);
        this.commands.set(workerId, queue);
        this.commandMeta.set(command.id, { workerId, createdAt, expiresAt });
      }
      for (const queue of this.commands.values()) {
        queue.sort((a, b) => (this.commandMeta.get(a.id)?.createdAt ?? 0) - (this.commandMeta.get(b.id)?.createdAt ?? 0));
      }
      for (const raw of Array.isArray(parsed.delivered) ? parsed.delivered : []) {
        const item = obj(raw);
        if (!item || typeof item.id !== 'string' || typeof item.workerId !== 'string') continue;
        const at = typeof item.at === 'number' ? item.at : NaN;
        const expiresAt = typeof item.expiresAt === 'number' ? item.expiresAt : NaN;
        if (!Number.isFinite(at) || !Number.isFinite(expiresAt) || now > expiresAt || !this.workers.has(item.workerId)) continue;
        this.deliveredCommands.set(item.id, { workerId: item.workerId, at, expiresAt });
      }
      for (const raw of Array.isArray(parsed.completed) ? parsed.completed : []) {
        const item = obj(raw);
        if (!item || typeof item.id !== 'string') continue;
        const at = typeof item.at === 'number' ? item.at : NaN;
        if (!Number.isFinite(at) || now - at >= COMMAND_COMPLETED_KEEP_MS) continue;
        this.completedCommands.set(item.id, at);
      }
      this.trimCompleted();
      this.pruneCommands(now);
    } catch { /* arquivo novo ou ilegível: nenhum comando é inferido */ }
  }

  private pruneCommands(now: number): void {
    for (const [id, value] of this.deliveredCommands) {
      if (now > value.expiresAt || now - value.at >= COMMAND_DELIVERED_KEEP_MS) this.deliveredCommands.delete(id);
    }
    for (const [id, at] of this.completedCommands) {
      if (now - at >= COMMAND_COMPLETED_KEEP_MS) this.completedCommands.delete(id);
    }
  }

  private persistCommands(): void {
    try {
      const now = this.now();
      this.pruneCommands(now);
      const queued: Array<{ workerId: string; command: WorkerCommand; createdAt: number; expiresAt: number }> = [];
      for (const [workerId, queue] of this.commands) {
        for (const command of queue) {
          if (command.kind === 'setup-claude-credentials') continue;
          const meta = this.commandMeta.get(command.id);
          if (meta) queued.push({ workerId, command, createdAt: meta.createdAt, expiresAt: meta.expiresAt });
        }
      }
      const delivered = [...this.deliveredCommands.entries()].map(([id, value]) => ({ id, ...value }));
      const completed = [...this.completedCommands.entries()].map(([id, at]) => ({ id, at }));
      const file = this.commandFile();
      mkdirSync(dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, queued, delivered, completed }), { encoding: 'utf8', mode: 0o600 });
      renameSync(temp, file);
    } catch { /* persistência auxiliar: comandos continuam em memória */ }
  }

  private save(required = false): void {
    if (required || this.saveDelayMs <= 0) {
      if (this.pendingSave) { clearTimeout(this.pendingSave); this.pendingSave = null; }
      try { this.writeState(); }
      catch (error) {
        if (required) throw error;
        /* Falha de disco não derruba o servidor; estado da sessão permanece no OpenCode local. */
      }
      return;
    }
    if (this.pendingSave) return;
    this.pendingSave = setTimeout(() => {
      this.pendingSave = null;
      try { this.writeState(); } catch { /* falha de disco auxiliar */ }
    }, this.saveDelayMs);
    this.pendingSave.unref?.();
  }

  private writeState(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tasks = [...this.tasks.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 1_000);
    const temp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ version: 1, workers: [...this.workers.values()], tasks }), { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, this.file);
  }
}
import type { AuditSink } from '../audit/journal';
import type { CompletionSink } from '../notifications/completion-sound';
