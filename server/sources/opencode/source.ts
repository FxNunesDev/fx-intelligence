// Fonte de agentes do OpenCode (AgentSource 'opencode', ver sources/source.ts): observa o servidor `opencode serve` (API
// v2) pelo SSE /api/event e, no boot, pelos GETs de sessões ativas e recentes. Cada sessão vira um agente:
// - principal, na sala da pasta dela (location.directory), enquanto existir (não sai por idade);
// - subagente da sessão mãe, quando tem parentID: entra enquanto trabalha e entrega (📦) ao terminar;
// - subagente de uma sessão do Claude Code, quando metadata.ocgo.thread é o id de uma sessão do Claude presente no
//   escritório: o mesmo que um subagente nativo (entra, trabalha, entrega). Sem essa sessão, vira principal normal.
// O vínculo (principal ou subagente, e de quem) é decidido quando a sessão entra; depois só muda de presença.
//
// Servidor fora do ar (é sob demanda e desliga sozinho depois de 30 min sem sessão ocupada): a fonte tenta de novo com
// backoff, avisa uma vez por queda e, depois de OFFLINE_GRACE_MS, os agentes dela somem (como sessão fechada). Ao voltar,
// o boot refaz o escritório. A fonte só lê (GET e /api/event): nunca manda prompt, comando ou permissão.
//
// Limites conhecidos: um vínculo com o Claude Code só é visto se a sessão do Claude já estiver no escritório
// quando a sessão do OpenCode entra; sessão ociosa não sai por idade (só apagada/arquivada ou servidor fora).
import type { AgentStats, AgentStatus, PermissionDecision, ShellJob, SourceInfo } from '../../../shared/types';
import type { ShellOutcome } from '../../../shared/activity';
import { tr } from '../../../shared/i18n';
import type { OpenCodeConfig } from '../../config';
import type { AccountsService } from '../../accounts/service';
import { errMsg, log } from '../../log';
import type { Office } from '../../model/office';
import type { ExternalRequestSink, PermissionRegistry } from '../../permissions/registry';
import { SPECIAL, truncate } from '../../../shared/activity';
import type { AgentSource } from '../source';
import { detectGitHubResult, githubCallOf } from '../github';
import { describeOpenCodeTool } from './activity';
import { openCodePermissionView, type OpenCodePermissionView } from './permission';
import { OpenCodeClient, OpenCodeHttpError, OpenCodeStallError, readSse, type OpenCodeModelInfo, type OpenCodeSessionInfo } from './client';

/** Prazo histórico de "sessão recente" (mantido no timing por compatibilidade; presença não sai mais por idade). */
export const RECENT_MS = 30 * 60_000;
/** Servidor fora do ar por mais que isto: os agentes da fonte somem. */
export const OFFLINE_GRACE_MS = 15_000;
/** Intervalo da varredura (reconcilia presença/status; atividade parada volta ao "pensando"). */
export const SWEEP_MS = 10_000;
/** Espera entre tentativas de reconexão: cresce de RETRY_MIN_MS até RETRY_MAX_MS. */
export const RETRY_MIN_MS = 1_000;
export const RETRY_MAX_MS = 30_000;
/** Stream de eventos sem nenhum byte por tanto tempo: conexão morta, refaz. */
export const STALL_MS = 120_000;
/** Sessões mais novas pedidas no boot. */
const RECENT_LIMIT = 100;
/** Profundidade máxima ao resolver pais (sessão sob sessão sob sessão...). */
const MAX_DEPTH = 4;

const MAIN_ROLE = tr('Agente principal (OpenCode)');
const SUB_ROLE = tr('Subagente (OpenCode)');

/** Tempos da fonte (os padrões são os de produção; os testes encurtam). */
export interface OpenCodeTiming {
  recentMs: number;
  graceMs: number;
  sweepMs: number;
  retryMinMs: number;
  retryMaxMs: number;
  stallMs: number;
}

export interface OpenCodeSourceOptions {
  accounts: AccountsService;
  office: Office;
  config: OpenCodeConfig;
  /** Registro de permissões do escritório (ligação tardia: criado depois da fonte); ausente = sem cartão. */
  permissions?: () => PermissionRegistry | undefined;
  now?: () => number;
  fetch?: typeof fetch;
  timing?: Partial<OpenCodeTiming>;
}

/** Uma sessão do OpenCode conhecida pela fonte (dentro ou fora do escritório). */
interface Track {
  /** sessionID do OpenCode. */
  id: string;
  /** Id no Office. */
  key: string;
  directory: string;
  parentID?: string;
  /** metadata.ocgo.thread: id de uma sessão do Claude Code. */
  thread?: string;
  title?: string;
  model?: string;
  /** Agente do OpenCode: build (executa) ou plan (read-only). */
  mode?: 'plan' | 'build';
  createdAt: number;
  /** Última notícia da sessão (epoch ms): atualização do boot ou de um evento. */
  lastAt: number;
  running: boolean;
  inOffice: boolean;
  /** Chave do dono quando entrou como subagente; ausente = principal. */
  ownerKey?: string;
  stats: AgentStats;
  /** Chamadas de ferramenta em andamento: id da chamada → nome. */
  calls: Map<string, string>;
  /** Entrada das chamadas (para detectar GitHub no resultado e shells em segundo plano). */
  callInputs: Map<string, { name: string; input: Record<string, unknown> }>;
  /** Shells em andamento da sessão (comandos da ferramenta `shell`). */
  shells: Map<string, ShellJob>;
  /** Pedidos de permissão abertos (requestID → visão do cartão). */
  permissions: Map<string, { view: OpenCodePermissionView; action: string }>;
}

type State = 'starting' | 'online' | 'offline';

export class OpenCodeSource implements AgentSource {
  readonly provider = 'opencode' as const;
  readonly accountId: string;
  private readonly client: OpenCodeClient;
  private readonly now: () => number;
  private readonly timing: OpenCodeTiming;
  private readonly tracks = new Map<string, Track>();
  private readonly pendingFetch = new Set<string>();
  private state: State = 'starting';
  private error?: string;
  private retryWait: number;
  private stopped = false;
  private abort: AbortController | null = null;
  private wake: { timer: ReturnType<typeof setTimeout>; resolve: () => void } | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  /** Custo sendo relido do servidor (evita dois GETs ao mesmo tempo para a mesma sessão). */
  private refreshingCost = new Set<string>();
  private firstTry: Promise<void> = Promise.resolve();
  private markFirstTry: () => void = () => undefined;

  constructor(private readonly opts: OpenCodeSourceOptions) {
    this.now = opts.now ?? Date.now;
    this.timing = { recentMs: RECENT_MS, graceMs: OFFLINE_GRACE_MS, sweepMs: SWEEP_MS, retryMinMs: RETRY_MIN_MS, retryMaxMs: RETRY_MAX_MS, stallMs: STALL_MS, ...opts.timing };
    this.retryWait = this.timing.retryMinMs;
    this.client = new OpenCodeClient({ url: opts.config.url, password: opts.config.password, fetch: opts.fetch });
    // Uma conta por servidor (sem uso nem plano: o OpenCode não tem limite de plano que a fonte leia).
    const [entry] = opts.accounts.setProviderAccounts('opencode', [
      { dir: opts.config.url, detected: { id: 'opencode', configDir: opts.config.url, short: 'O', name: 'OpenCode', color: '#5ab0a0' } },
    ]);
    this.accountId = entry.id;
  }

  /** Liga: a primeira tentativa (boot) termina antes de a promessa resolver; depois a fonte segue no ciclo de reconexão. */
  start(): Promise<void> {
    this.stopped = false;
    this.firstTry = new Promise<void>((resolve) => (this.markFirstTry = resolve));
    this.sweepTimer = setInterval(() => this.safeSweep(), this.timing.sweepMs);
    this.sweepTimer.unref?.();
    void this.run();
    return this.firstTry;
  }

  stop(): void {
    this.stopped = true;
    this.abort?.abort();
    this.abort = null;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.sweepTimer = null;
    this.graceTimer = null;
    if (this.wake) {
      clearTimeout(this.wake.timer);
      this.wake.resolve();
      this.wake = null;
    }
    this.markFirstTry();
  }

  sources(): SourceInfo[] {
    let sessions = 0;
    for (const t of this.tracks.values()) if (t.inOffice && t.ownerKey === undefined) sessions++;
    const info: SourceInfo = { label: this.accountId, provider: 'opencode', path: this.opts.config.url, sessions, ok: this.state === 'online' };
    if (this.error && this.state !== 'online') info.error = this.error;
    return [info];
  }

  /** Catálogo disponível no diretório do projeto; preços ausentes continuam ausentes. */
  models(directory: string): Promise<OpenCodeModelInfo[]> {
    return this.client.models(directory);
  }

  /** Provedores configurados no OpenCode para o diretório (os que têm chave/credencial). */
  providers(directory: string): Promise<string[]> {
    return this.client.providers(directory);
  }

  /** Controle explícito da sessão, chamado somente por ação do usuário na interface local. */
  selectModel(sessionID: string, providerID: string, modelID: string): Promise<void> {
    return this.client.selectModel(sessionID, providerID, modelID);
  }

  /** Troca o agente da sessão (plan/build) a partir da próxima chamada do modelo. */
  switchAgent(sessionID: string, agent: 'plan' | 'build'): Promise<void> {
    return this.client.switchAgent(sessionID, agent);
  }

  /** Envia texto que o usuário submeteu no painel. */
  prompt(sessionID: string, text: string, files?: Array<{ uri: string; name?: string; description?: string }>, variant?: string): Promise<void> {
    return this.client.prompt(sessionID, text, files, variant);
  }

  /** Remove a sessão e o histórico (ação explícita do usuário). */
  deleteSession(sessionID: string): Promise<void> {
    return this.client.deleteSession(sessionID);
  }

  /** Arquiva a sessão sem apagar o histórico. */
  async archiveSession(sessionID: string): Promise<void> {
    await this.client.archiveSession(sessionID);
    // Arquivada sai do escritório imediatamente (o cache não deve trazê-la de volta).
    this.forget(sessionID);
  }

  /** Interrompe o turno em execução sem apagar o histórico. */
  interruptSession(sessionID: string): Promise<boolean> {
    return this.client.interruptSession(sessionID);
  }

  /** Mensagens da sessão para a tela de conversa. */
  messages(sessionID: string, limit = 80): Promise<unknown[]> {
    return this.client.messages(sessionID, limit);
  }

  /** Chave de API guardada no OpenCode para um provedor (ex.: deepseek); undefined se não houver. */
  credentialKey(integrationID: string): Promise<string | undefined> {
    return this.client.credentialKey(integrationID).catch(() => undefined);
  }

  /** Sessões conhecidas do OpenCode (para o histórico de 7 dias). */
  recentSessions(limit: number): Promise<OpenCodeSessionInfo[]> {
    return this.client.recentSessions(limit);
  }

  /** Sessão como o servidor a vê agora (custo e tokens acumulados). */
  sessionInfo(sessionID: string): Promise<OpenCodeSessionInfo | undefined> {
    return this.client.session(sessionID);
  }

  /** Ids das sessões com turno rodando agora (GET /api/session/active). */
  activeIds(): Promise<string[]> {
    return this.client.activeIds();
  }

  /** Cria uma sessão nova no notebook (a partir do hub de conversas). */
  createSession(input: { directory: string; title?: string; agent?: 'plan' | 'build'; model?: { id: string; providerID: string }; metadata?: Record<string, unknown> }): Promise<OpenCodeSessionInfo | undefined> {
    return this.client.createSession(input);
  }

  /** Sem arquivo de transcript: o terminal desta fonte fica para depois (o parser padrão não se aplica). */
  transcriptPathOf(_agentId: string): undefined {
    return undefined;
  }

  // ---------------------------------------------------------------- conexão

  private async run(): Promise<void> {
    while (!this.stopped) {
      const ac = new AbortController();
      this.abort = ac;
      try {
        await this.cycle(ac.signal);
      } catch (err) {
        if (this.stopped) return;
        this.offline(err);
      } finally {
        ac.abort();
        this.abort = null;
      }
      if (this.stopped) return;
      await this.sleep(this.retryWait);
      this.retryWait = Math.min(this.retryWait * 2, this.timing.retryMaxMs);
    }
  }


  /** Uma conexão: confere o servidor, abre o stream, faz o boot e lê os eventos até a conexão cair (sempre lança). */
  private async cycle(signal: AbortSignal): Promise<void> {
    const info = await this.client.info();
    const stream = await this.client.openEvents(signal);
    await this.bootSnapshot();
    this.online(info.version);
    await readSse(stream, (ev) => this.onEvent(ev), this.timing.stallMs);
    throw new Error(tr('o servidor fechou a conexão de eventos'));
  }

  /** Boot: as sessões ativas e as recentes, entre office.beginBoot e office.endBoot (sempre em par). */
  private async bootSnapshot(): Promise<void> {
    const office = this.opts.office;
    office.beginBoot();
    try {
      const [activeIds, recent] = await Promise.all([this.client.activeIds(), this.client.recentSessions(RECENT_LIMIT)]);
      const byId = new Map(recent.map((s) => [s.id, s]));
      for (const id of activeIds) {
        if (byId.has(id)) continue;
        const s = await this.client.session(id);
        if (s) byId.set(id, s);
      }
      this.applySnapshot(new Set(activeIds), [...byId.values()]);
    } finally {
      office.endBoot();
    }
  }

  private applySnapshot(active: Set<string>, sessions: OpenCodeSessionInfo[]): void {
    const now = this.now();
    const seen = new Set<string>();
    for (const s of sessions) {
      if (s.time?.archived || isDelegationSession(s)) continue;
      const at = s.time?.updated ?? s.time?.created ?? now;
      const running = active.has(s.id);
      seen.add(s.id);
      this.upsert(s, running, at);
    }
    // O que o servidor não devolve mais (apagado, ou envelhecido) sai.
    for (const id of [...this.tracks.keys()]) if (!seen.has(id)) this.forget(id);
    this.reconcileAll();
  }

  private online(version: string): void {
    const was = this.state;
    this.state = 'online';
    this.error = undefined;
    this.retryWait = this.timing.retryMinMs;
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
    if (was !== 'online') log.info(tr('OpenCode ({0}): conectado (versão {1}).', [this.opts.config.url, version]));
    this.markFirstTry();
  }

  private offline(err: unknown): void {
    const was = this.state;
    this.state = 'offline';
    this.error = describeError(err);
    this.markFirstTry();
    // Um aviso por queda (não a cada tentativa); os agentes somem só se a queda passar do prazo de graça.
    if (was !== 'offline') log.warn(tr('OpenCode ({0}): sem resposta ({1}). Tentando de novo.', [this.opts.config.url, this.error]));
    if (!this.graceTimer) {
      this.graceTimer = setTimeout(() => {
        this.graceTimer = null;
        this.dropAll();
      }, this.timing.graceMs);
      this.graceTimer.unref?.();
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = null;
        resolve();
      }, ms);
      timer.unref?.();
      this.wake = { timer, resolve };
    });
  }

  /** Servidor caiu de vez: os agentes saem (subagentes entregam, como nas outras fontes ao sumir). */
  private dropAll(): void {
    const all = [...this.tracks.values()];
    for (const t of all.filter((x) => x.ownerKey !== undefined)) this.leave(t);
    for (const t of all) this.leave(t);
    this.tracks.clear();
  }

  // ---------------------------------------------------------------- eventos ao vivo

  private onEvent(raw: unknown): void {
    const ev = asEnvelope(raw);
    if (!ev) return;
    const d = ev.data;
    const at = typeof ev.created === 'number' ? ev.created : this.now();
    if (ev.type === 'permission.asked' || ev.type === 'permission.replied' || ev.type === 'permission.rejected') {
      const sid = str(d.sessionID);
      if (sid) this.onPermissionEvent(ev.type, sid, d, at);
      return;
    }
    if (ev.type === 'shell.created' || ev.type === 'shell.exited' || ev.type === 'shell.deleted' || ev.type === 'experimental.job.updated') {
      this.onShellEvent(ev.type, d, at);
      return;
    }
    const sid = str(d.sessionID);
    if (!sid) return;
    if (ev.type === 'session.created') {
      this.onCreated(sid, ev);
      return;
    }
    if (ev.type === 'session.deleted') {
      this.forget(sid);
      return;
    }
    const t = this.tracks.get(sid);
    if (!t) {
      if (ev.type === 'session.execution.started' || ev.type === 'session.tool.called' || ev.type === 'session.step.started') void this.fetchUnknown(sid);
      return;
    }
    t.lastAt = Math.max(t.lastAt, at);
    switch (ev.type) {
      case 'session.renamed':
        t.title = str(d.title) ?? t.title;
        break;
      case 'session.execution.started':
        t.running = true;
        break;
      case 'session.step.started':
        t.model = str(rec(d.model)?.id) ?? t.model;
        break;
      case 'session.step.ended': {
        const tokens = rec(d.tokens);
        t.stats.tokensIn += num(tokens?.input);
        t.stats.tokensOut += num(tokens?.output);
        break;
      }
      case 'session.usage.updated': {
        if (typeof d.cost === 'number' && Number.isFinite(d.cost)) t.stats.costUSD = Math.round(d.cost * 10_000) / 10_000;
        const tokens = rec(d.tokens);
        if (tokens) {
          const cached = num(rec(tokens.cache)?.read) + num(rec(tokens.cache)?.write);
          t.stats.tokensIn = num(tokens.input) + cached;
          t.stats.tokensOut = num(tokens.output);
        }
        this.push(t);
        break;
      }
      case 'session.tool.input.started': {
        const callId = str(d.id);
        const name = str(d.name);
        if (callId && name) t.calls.set(callId, name);
        break;
      }
      case 'session.tool.called':
        this.toolCalled(t, d, at);
        break;
      case 'session.tool.success': {
        const callId = str(d.id);
        if (callId) {
          this.maybeGitHub(t, callId, d, false, at);
          t.calls.delete(callId);
          t.callInputs.delete(callId);
        }
        break;
      }
      case 'session.tool.failed':
        this.toolFailed(t, d, at);
        break;
      case 'session.text.ended':
        this.text(t, d, at, ev.id);
        break;
      default:
        if (ev.type.startsWith('session.execution.')) {
          t.running = false;
          // O turno acabou com shell em segundo plano rodando: a sessão fica na cena (status shell) até terminar.
          for (const j of t.shells.values()) j.background = true;
          this.publishShells(t);
          // O custo acumulado muda durante o turno; relê ao terminar para o painel não ficar no valor antigo.
          this.refreshCost(t);
        }
    }
    this.reconcile(t);
  }

  // ------------------------------------------------------------------ permissões (OpenCode → escritório)

  private onPermissionEvent(type: string, sid: string, d: Record<string, unknown>, at: number): void {
    const requestId = str(d.id) ?? str(d.requestID);
    if (!requestId) return;
    const t = this.tracks.get(sid);
    if (!t) {
      void this.fetchUnknown(sid).then(() => {
        const fresh = this.tracks.get(sid);
        if (fresh) this.onPermissionEvent(type, sid, d, at);
      });
      return;
    }
    const key = `${sid}:${requestId}`;
    if (type === 'permission.asked') {
      const action = str(d.action) ?? 'permission';
      const view = openCodePermissionView(action, d.resources, rec(d.metadata));
      t.permissions.set(requestId, { view, action });
      const permissions = this.opts.permissions?.();
      const sink: ExternalRequestSink = {
        decide: async (decision: PermissionDecision): Promise<'ok' | 'gone' | 'unavailable'> => {
          try {
            const reply = decision.behavior === 'allow' ? 'once' : decision.behavior === 'deny' ? 'reject' : 'reject';
            await this.client.replyPermission(sid, requestId, reply);
            return 'ok';
          } catch (err) {
            if (err instanceof OpenCodeHttpError && (err.status === 404 || err.status === 409)) return 'gone';
            return 'unavailable';
          }
        },
      };
      permissions?.registerExternal({ provider: 'opencode', key, agentId: t.key, sessionId: sid, ...view }, sink);
      this.reconcile(t);
      return;
    }
    // permission.replied / permission.rejected: o pedido foi respondido no OpenCode (ou no escritório).
    t.permissions.delete(requestId);
    this.opts.permissions?.()?.resolveExternal(key);
    this.reconcile(t);
  }

  // ------------------------------------------------------------------ shells (comandos do OpenCode → shell do escritório)

  private publishShells(t: Track): void {
    if (!this.opts.office.has(t.key)) return;
    const jobs = [...t.shells.values()].sort((a, b) => a.startedAt - b.startedAt);
    this.opts.office.setShells(t.key, jobs);
  }

  private onShellEvent(type: string, d: Record<string, unknown>, at: number): void {
    if (type === 'shell.created') {
      const info = rec(d.info);
      if (!info) return;
      const shellId = str(info.id);
      const meta = rec(info.metadata);
      const sid = str(meta?.sessionID) ?? str(info.sessionID);
      if (!shellId || !sid) return;
      const t = this.tracks.get(sid);
      if (!t) return;
      const callId = str(meta?.callID);
      const call = callId ? t.callInputs.get(callId) : undefined;
      const command = str(info.command) ?? str(call?.input.command) ?? '';
      const time = rec(info.time);
      const startedAt = typeof time?.started === 'number' ? time.started : at;
      const label = command ? truncate(command.replace(/\s+/g, ' '), 80) : tr('Comando no terminal');
      const background = call?.input.background === true || !t.running;
      const job: ShellJob = { id: shellId, label, ...(command ? { command } : {}), startedAt, background, kind: 'shell' };
      t.shells.set(shellId, job);
      this.publishShells(t);
      this.reconcile(t);
      return;
    }
    if (type === 'shell.deleted') {
      const shellId = str(d.id);
      if (!shellId) return;
      for (const t of this.tracks.values()) {
        if (t.shells.delete(shellId)) {
          this.publishShells(t);
          this.reconcile(t);
        }
      }
      return;
    }
    const info = rec(d.info);
    const shellId = type === 'shell.exited' ? str(d.id) : str(info?.id);
    if (!shellId) return;
    let owner: Track | undefined;
    for (const t of this.tracks.values()) {
      if (t.shells.has(shellId)) {
        owner = t;
        break;
      }
    }
    if (!owner) return;
    const job = owner.shells.get(shellId)!;
    let outcome: ShellOutcome = 'ok';
    let summary: string | undefined;
    const st = str(type === 'shell.exited' ? d.status : info?.status) ?? str(d.status);
    const exit = type === 'shell.exited' && typeof d.exit === 'number' ? d.exit : undefined;
    if (st === 'killed' || st === 'cancelled' || st === 'interrupted') outcome = 'killed';
    else if (st === 'failed' || st === 'error' || (exit !== undefined && exit !== 0)) outcome = 'failed';
    else outcome = 'ok';
    if (st) summary = st;
    owner.shells.delete(shellId);
    const doneAt = Math.max(at, job.startedAt);
    this.opts.office.shellDone(owner.key, { id: job.id, label: job.label, startedAt: job.startedAt, ...(job.command ? { command: job.command } : {}) }, outcome, doneAt, { ...(summary ? { summary } : {}) });
    this.publishShells(owner);
    this.reconcile(owner);
  }

  /**
   * Relê o custo acumulado da sessão no servidor do OpenCode. O snapshot de sessão só era lido no boot; sem isto o
   * valor ao lado do agente ficava congelado no começo do turno (ex.: US$ 0,02 enquanto a sessão já estava em 0,19).
   */
  private refreshCost(t: Track): void {
    if (this.refreshingCost.has(t.id)) return;
    this.refreshingCost.add(t.id);
    void this.client.session(t.id)
      .then((s) => {
        if (!s || typeof s.cost !== 'number' || !Number.isFinite(s.cost)) return;
        t.stats.costUSD = Math.round(s.cost * 10_000) / 10_000;
        this.push(t);
      })
      .catch(() => {
        // Sem a leitura agora: a próxima varredura tenta de novo.
      })
      .finally(() => this.refreshingCost.delete(t.id));
  }

  private onCreated(sid: string, ev: Envelope): void {
    const d = ev.data;
    const at = typeof ev.created === 'number' ? ev.created : this.now();
    const directory = str(ev.location?.directory) ?? str(rec(d.location)?.directory) ?? '';
    const s: OpenCodeSessionInfo = { id: sid, location: { directory }, time: { created: at, updated: at } };
    const parentID = str(d.parentID);
    if (parentID) s.parentID = parentID;
    const title = str(d.title);
    if (title) s.title = title;
    const metadata = rec(d.metadata);
    if (metadata) s.metadata = metadata;
    // Sessão interna de delegação da Diretoria não entra no escritório nem nas Conversas.
    if (isDelegationSession(s)) return;
    const model = rec(d.model);
    if (model) s.model = { id: str(model.id), ...(str(model.providerID) ? { providerID: str(model.providerID) } : {}) };
    this.reconcile(this.upsert(s, false, at));
  }

  /** Sessão que começou a rodar e não estava na lista do boot (uma sessão antiga, acordada): busca os dados dela. */
  private async fetchUnknown(sid: string): Promise<void> {
    if (this.pendingFetch.has(sid)) return;
    this.pendingFetch.add(sid);
    try {
      const s = await this.client.session(sid);
      if (s && !s.time?.archived && !isDelegationSession(s) && this.state === 'online') {
        const at = s.time?.updated ?? this.now();
        this.reconcile(this.upsert(s, true, at));
      }
    } catch {
      // Sem a sessão, o próximo evento dela tenta de novo; o aviso de servidor fora do ar já foi dado por quem caiu.
    } finally {
      this.pendingFetch.delete(sid);
    }
  }

  private toolCalled(t: Track, d: Record<string, unknown>, at: number): void {
    const callId = str(d.id);
    const name = (callId && t.calls.get(callId)) || str(d.name) || 'tool';
    const input = rec(d.input) ?? {};
    t.stats.toolCalls += 1;
    if (callId) {
      t.callInputs.set(callId, { name, input });
      if (t.callInputs.size > 64) t.callInputs.delete(t.callInputs.keys().next().value!);
    }
    if (!this.opts.office.has(t.key)) return;
    const { desc, tool } = describeOpenCodeTool(name, input);
    this.opts.office.addActivity(t.key, { id: `${t.key}#${callId ?? at}`, at, ...desc, tool }, true);
    this.push(t);
  }

  private toolFailed(t: Track, d: Record<string, unknown>, at: number): void {
    const callId = str(d.id);
    const name = (callId && t.calls.get(callId)) || str(d.name) || 'tool';
    if (callId) {
      this.maybeGitHub(t, callId, d, true, at);
      t.calls.delete(callId);
      t.callInputs.delete(callId);
    }
    const error = rec(d.error);
    // Interrupção pelo usuário não é erro de ferramenta (o evento de execução já mostra que parou).
    if (error?.type === 'aborted' || !this.opts.office.has(t.key)) return;
    const msg = str(error?.message);
    this.opts.office.addActivity(t.key, { id: `${t.key}#${callId ?? at}:err`, at, ...SPECIAL.error(name, msg), tool: name, error: true }, true);
  }

  /** Detecta PR/push/CI/release (gh, git push, MCP do GitHub) no resultado de uma ferramenta do OpenCode. */
  private maybeGitHub(t: Track, callId: string, d: Record<string, unknown>, isError: boolean, at: number): void {
    const call = t.callInputs.get(callId);
    if (!call || !this.opts.office.has(t.key)) return;
    const input = call.input.file_path === undefined && typeof call.input.filePath === 'string'
      ? { ...call.input, file_path: call.input.filePath }
      : call.input;
    let { tool } = describeOpenCodeTool(call.name, call.input);
    // Alguns clientes MCP do OpenCode sem prefixo mcp__: `github_create_pull_request` -> `mcp__github__create_pull_request`.
    if (!tool.startsWith('mcp__') && /^github[_.-]/i.test(call.name)) tool = 'mcp__github__' + call.name.replace(/^github[_.-]/i, '');
    const gh = githubCallOf(tool, input);
    if (!gh) return;
    let content: unknown = d.content;
    if (isError) {
      const err = rec(d.error);
      content = str(err?.message) ?? d.content;
    }
    const event = detectGitHubResult(gh, { content, tur: {}, isError });
    if (event) this.opts.office.githubEvent(t.key, event, { key: callId, at, live: true });
  }

  private text(t: Track, d: Record<string, unknown>, at: number, eventId: string | undefined): void {
    const text = str(d.text);
    if (!text || !this.opts.office.has(t.key)) return;
    this.opts.office.addActivity(t.key, { id: `${t.key}#text:${eventId ?? at}`, at, ...SPECIAL.respond(text) }, true);
  }

  // ---------------------------------------------------------------- sessões e escritório

  /** Cria ou atualiza o registro da sessão (sem mexer no escritório). */
  private upsert(s: OpenCodeSessionInfo, running: boolean, at: number): Track {
    let t = this.tracks.get(s.id);
    if (!t) {
      t = {
        id: s.id,
        key: `${this.accountId}:${s.id}`,
        directory: '',
        createdAt: s.time?.created ?? at,
        lastAt: at,
        running,
        inOffice: false,
        stats: zeroStats(),
        calls: new Map(),
        callInputs: new Map(),
        shells: new Map(),
        permissions: new Map(),
      };
      this.tracks.set(s.id, t);
    }
    t.directory = s.location?.directory || t.directory;
    t.parentID = s.parentID || undefined;
    t.thread = threadOf(s.metadata);
    t.title = s.title || undefined;
    t.model = s.model?.id || t.model;
    if (s.agent === 'plan' || s.agent === 'build') t.mode = s.agent;
    if (t.mode && this.opts.office.get(t.key)?.mode !== t.mode) this.opts.office.setMode(t.key, t.mode);
    t.createdAt = s.time?.created ?? t.createdAt;
    t.lastAt = Math.max(t.lastAt, at);
    t.running = running;
    // O servidor devolve o acumulado da sessão; ele é a fonte de verdade para custo e tokens.
    if (typeof s.cost === 'number' && Number.isFinite(s.cost)) t.stats.costUSD = Math.round(s.cost * 10_000) / 10_000;
    if (s.tokens) {
      const cached = num(s.tokens.cache?.read) + num(s.tokens.cache?.write);
      t.stats.tokensIn = num(s.tokens.input) + cached;
      t.stats.tokensOut = num(s.tokens.output);
    }
    return t;
  }

  private reconcileAll(): void {
    for (const t of [...this.tracks.values()]) this.reconcile(t);
  }

  private safeSweep(): void {
    if (this.state !== 'online') return;
    try {
      this.reconcileAll();
      for (const t of this.tracks.values()) if (t.inOffice && t.ownerKey === undefined && t.running) {
        this.opts.office.fillWorkingActivity(t.key);
        this.refreshCost(t);
      }
    } catch (err) {
      log.warnOnce(`opencode-sweep:${errMsg(err)}`, tr('OpenCode: falha na varredura: {0}', [errMsg(err)]));
    }
  }

  /**
   * Põe a sessão no escritório, ou tira, conforme a presença:
   * - principal: só aparece trabalhando (ou esperando permissão / shell em segundo plano). Sessão ociosa sai da
   *   cena — a sala fica montada (Office knownRooms) e o personagem volta ao ser chamado para trabalhar;
   * - subagente: aparece enquanto roda, sob o dono, e entrega ao terminar.
   * Idempotente.
   */
  private reconcile(t: Track, depth = 0): void {
    const office = this.opts.office;
    if (t.inOffice && !office.has(t.key)) {
      t.inOffice = false;
      t.ownerKey = undefined;
    }
    const activeMain = t.running || t.shells.size > 0 || t.permissions.size > 0;
    if (t.inOffice) {
      const keep = t.ownerKey === undefined ? activeMain : t.running && office.has(t.ownerKey);
      if (!keep) {
        if (t.ownerKey === undefined) this.retireMain(t);
        else this.leave(t);
        return;
      }
    } else {
      const owner = this.ownerFor(t, depth);
      // Subagente de pai que não está no escritório espera o pai (o pai entra antes, na varredura ou no próximo evento).
      if (t.parentID && owner === undefined) return;
      if (owner !== undefined ? !t.running : !activeMain) return;
      if (!this.enter(t, owner)) return;
    }
    this.sync(t);
  }

  /** Chave do dono: a sessão mãe (entrando antes, se preciso) ou o agente do Claude Code com o id do metadata. */
  private ownerFor(t: Track, depth: number): string | undefined {
    if (t.parentID) {
      const parent = this.tracks.get(t.parentID);
      if (!parent || parent === t || depth >= MAX_DEPTH) return undefined;
      if (!parent.inOffice) this.reconcile(parent, depth + 1);
      return parent.inOffice ? parent.key : undefined;
    }
    return this.claudeKeyOf(t.thread);
  }

  /** Principal do Claude Code (não é OpenCode nem Codex) com este id de sessão, se estiver no escritório. */
  private claudeKeyOf(thread: string | undefined): string | undefined {
    if (!thread) return undefined;
    return this.opts.office.list().find((a) => a.kind === 'main' && (a.provider ?? 'claude') === 'claude' && a.sessionId === thread && a.status !== 'offline')?.id;
  }

  private enter(t: Track, owner: string | undefined): boolean {
    const office = this.opts.office;
    // Registro de outro tipo com este id (ex.: subagente já entregue, ainda na graça do dono) não vira principal, nem o
    // contrário: o addMain sobre um registro existente só tira o removeAt e deixa o subagente órfão. A varredura seguinte tenta de novo.
    const ex = office.get(t.key);
    if (ex && ex.kind !== (owner === undefined ? 'main' : 'sub')) return false;
    if (owner === undefined) {
      if (!t.directory) return false;
      office.addMain({
        id: t.key,
        provider: 'opencode',
        account: this.accountId,
        sessionId: t.id,
        cwd: t.directory,
        role: MAIN_ROLE,
        ...(t.mode ? { mode: t.mode } : {}),
        startedAt: t.createdAt,
        status: this.statusOf(t),
        ...(t.permissions.size ? { waitingFor: tr('aprovar uma permissão') } : {}),
      });
    } else {
      const added = office.addSub({
        id: t.key,
        parentId: owner,
        sessionId: t.id,
        role: SUB_ROLE,
        ...(t.title ? { title: t.title } : {}),
        background: false,
        startedAt: t.createdAt,
        provider: 'opencode',
        account: this.accountId,
      });
      if (!added) return false;
    }
    t.inOffice = true;
    t.ownerKey = owner;
    return true;
  }

  private statusOf(t: Track): AgentStatus {
    if (t.permissions.size > 0) return 'waiting';
    if (t.ownerKey !== undefined) return t.running ? 'working' : 'done';
    if (t.running) return 'working';
    if (t.shells.size > 0) return 'shell';
    return 'idle';
  }

  /** Estado da sessão no escritório: status, o que faz agora (ferramenta, pensamento, shell, permissão) e os números. */
  private sync(t: Track): void {
    const office = this.opts.office;
    if (!office.has(t.key)) return;
    if (t.ownerKey !== undefined && t.running) office.reactivateSub(t.key);
    const status = this.statusOf(t);
    if (status === 'waiting') office.setStatus(t.key, 'waiting', tr('aprovar uma permissão'));
    else office.setStatus(t.key, status);
    this.publishShells(t);
    if (status === 'working') office.fillWorkingActivity(t.key);
    else if (status === 'shell') office.fillShellActivity(t.key);
    this.push(t);
  }

  /**
   * Sai da cena quando o turno termina sem shells nem permissão pendentes: registra o "concluiu" e some sem
   * anunciar encerramento de sessão (a sessão continua aberta no OpenCode e pode voltar a trabalhar).
   */
  private retireMain(t: Track): void {
    const office = this.opts.office;
    if (office.has(t.key) && office.get(t.key)?.status !== 'offline') {
      office.setShells(t.key, []);
      office.setStatus(t.key, 'idle');
    }
    office.closeMain(t.key, { quiet: true });
    t.inOffice = false;
    t.ownerKey = undefined;
    t.shells.clear();
  }

  private leave(t: Track): void {
    if (!t.inOffice) return;
    if (t.ownerKey !== undefined) this.opts.office.completeSub(t.key);
    else this.opts.office.closeMain(t.key);
    t.inOffice = false;
    t.ownerKey = undefined;
    t.shells.clear();
  }

  private forget(sid: string): void {
    const t = this.tracks.get(sid);
    if (!t) return;
    this.leave(t);
    this.tracks.delete(sid);
  }

  /** Título, modelo e números da sessão (o mesmo canal que o transcript usa no Claude Code e no Codex). */
  private push(t: Track): void {
    this.opts.office.applyTranscript(t.key, { title: t.title, tasks: [], stats: { ...t.stats }, model: t.model });
  }
}

interface Envelope {
  id?: string;
  type: string;
  created?: number;
  location?: { directory?: string };
  data: Record<string, unknown>;
}

function asEnvelope(raw: unknown): Envelope | undefined {
  const o = rec(raw);
  if (!o || typeof o.type !== 'string') return undefined;
  return { id: str(o.id), type: o.type, created: typeof o.created === 'number' ? o.created : undefined, location: rec(o.location) as Envelope['location'], data: rec(o.data) ?? {} };
}

function zeroStats(): AgentStats {
  return { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 };
}

function rec(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** metadata.ocgo.thread (id de uma sessão do Claude Code), se houver. */
export function threadOf(metadata: Record<string, unknown> | undefined): string | undefined {
  return str(rec(metadata?.ocgo)?.thread);
}

/** Sessão interna de delegação da Diretoria: executa isolada, fora da conversa direta do agente. */
export const DELEGATION_SESSION_METADATA = Object.freeze({ fx: 'delegation' });
export function isDelegationSession(session: { metadata?: Record<string, unknown> }): boolean {
  return session.metadata?.fx === 'delegation';
}

function describeError(err: unknown): string {
  if (err instanceof OpenCodeHttpError) return err.status === 401 || err.status === 403 ? tr('senha recusada ({0})', [err.status]) : `HTTP ${err.status}`;
  if (err instanceof OpenCodeStallError) return tr('sem dados por muito tempo');
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof cause === 'string' ? cause : errMsg(err);
}
