// Barra lateral do Escritório: PCs -> projetos abertos pelo usuário -> agentes.
// O projeto só sai da lista quando o usuário fecha (×); agente ocioso ou sessão encerrada continua no cache local
// (ui/office-projects.ts) até ser arquivado. Selos OPENCODE/CODEX ficam sempre visíveis, e o custo de cada agente
// aparece na própria linha.
import type { AgentInfo, Provider, RecentSession } from '../../../shared/types';
import { isPresentWorkerTask } from '../../../shared/fx-task-presence';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setAttr, setHidden, setText, setTitle, setVariant } from './dom';
import { formatUSD, normalizeSearch, relativeTime, shortPath } from './format';
import {
  addOpenProject,
  engineLabel,
  enginesOf,
  filterProjectCandidates,
  isProjectOpen,
  knownAgentsFor,
  loadCollapsedProjects,
  loadKnownAgents,
  loadOpenProjects,
  mergeProjectCandidates,
  openProjectsInitialized,
  projectFolderName,
  projectKey,
  rememberAgents,
  removeKnownAgent,
  removeOpenProject,
  saveCollapsedProjects,
  saveKnownAgents,
  saveOpenProjects,
  seedOpenProjects,
  totalCost,
  type Engine,
  type KnownAgent,
  type OfficeProject,
  type ProjectCandidate,
} from './office-projects';
import { folderName, loadWorkerProjects, pcDisplayName, projectDisplayName, rememberWorkerProject, taskAgentName } from './fx-projects';
import { isArchivedAgent, loadArchivedSessions, markSessionArchived } from './archived';
import { setFxPresence } from './fx-presence';
import { ICONS } from './icons';
import { statusLabel } from './model';
import { localAgentBackgroundRunning, workerTaskBackgroundRunning } from './background-activity';
import { createAgentRow, updateAgentRow } from './rows';
import { parseRecentSessions } from './recent-sessions';
import { tr } from '../../../shared/i18n';

interface FxWorker {
  id: string;
  name: string;
  status: string;
  desktop?: boolean;
  version?: string;
  opencode?: string;
  codex?: string;
}

interface FxTask {
  id: string;
  title: string;
  project: string;
  state: string;
  updatedAt?: number;
  engine?: string;
  provider?: string;
  sessionId?: string;
  cost?: number;
  mode?: string;
  agentName?: string;
}

interface BrowseEntry { name: string; path: string; directory?: boolean; kind?: string }

type SideStatus = 'working' | 'waiting' | 'shell' | 'idle' | 'offline' | 'recent';

interface SideAgent {
  /** Chave do elemento: muda quando o agente passa de vivo para recente. */
  key: string;
  id: string;
  pc: string;
  name: string;
  provider: Provider;
  statusKind: SideStatus;
  statusText: string;
  title?: string;
  activity?: string;
  lastAt: number;
  live: boolean;
  canArchive: boolean;
  canTerminal: boolean;
  costUSD?: number;
  sessionId?: string;
  taskId?: string;
  local?: AgentInfo;
  subs?: AgentInfo[];
  task?: FxTask;
  known?: KnownAgent;
}

interface ProjectData {
  key: string;
  pc: string;
  path: string;
  name: string;
  agents: SideAgent[];
  engines: Engine[];
  activeCount: number;
  costUSD: number;
  lastAt: number;
}

interface PcData {
  id: string;
  name: string;
  online: boolean;
  worker?: FxWorker;
  projects: ProjectData[];
  hiddenActive: ProjectData[];
}

interface CostState {
  ids: Set<string>;
  sum: number;
  fetchedAt: number;
  lastSeen: number;
  busy: boolean;
}

interface SearchView {
  el: HTMLElement;
  input: HTMLInputElement;
  results: HTMLElement;
  open: boolean;
  candidates: ProjectCandidate[];
  loadedAt: number;
  loading: boolean;
  request: number;
}

interface PcView {
  el: HTMLElement;
  name: HTMLElement;
  meta: HTMLElement;
  dot: HTMLElement;
  warn: HTMLButtonElement;
  add: HTMLButtonElement;
  searchBtn: HTMLButtonElement;
  search: SearchView;
  projectsEl: HTMLElement;
  projects: Map<string, ProjectView>;
}

interface SubView { row: HTMLButtonElement; el: HTMLElement }

interface LocalAgentView {
  kind: 'local';
  el: HTMLElement;
  row: HTMLButtonElement;
  term: HTMLButtonElement;
  archive: HTMLButtonElement;
  subsEl: HTMLElement;
  subs: Map<string, SubView>;
}

interface CompactAgentView {
  kind: 'remote' | 'known';
  el: HTMLElement;
  main: HTMLElement;
  name: HTMLElement;
  cost: HTMLElement;
  title: HTMLElement;
  status: HTMLElement;
  dot: HTMLElement;
  archive: HTMLButtonElement;
}

type AgentView = LocalAgentView | CompactAgentView;

interface ProjectView {
  el: HTMLElement;
  head: HTMLElement;
  close: HTMLButtonElement;
  toggle: HTMLButtonElement;
  name: HTMLElement;
  meta: HTMLElement;
  engines: HTMLElement;
  body: HTMLElement;
  empty: HTMLElement;
  more: HTMLButtonElement;
  list: HTMLElement;
  agentViews: Map<string, AgentView>;
  engineSig: string;
}

const REMOTE_STATE: Record<string, { kind: SideStatus; text: string }> = {
  starting: { kind: 'working', text: tr('iniciando') },
  working: { kind: 'working', text: tr('Rodando') },
  waiting: { kind: 'waiting', text: tr('aguardando') },
  idle: { kind: 'idle', text: tr('ocioso') },
  interrupted: { kind: 'offline', text: tr('interrompido') },
  failed: { kind: 'offline', text: tr('falhou') },
};

const AGENT_STATUS: Record<string, { kind: SideStatus; text: string }> = {
  working: { kind: 'working', text: tr('Rodando') },
  waiting: { kind: 'waiting', text: tr('Precisa de você') },
  shell: { kind: 'shell', text: tr('Esperando o shell') },
  idle: { kind: 'idle', text: tr('Ocioso') },
  done: { kind: 'idle', text: tr('Concluído') },
  offline: { kind: 'offline', text: tr('Saindo') },
};

function remoteState(task: FxTask): { kind: SideStatus; text: string } {
  return REMOTE_STATE[task.state] ?? { kind: 'idle', text: task.state };
}

function agentStatus(agent: AgentInfo): { kind: SideStatus; text: string } {
  return AGENT_STATUS[agent.status] ?? { kind: 'idle', text: statusLabel(agent.status) };
}

function isActiveStatus(kind: SideStatus): boolean {
  return kind === 'working' || kind === 'waiting' || kind === 'shell';
}

function providerOfTask(task: FxTask): Provider {
  return task.engine === 'codex' || task.provider === 'codex' ? 'codex'
    : task.engine === 'claude' || task.provider === 'claude' ? 'claude' : 'opencode';
}

function engineElement(engine: Engine): HTMLElement {
  return h('span', { class: `ui-office-engine is-${engine}`, text: engineLabel(engine) });
}

function statusSort(a: SideAgent, b: SideAgent): number {
  const rank = (agent: SideAgent) => (agent.statusKind === 'waiting' ? 0 : agent.statusKind === 'working' ? 1 : agent.statusKind === 'shell' ? 2 : agent.live ? 3 : 4);
  return rank(a) - rank(b) || b.lastAt - a.lastAt || a.name.localeCompare(b.name);
}

export class Sidebar implements UiComponent {
  readonly el: HTMLElement;
  private input: HTMLInputElement;
  private query = '';
  private filters: HTMLElement;
  private providerButtons = new Map<Provider, HTMLButtonElement>();
  private scroller: HTMLElement;
  private tree: HTMLElement;
  private pcViews = new Map<string, PcView>();
  private pcData: PcData[] = [];
  private openProjects: OfficeProject[] = [];
  private known: KnownAgent[] = [];
  private collapsed: Set<string>;
  private workers: FxWorker[] = [];
  private fxTasks = new Map<string, FxTask[]>();
  private fxLoaded = false;
  private fxBusy = false;
  private seeded = false;
  private expandedProjects = new Set<string>();
  private knownSig = '';
  private hiddenAgents = new Set<string>();
  /** Identidades dos agentes fixos (local:<sessionId>, local-id:<id>, fx:<workerId>:<taskId>). */
  private fixedKeys = new Set<string>();
  private localHistory: ProjectCandidate[] = [];
  private localHistoryAt = 0;
  private localHistoryLoading = false;
  /** Custo lido das mensagens do OpenCode: o snapshot pode ficar defasado durante o turno. */
  private costStates = new Map<string, CostState>();
  /** O servidor em execução já tem a rota leve /cost? (servidor antigo cai nas mensagens, sem repetir 404). */
  private costRouteAvailable: boolean | undefined;
  private lastSelKey = '';
  private dismissedLine: HTMLElement;
  private dismissedText: HTMLElement;

  constructor(private ctx: UiContext) {
    const storage = this.storage();
    this.openProjects = loadOpenProjects(storage);
    this.known = loadKnownAgents(storage);
    this.collapsed = loadCollapsedProjects(storage);
    // O cache local não pode ressuscitar sessões arquivadas no OpenCode (ex.: limpeza de pedidos_gestor).
    void loadArchivedSessions().then(() => {
      const before = this.known.length;
      this.known = this.known.filter((agent) => !isArchivedAgent(agent));
      if (this.known.length !== before) {
        this.knownSig = '';
        saveKnownAgents(storage, this.known);
      }
      this.syncKnown();
      this.ctx.invalidate();
    });

    this.input = h('input', {
      class: 'ui-search__input',
      type: 'search',
      attrs: { placeholder: tr('Buscar agente, projeto ou conta'), 'aria-label': tr('Buscar agente, projeto ou conta'), autocomplete: 'off', spellcheck: 'false' },
    });
    this.input.addEventListener('input', () => {
      this.query = this.input.value;
      this.ctx.invalidate();
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (this.input.value) {
          this.input.value = '';
          this.query = '';
          this.ctx.invalidate();
        } else {
          this.input.blur();
        }
      }
    });
    const searchIcon = h('span', { class: 'ui-search__icon', attrs: { 'aria-hidden': 'true' } });
    searchIcon.innerHTML = ICONS.search;
    const search = h('label', { class: 'ui-search' }, searchIcon, this.input, h('kbd', { class: 'ui-kbd', text: '/', title: tr('Atalho: /') }));

    this.filters = h('div', { class: 'ui-acc-filters', role: 'group', attrs: { 'aria-label': tr('Filtrar por conta') } });
    const providers: { id: Provider; short: string; name: string }[] = [
      { id: 'claude', short: 'C', name: 'Claude Code' },
      { id: 'codex', short: 'X', name: 'Codex' },
      { id: 'opencode', short: 'O', name: 'OpenCode' },
    ];
    for (const provider of providers) {
      const chip = h('span', { class: 'ui-acc-chip ui-acc-chip--sm', text: provider.short, attrs: { 'data-provider': provider.id } });
      const button = h('button', { class: 'ui-acc-filter', type: 'button', attrs: { 'aria-pressed': 'true' }, on: { click: () => this.toggleProvider(provider.id) } }, chip, h('span', { class: 'ui-acc-filter__name', text: provider.name }));
      this.providerButtons.set(provider.id, button);
      this.filters.append(button);
    }

    this.scroller = h('div', { class: 'ui-side__scroll' });
    this.tree = h('div', { class: 'ui-office', role: 'list', attrs: { 'aria-label': tr('Computadores, projetos e agentes') } });
    this.scroller.append(this.tree);

    this.dismissedText = h('span');
    this.dismissedLine = h(
      'p',
      { class: 'ui-side__dismissed', hidden: true },
      this.dismissedText,
      h('button', { class: 'ui-link-btn', type: 'button', text: tr('Trazer de volta'), on: { click: () => this.ctx.restoreDismissed() } }),
    );
    this.scroller.append(this.dismissedLine);

    const close = iconButton(ICONS.close, tr('Fechar painel lateral'), () => ctx.togglePanel('sidebar', false), 'ui-side__close');
    this.el = h(
      'aside',
      { class: 'ui-panel ui-sidebar', attrs: { 'aria-label': tr('Salas e agentes'), id: 'ui-sidebar' } },
      h('div', { class: 'ui-side__head' }, h('div', { class: 'ui-side__title' }, h('h2', { text: tr('Escritório') }), close), search, this.filters),
      this.scroller,
    );

    void this.refreshFx();
    window.setInterval(() => { if (!document.hidden) void this.refreshFx(); }, 15_000);
    window.addEventListener('fx:refresh', () => void this.refreshFx());
    window.addEventListener('storage', (event) => {
      if (event.key && !event.key.startsWith('fx:office:')) return;
      const storageNow = this.storage();
      this.openProjects = loadOpenProjects(storageNow);
      this.known = loadKnownAgents(storageNow);
      this.ctx.invalidate();
    });
  }

  private storage(): Storage | null {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- dados

  private async refreshFx(): Promise<void> {
    if (this.fxBusy) return;
    this.fxBusy = true;
    try {
      const res = await fetch('/api/fx-workers', { cache: 'no-store' });
      if (res.ok) {
        const state = (await res.json()) as { workers?: FxWorker[] };
        this.workers = state.workers ?? [];
      }
      const tasks = await Promise.all(this.workers.map(async (worker) => {
        try {
          const tasksRes = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/tasks`, { cache: 'no-store' });
          if (!tasksRes.ok) return [worker.id, [] as FxTask[]] as const;
          const body = (await tasksRes.json()) as { tasks?: FxTask[] };
          return [worker.id, body.tasks ?? []] as const;
        } catch {
          return [worker.id, [] as FxTask[]] as const;
        }
      }));
      this.fxTasks = new Map(tasks);
      setFxPresence(tasks.flatMap(([workerId, list]) => {
        const worker = this.workers.find((item) => item.id === workerId);
        if (worker?.status !== 'online') return [];
        return list.filter((task) => isPresentWorkerTask(task.state)).map((task) => ({
          workerId,
          workerName: worker?.name ?? workerId,
          taskId: task.id,
          agentName: taskAgentName(task, workerId),
          project: task.project,
          state: task.state,
        }));
      }));
      try {
        const fixedRes = await fetch('/api/fixed-agents', { cache: 'no-store' });
        if (fixedRes.ok) {
          const fixedBody = (await fixedRes.json()) as { agents?: Array<{ direct?: { kind?: string; sessionId?: string; agentId?: string; workerId?: string; taskId?: string } }> };
          const keys = new Set<string>();
          for (const fixed of fixedBody.agents ?? []) {
            const direct = fixed.direct;
            if (!direct) continue;
            if (direct.kind === 'local-opencode') {
              if (direct.sessionId) keys.add(`local:${direct.sessionId}`);
              if (direct.agentId) keys.add(`local-id:${direct.agentId}`);
            } else if (direct.kind === 'fx' && direct.workerId && direct.taskId) {
              keys.add(`fx:${direct.workerId}:${direct.taskId}`);
            }
          }
          this.fixedKeys = keys;
        }
      } catch { /* sem agentes fixos: mantém a última leitura */ }
    } catch {
      // Sem gateway agora: mantém a última leitura visível.
    } finally {
      this.fxLoaded = true;
      this.fxBusy = false;
      this.ctx.invalidate();
    }
  }

  /** Agente fixo aparece sempre no topo do seu projeto, antes da ordem por status. */
  private isFixedSideAgent(agent: SideAgent): boolean {
    if (agent.pc === 'local') {
      return (!!agent.sessionId && this.fixedKeys.has(`local:${agent.sessionId}`)) || this.fixedKeys.has(`local-id:${agent.id}`);
    }
    return !!agent.taskId && this.fixedKeys.has(`fx:${agent.pc}:${agent.taskId}`);
  }

  private sortSideAgents(a: SideAgent, b: SideAgent): number {
    const fixedA = this.isFixedSideAgent(a) ? 0 : 1;
    const fixedB = this.isFixedSideAgent(b) ? 0 : 1;
    return fixedA - fixedB || statusSort(a, b);
  }

  /** Primeira carga depois desta versão: mantém os últimos projetos usados, alguns por PC, uma única vez. */
  private ensureSeeded(): void {
    if (this.seeded) return;
    const storage = this.storage();
    if (openProjectsInitialized(storage)) {
      this.seeded = true;
      return;
    }
    const snap = this.ctx.store.snapshot;
    if (!snap || !this.fxLoaded) return;
    const candidates: Array<{ pc: string; path: string; name: string; lastAt: number; active: boolean }> = [];
    for (const agent of snap.agents) {
      if (agent.kind !== 'main' || this.ctx.dismissed.has(agent.id)) continue;
      const status = agentStatus(agent).kind;
      candidates.push({
        pc: 'local',
        path: agent.roomId,
        name: snap.rooms.find((room) => room.id === agent.roomId)?.name ?? projectFolderName(agent.roomId),
        lastAt: agent.lastEventAt || agent.startedAt,
        active: isActiveStatus(status),
      });
    }
    for (const [workerId, tasks] of this.fxTasks) {
      for (const task of tasks) {
        const state = remoteState(task).kind;
        candidates.push({
          pc: workerId,
          path: task.project,
          name: projectDisplayName(workerId, task.project),
          lastAt: task.updatedAt ?? 0,
          active: isActiveStatus(state),
        });
      }
    }
    this.openProjects = seedOpenProjects(candidates, 2);
    saveOpenProjects(storage, this.openProjects);
    this.seeded = true;
  }

  /** Mantém o último estado de cada agente (nome, motor, custo, título) para não sumir ao ficar ocioso/fechar. */
  private syncKnown(): void {
    const snap = this.ctx.store.snapshot;
    if (!snap) return;
    const inputs = [];
    for (const agent of snap.agents) {
      if (agent.kind !== 'main' || this.ctx.dismissed.has(agent.id) || this.hiddenAgents.has(agent.id)) continue;
      if (isArchivedAgent({ sessionId: agent.sessionId, id: agent.id })) continue;
      const cost = this.costOf(agent);
      inputs.push({
        id: agent.id,
        pc: 'local',
        project: agent.roomId,
        name: agent.name,
        provider: agent.provider ?? 'claude',
        lastSeen: agent.lastEventAt || agent.startedAt,
        ...(agent.title ? { title: agent.title } : {}),
        sessionId: agent.sessionId,
        status: agent.status,
        ...(typeof cost === 'number' && Number.isFinite(cost) ? { costUSD: cost } : {}),
      });
    }
    for (const [workerId, tasks] of this.fxTasks) {
      for (const task of tasks) {
        // Sem isto, o cache de conhecidos recolocava na lista quem acabou de ser arquivado (a tarefa ainda estava no cache local).
        if (this.hiddenAgents.has(task.id)) continue;
        if (isArchivedAgent({ sessionId: task.sessionId, id: task.id })) continue;
        inputs.push({
          id: task.id,
          pc: workerId,
          project: task.project,
          name: taskAgentName(task, workerId),
          provider: providerOfTask(task),
          lastSeen: task.updatedAt ?? Date.now(),
          title: task.title,
          ...(task.sessionId ? { sessionId: task.sessionId } : {}),
          taskId: task.id,
          status: task.state,
          ...(typeof task.cost === 'number' && Number.isFinite(task.cost) ? { costUSD: task.cost } : {}),
        });
      }
    }
    const cleanKnown = this.known.filter((agent) => !isArchivedAgent(agent));
    const next = rememberAgents(cleanKnown, inputs);
    const sig = next.map((agent) => `${agent.pc}|${agent.project}|${agent.id}|${agent.lastSeen}|${agent.status ?? ''}|${agent.costUSD ?? ''}|${agent.title ?? ''}`).join('\n');
    if (sig !== this.knownSig) {
      this.known = next;
      this.knownSig = sig;
      saveKnownAgents(this.storage(), next);
    }
    // Um agente que voltou a existir não fica escondido por um arquivamento antigo.
    const liveIds = new Set([...snap.agents.map((agent) => agent.id), ...[...this.fxTasks.values()].flatMap((tasks) => tasks.map((task) => task.id))]);
    for (const id of [...this.hiddenAgents]) if (!liveIds.has(id)) this.hiddenAgents.delete(id);
  }

  /**
   * Custo do agente local: usa o maior entre o snapshot e a soma das mensagens do OpenCode.
   * O snapshot só atualiza o custo em alguns momentos; durante um turno ele fica atrás do valor real.
   */
  private costOf(agent: AgentInfo): number | undefined {
    const stats = typeof agent.stats.costUSD === 'number' && Number.isFinite(agent.stats.costUSD) ? agent.stats.costUSD : undefined;
    const live = this.costStates.get(agent.sessionId)?.sum;
    if (stats === undefined && (live === undefined || live <= 0)) return undefined;
    return Math.max(stats ?? 0, live ?? 0);
  }

  private refreshCosts(): void {
    const now = Date.now();
    const selected = this.ctx.selection();
    for (const pc of this.pcData) {
      for (const project of pc.projects) {
        for (const agent of project.agents) {
          const local = agent.local;
          if (!local || local.provider !== 'opencode' || !local.sessionId) continue;
          const state = this.costStates.get(local.sessionId) ?? { ids: new Set<string>(), sum: 0, fetchedAt: 0, lastSeen: 0, busy: false };
          this.costStates.set(local.sessionId, state);
          if (state.busy) continue;
          const active = agent.live && isActiveStatus(agent.statusKind);
          const chosen = selected?.type === 'agent' && selected.id === local.id;
          const recent = local.lastEventAt > now - 2 * 60_000;
          if (!active && !chosen && !recent) continue;
          const due = state.fetchedAt === 0 || (active || chosen ? now - state.fetchedAt >= 10_000 : local.lastEventAt > state.lastSeen);
          if (!due) continue;
          state.busy = true;
          state.lastSeen = local.lastEventAt;
          void this.fetchCostMessages(local.sessionId, state);
        }
      }
    }
  }

  private async fetchCostMessages(sessionId: string, state: CostState): Promise<void> {
    try {
      // Caminho exato (servidor novo): custo acumulado que o OpenCode informa para a sessão.
      if (this.costRouteAvailable === undefined) {
        try {
          const health = await fetch('/api/health', { cache: 'no-store' });
          const body = (await health.json().catch(() => ({}))) as { features?: { opencodeCost?: boolean } };
          this.costRouteAvailable = body.features?.opencodeCost === true;
        } catch {
          this.costRouteAvailable = false;
        }
      }
      if (this.costRouteAvailable) {
        const costRes = await fetch(`/api/opencode/sessions/${encodeURIComponent(sessionId)}/cost`, { cache: 'no-store' });
        if (costRes.ok) {
          const body = (await costRes.json().catch(() => ({}))) as { cost?: number };
          if (typeof body.cost === 'number' && Number.isFinite(body.cost)) {
            state.sum = Math.max(0, body.cost);
            state.fetchedAt = Date.now();
            this.ctx.invalidate();
            return;
          }
        } else if (costRes.status === 404) {
          this.costRouteAvailable = false;
        }
      }
      // Servidor antigo: soma o custo das mensagens (limite de 200 no primeiro carregamento; depois, só as novas).
      const limit = state.ids.size ? 60 : 200;
      const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(sessionId)}/messages?limit=${limit}`, { cache: 'no-store' });
      if (!res.ok) return;
      const body = (await res.json().catch(() => ({}))) as { messages?: Array<{ id?: string; cost?: number }> };
      for (const message of body.messages ?? []) {
        if (!message.id || typeof message.cost !== 'number' || !Number.isFinite(message.cost)) continue;
        if (state.ids.has(message.id)) continue;
        state.ids.add(message.id);
        state.sum += Math.max(0, message.cost);
      }
      state.fetchedAt = Date.now();
      this.ctx.invalidate();
    } catch {
      // Sem as mensagens (servidor antigo/offline): fica o custo do snapshot.
    } finally {
      state.busy = false;
    }
  }

  private buildData(): PcData[] {
    const snap = this.ctx.store.snapshot;
    const now = this.ctx.now();
    const hidden = new Set(this.ctx.prefs.hiddenAccounts);
    const providerHidden = (provider: Provider) => hidden.has(`__provider:${provider}`);
    const accountHidden = (account: string) => hidden.has(account);
    const openKeys = new Set(this.openProjects.map((project) => projectKey(project.pc, project.path)));
    const localSubs = new Map<string, AgentInfo[]>();
    const mains: AgentInfo[] = [];
    for (const agent of snap?.agents ?? []) {
      if (agent.kind === 'sub' && agent.parentId) {
        const list = localSubs.get(agent.parentId) ?? [];
        list.push(agent);
        localSubs.set(agent.parentId, list);
      } else if (agent.kind === 'main') mains.push(agent);
    }

    const pcData: PcData[] = [];
    // NOTEBOOK
    const localProjects = this.projectsForPc('local');
    const localAgentsByProject = new Map<string, AgentInfo[]>();
    for (const agent of mains) {
      if (this.ctx.dismissed.has(agent.id) || this.hiddenAgents.has(agent.id)) continue;
      const list = localAgentsByProject.get(agent.roomId) ?? [];
      list.push(agent);
      localAgentsByProject.set(agent.roomId, list);
    }
    const local: PcData = {
      id: 'local',
      name: pcDisplayName(undefined, 'NOTEBOOK'),
      online: true,
      projects: [],
      hiddenActive: [],
    };
    for (const project of localProjects) {
      const rawLive = localAgentsByProject.get(project.path) ?? [];
      const rawIds = new Set(rawLive.map((agent) => agent.id));
      const live = rawLive
        .filter((agent) => !providerHidden(agent.provider ?? 'claude') && !accountHidden(agent.account))
        .map((agent): SideAgent => this.localSideAgent(agent, localSubs.get(agent.id) ?? [], now));
      const recent = knownAgentsFor(this.known, 'local', project.path)
        .filter((agent) => !rawIds.has(agent.id) && !providerHidden(agent.provider) && !this.ctx.dismissed.has(agent.id) && !this.hiddenAgents.has(agent.id))
        .map((agent): SideAgent => this.knownSideAgent(agent));
      const agents = [...live, ...recent].sort((a, b) => this.sortSideAgents(a, b));
      const shown = snap?.rooms.find((room) => room.id === project.path);
      local.projects.push(this.projectData(shown ? { ...project, name: shown.name } : project, agents, now));
    }
    for (const [path, agents] of localAgentsByProject) {
      if (openKeys.has(projectKey('local', path))) continue;
      const active = agents.filter((agent) => isActiveStatus(agentStatus(agent).kind) && !providerHidden(agent.provider ?? 'claude') && !accountHidden(agent.account));
      if (!active.length) continue;
      local.hiddenActive.push({
        key: projectKey('local', path),
        pc: 'local',
        path,
        name: snap?.rooms.find((room) => room.id === path)?.name ?? projectFolderName(path),
        agents: active.map((agent) => this.localSideAgent(agent, localSubs.get(agent.id) ?? [], now)),
        engines: enginesOf(active.map((agent) => agent.provider)),
        activeCount: active.length,
        costUSD: totalCost(active.map((agent) => ({ costUSD: agent.stats.costUSD }))),
        lastAt: Math.max(0, ...active.map((agent) => agent.lastEventAt || agent.startedAt)),
      });
    }
    pcData.push(local);

    // PCs remotos
    for (const worker of this.workers) {
      const online = worker.status === 'online';
      const pc: PcData = {
        id: worker.id,
        name: pcDisplayName(worker.id, worker.name),
        online,
        worker,
        projects: [],
        hiddenActive: [],
      };
      const tasks = this.fxTasks.get(worker.id) ?? [];
      const tasksByProject = new Map<string, FxTask[]>();
      for (const task of tasks) {
        if (this.hiddenAgents.has(task.id)) continue;
        const list = tasksByProject.get(task.project) ?? [];
        list.push(task);
        tasksByProject.set(task.project, list);
      }
      for (const project of this.projectsForPc(worker.id)) {
        const rawLive = tasksByProject.get(project.path) ?? [];
        const rawIds = new Set(rawLive.map((task) => task.id));
        const live = rawLive
          .filter((task) => !providerHidden(providerOfTask(task)))
          .map((task): SideAgent => this.remoteSideAgent(task, worker.id));
        const recent = knownAgentsFor(this.known, worker.id, project.path)
          .filter((agent) => !rawIds.has(agent.id) && !providerHidden(agent.provider) && !this.hiddenAgents.has(agent.id))
          .map((agent): SideAgent => this.knownSideAgent(agent));
        pc.projects.push(this.projectData(project, [...live, ...recent].sort((a, b) => this.sortSideAgents(a, b)), now));
      }
      for (const [path, list] of tasksByProject) {
        if (openKeys.has(projectKey(worker.id, path))) continue;
        const active = list.filter((task) => isActiveStatus(remoteState(task).kind) && !providerHidden(providerOfTask(task)));
        if (!active.length) continue;
        pc.hiddenActive.push({
          key: projectKey(worker.id, path),
          pc: worker.id,
          path,
          name: projectDisplayName(worker.id, path),
          agents: active.map((task) => this.remoteSideAgent(task, worker.id)),
          engines: enginesOf(active.map(providerOfTask)),
          activeCount: active.length,
          costUSD: totalCost(active.map((task) => ({ costUSD: task.cost }))),
          lastAt: Math.max(0, ...active.map((task) => task.updatedAt ?? 0)),
        });
      }
      pcData.push(pc);
    }
    return pcData;
  }

  private projectsForPc(pc: string): OfficeProject[] {
    return this.openProjects.filter((project) => project.pc === pc).sort((a, b) => a.openedAt - b.openedAt);
  }

  private projectData(project: OfficeProject, agents: SideAgent[], _now: number): ProjectData {
    const activeCount = agents.filter((agent) => agent.live && isActiveStatus(agent.statusKind)).length;
    const nameCount = new Map<string, number>();
    for (const agent of agents) nameCount.set(agent.name, (nameCount.get(agent.name) ?? 0) + 1);
    const seen = new Map<string, number>();
    const labeled = agents.map((agent): SideAgent => {
      const total = nameCount.get(agent.name) ?? 0;
      if (total <= 1) return agent;
      const index = (seen.get(agent.name) ?? 0) + 1;
      seen.set(agent.name, index);
      const name = `${agent.name} #${index}`;
      return { ...agent, name, ...(agent.local ? { local: { ...agent.local, name } } : {}) };
    });
    return {
      key: projectKey(project.pc, project.path),
      pc: project.pc,
      path: project.path,
      name: project.name || projectFolderName(project.path),
      agents: labeled,
      engines: enginesOf(agents.map((agent) => agent.provider)),
      activeCount,
      costUSD: totalCost(agents),
      lastAt: Math.max(0, ...agents.map((agent) => agent.lastAt)),
    };
  }

  private localSideAgent(agent: AgentInfo, subs: AgentInfo[], _now: number): SideAgent {
    const background = localAgentBackgroundRunning(agent, this.ctx.store.snapshot?.agents ?? []);
    const status = background ? { kind: 'working' as const, text: tr('Rodando') } : agentStatus(agent);
    const router = this.ctx.terminals;
    const canTerminal = !!router?.available && agent.status !== 'offline';
    const canArchive = !background && (agent.status === 'idle' || agent.status === 'done' || agent.status === 'offline');
    const cost = this.costOf(agent);
    // A linha usa AgentInfo.stats.costUSD; injeta o valor atualizado lido das mensagens, quando houver.
    const shown = cost !== undefined && cost !== agent.stats.costUSD ? { ...agent, stats: { ...agent.stats, costUSD: cost } } : agent;
    return {
      key: `live:${agent.id}`,
      id: agent.id,
      pc: 'local',
      name: agent.name,
      provider: agent.provider ?? 'claude',
      statusKind: status.kind,
      statusText: status.text,
      ...(agent.title ? { title: agent.title } : {}),
      ...(agent.activity ? { activity: agent.activity.text } : {}),
      lastAt: agent.lastEventAt || agent.startedAt,
      live: true,
      canArchive,
      canTerminal,
      ...(cost !== undefined ? { costUSD: cost } : {}),
      sessionId: agent.sessionId,
      local: shown,
      subs: subs.filter((sub) => !this.ctx.dismissed.has(sub.id) && !this.hiddenAgents.has(sub.id)),
    };
  }

  private remoteSideAgent(task: FxTask, workerId: string): SideAgent {
    const background = workerTaskBackgroundRunning(task);
    const state = background ? { kind: 'working' as const, text: tr('Rodando') } : remoteState(task);
    return {
      key: `task:${task.id}`,
      id: task.id,
      pc: workerId,
      name: taskAgentName(task, workerId),
      provider: providerOfTask(task),
      statusKind: state.kind,
      statusText: state.text,
      title: task.title,
      lastAt: task.updatedAt ?? 0,
      live: true,
      canArchive: !background && !['starting', 'working', 'waiting'].includes(task.state),
      canTerminal: false,
      ...(typeof task.cost === 'number' && Number.isFinite(task.cost) ? { costUSD: task.cost } : {}),
      ...(task.sessionId ? { sessionId: task.sessionId } : {}),
      taskId: task.id,
      task,
    };
  }

  private knownSideAgent(agent: KnownAgent): SideAgent {
    const remote = REMOTE_STATE[agent.status ?? ''] ?? AGENT_STATUS[agent.status ?? ''] ?? { kind: 'recent', text: tr('Recente') };
    return {
      key: `known:${agent.id}`,
      id: agent.id,
      pc: agent.pc,
      name: agent.name,
      provider: agent.provider,
      statusKind: 'recent',
      statusText: remote.text,
      ...(agent.title ? { title: agent.title } : {}),
      lastAt: agent.lastSeen,
      live: false,
      canArchive: true,
      canTerminal: false,
      ...(agent.costUSD !== undefined ? { costUSD: agent.costUSD } : {}),
      ...(agent.sessionId ? { sessionId: agent.sessionId } : {}),
      ...(agent.taskId ? { taskId: agent.taskId } : {}),
      known: agent,
    };
  }

  // ---------------------------------------------------------------- ações

  private openProject(pc: string, path: string, name: string): void {
    this.openProjects = addOpenProject(this.openProjects, { pc, path, name });
    saveOpenProjects(this.storage(), this.openProjects);
    rememberWorkerProject(pc, path);
    this.ctx.invalidate();
  }

  private closeProject(pc: string, path: string): void {
    this.openProjects = removeOpenProject(this.openProjects, pc, path);
    saveOpenProjects(this.storage(), this.openProjects);
    this.ctx.announce(tr('Projeto fechado. Os agentes continuam rodando.'));
    this.ctx.invalidate();
  }

  private toggleCollapsed(key: string): void {
    if (this.collapsed.has(key)) this.collapsed.delete(key);
    else this.collapsed.add(key);
    saveCollapsedProjects(this.storage(), this.collapsed);
    this.ctx.invalidate();
  }

  private toggleExpanded(key: string): void {
    if (this.expandedProjects.has(key)) this.expandedProjects.delete(key);
    else this.expandedProjects.add(key);
    this.ctx.invalidate();
  }

  /** Renomeia o título da tarefa do agente (local: override no servidor; Worker: título persistido). */
  private async editAgentTitle(agent: SideAgent): Promise<void> {
    const local = agent.pc === 'local';
    const current = agent.title ?? '';
    const next = window.prompt(
      local
        ? tr('Nome da tarefa (1 a 120 caracteres; deixe vazio para restaurar o original)')
        : tr('Nome da tarefa (1 a 120 caracteres)'),
      current,
    );
    if (next === null) return;
    if (!local && !next.trim()) return;
    try {
      if (local) {
        const id = agent.local?.id ?? agent.id;
        const res = await fetch(`/api/agents/${encodeURIComponent(id)}/title`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: next, ...(agent.sessionId ? { sessionId: agent.sessionId } : {}) }),
        });
        const body = (await res.json().catch(() => ({}))) as { title?: string; effectiveTitle?: string; error?: string };
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        const effective = body.title ?? body.effectiveTitle ?? next.trim();
        if (agent.local) {
          if (effective) agent.local.title = effective;
          else delete agent.local.title;
        }
        this.ctx.announce(tr('Tarefa renomeada para “{0}”.', [effective || tr('título original')]));
        this.ctx.invalidate();
      } else {
        const workerId = agent.pc;
        const taskId = agent.taskId ?? agent.task?.id ?? agent.known?.taskId ?? agent.id;
        const res = await fetch(`/api/fx-workers/${encodeURIComponent(workerId)}/tasks/${encodeURIComponent(taskId)}/title`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: next.trim() }),
        });
        const body = (await res.json().catch(() => ({}))) as { title?: string; error?: string };
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        const clean = body.title ?? next.trim();
        if (agent.task) agent.task.title = clean;
        if (agent.known) agent.known.title = clean;
        this.ctx.announce(tr('Tarefa renomeada para “{0}”.', [clean]));
        await this.refreshFx();
        this.ctx.invalidate();
      }
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível renomear a tarefa.'));
    }
  }

  private async archiveAgent(agent: SideAgent): Promise<void> {
    if (!agent.canArchive) return;
    const pc = agent.pc;
    if (!agent.live) {
      const known = agent.known;
      if (known) {
        this.known = removeKnownAgent(this.known, known.pc, known.project, known.id);
        saveKnownAgents(this.storage(), this.known);
      }
      this.ctx.invalidate();
      return;
    }
    if (!window.confirm(tr('Arquivar {0}? O histórico continua.', [agent.name]))) return;
    try {
      if (agent.task) {
        const res = await fetch(`/api/fx-workers/${encodeURIComponent(pc)}/tasks/${encodeURIComponent(agent.id)}/archive`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
        this.hiddenAgents.add(agent.id);
        const known = this.known.find((item) => item.id === agent.id && item.pc === pc);
        if (known) this.known = removeKnownAgent(this.known, known.pc, known.project, known.id);
        await this.refreshFx();
      } else if (agent.local?.provider === 'opencode' && agent.sessionId) {
        const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId)}/archive`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
        markSessionArchived(agent.sessionId);
        this.hiddenAgents.add(agent.id);
        const known = this.known.find((item) => item.id === agent.id && item.pc === 'local');
        if (known) this.known = removeKnownAgent(this.known, known.pc, known.project, known.id);
      } else if (agent.local) {
        // Codex/Claude local não expõem arquivamento de histórico: some da lista até a sessão fazer algo novo.
        this.ctx.dismissAgent(agent.id);
        this.hiddenAgents.add(agent.id);
        const known = this.known.find((item) => item.id === agent.id && item.pc === 'local');
        if (known) this.known = removeKnownAgent(this.known, known.pc, known.project, known.id);
      }
      saveKnownAgents(this.storage(), this.known);
      this.ctx.announce(tr('Agente {0} arquivado.', [agent.name]));
      this.ctx.invalidate();
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível arquivar o agente.'));
    }
  }

  private pick(id: string): void {
    this.ctx.select({ type: 'agent', id }, { focus: true });
    window.dispatchEvent(new CustomEvent('hub:open-agent', { detail: { agentId: id } }));
    const terminal = this.ctx.terminals;
    if (terminal && terminal.openAgentId !== null && terminal.openAgentId !== id && this.ctx.agent(id)) terminal.open(id);
    if (this.ctx.isNarrow()) this.ctx.togglePanel('sidebar', false);
  }

  private openTask(workerId: string, taskId: string): void {
    window.dispatchEvent(new CustomEvent('hub:open-task', { detail: { workerId, taskId } }));
    if (this.ctx.isNarrow()) this.ctx.togglePanel('sidebar', false);
  }

  private selectProject(project: ProjectData): void {
    if (project.pc === 'local') {
      this.ctx.select({ type: 'room', id: project.path }, { focus: true });
      return;
    }
    const first = this.fxTasks.get(project.pc)?.find((task) => task.project === project.path);
    if (first) this.openTask(project.pc, first.id);
  }

  // ---------------------------------------------------------------- busca de projeto

  private async loadProjectCandidates(pc: string): Promise<ProjectCandidate[]> {
    const list: ProjectCandidate[] = [];
    const snap = this.ctx.store.snapshot;
    const byProject = new Map<string, { lastAt: number; active: number }>();
    if (pc === 'local') {
      for (const agent of snap?.agents ?? []) {
        if (agent.kind !== 'main' || this.ctx.dismissed.has(agent.id)) continue;
        const current = byProject.get(agent.roomId) ?? { lastAt: 0, active: 0 };
        current.lastAt = Math.max(current.lastAt, agent.lastEventAt || agent.startedAt);
        if (isActiveStatus(agentStatus(agent).kind)) current.active++;
        byProject.set(agent.roomId, current);
      }
      for (const room of snap?.rooms ?? []) {
        const stats = byProject.get(room.id);
        list.push({ pc, path: room.path, name: room.name, lastAt: stats?.lastAt ?? room.createdAt, activeCount: stats?.active ?? 0, source: 'sessão' });
      }
      if (Date.now() - this.localHistoryAt > 60_000 && !this.localHistoryLoading) void this.loadLocalHistory();
      list.push(...this.localHistory);
      for (const project of loadWorkerProjects('local')) {
        list.push({ pc, path: project.path, name: projectFolderName(project.path), lastAt: project.touched, source: 'pasta' });
      }
    } else {
      const tasks = this.fxTasks.get(pc) ?? [];
      const seen = new Set<string>();
      for (const task of tasks) {
        const key = projectKey(pc, task.project);
        if (seen.has(key)) continue;
        seen.add(key);
        const activeCount = tasks.filter((item) => item.project === task.project && isActiveStatus(remoteState(item).kind)).length;
        list.push({ pc, path: task.project, name: projectDisplayName(pc, task.project), lastAt: task.updatedAt ?? 0, activeCount, source: 'worker' });
      }
      for (const project of loadWorkerProjects(pc)) {
        list.push({ pc, path: project.path, name: projectFolderName(project.path), lastAt: project.touched, source: 'pasta' });
      }
    }
    for (const project of this.openProjects.filter((item) => item.pc === pc)) {
      list.push({ pc, path: project.path, name: project.name, lastAt: 0, source: 'aberto' });
    }
    for (const agent of this.known.filter((item) => item.pc === pc)) {
      list.push({ pc, path: agent.project, name: projectDisplayName(pc, agent.project), lastAt: agent.lastSeen, source: 'worker' });
    }
    return mergeProjectCandidates(list);
  }

  private async loadLocalHistory(): Promise<void> {
    this.localHistoryLoading = true;
    try {
      const [sessionsRes, foldersRes] = await Promise.all([
        fetch('/api/sessions/recent', { cache: 'no-store' }).catch(() => null),
        fetch('/api/spawn/folders', { cache: 'no-store' }).catch(() => null),
      ]);
      const list: ProjectCandidate[] = [];
      if (sessionsRes?.ok) {
        const body = await sessionsRes.json();
        const sessions = parseRecentSessions(body) as RecentSession[];
        for (const session of sessions) {
          if (!session.project) continue;
          list.push({ pc: 'local', path: session.project, name: session.title?.trim() || folderName(session.project), lastAt: session.lastAt, source: 'sessão' });
        }
      }
      if (foldersRes?.ok) {
        const body = (await foldersRes.json()) as { folders?: Array<{ path?: unknown; name?: unknown; lastAt?: unknown; sessions?: unknown }> };
        for (const folder of body.folders ?? []) {
          if (typeof folder.path !== 'string') continue;
          list.push({
            pc: 'local',
            path: folder.path,
            name: typeof folder.name === 'string' ? folder.name : projectFolderName(folder.path),
            lastAt: typeof folder.lastAt === 'number' ? folder.lastAt : 0,
            sessions: typeof folder.sessions === 'number' ? folder.sessions : 0,
            source: 'pasta',
          });
        }
      }
      this.localHistory = mergeProjectCandidates(list);
      this.localHistoryAt = Date.now();
    } catch {
      // Sem histórico local: a busca continua com salas, projetos abertos e pastas escolhidas.
    } finally {
      this.localHistoryLoading = false;
      this.ctx.invalidate();
    }
  }

  private toggleSearch(pcId: string): void {
    const view = this.pcViews.get(pcId);
    if (!view) return;
    if (view.search.open) {
      this.closeSearch(view);
      return;
    }
    view.search.open = true;
    view.search.el.hidden = false;
    view.searchBtn.classList.add('is-on');
    setAttr(view.searchBtn, 'aria-expanded', 'true');
    view.search.input.focus();
    void this.refreshSearch(pcId);
  }

  private closeSearch(view: PcView): void {
    view.search.open = false;
    view.search.el.hidden = true;
    view.searchBtn.classList.remove('is-on');
    setAttr(view.searchBtn, 'aria-expanded', 'false');
  }

  private async refreshSearch(pcId: string): Promise<void> {
    const view = this.pcViews.get(pcId);
    if (!view || !view.search.open) return;
    const request = ++view.search.request;
    view.search.loading = true;
    this.renderSearchResults(pcId);
    const candidates = await this.loadProjectCandidates(pcId);
    if (request !== view.search.request) return;
    view.search.candidates = candidates;
    view.search.loadedAt = Date.now();
    view.search.loading = false;
    this.renderSearchResults(pcId);
  }

  private renderSearchResults(pcId: string): void {
    const view = this.pcViews.get(pcId);
    if (!view) return;
    const search = view.search;
    const query = search.input.value;
    if (search.loading) {
      search.results.replaceChildren(h('p', { class: 'ui-office-search__empty', text: tr('Carregando projetos…') }));
      return;
    }
    const filtered = filterProjectCandidates(search.candidates, query, 40).sort((a, b) => {
      if (!query.trim()) {
        const active = (b.activeCount ?? 0) - (a.activeCount ?? 0);
        if (active) return active;
      }
      return b.lastAt - a.lastAt;
    });
    if (!filtered.length) {
      search.results.replaceChildren(h('p', { class: 'ui-office-search__empty', text: tr('Nenhum projeto encontrado.') }));
      return;
    }
    const rows = filtered.map((candidate) => {
      const open = isProjectOpen(this.openProjects, candidate.pc, candidate.path);
      const active = candidate.activeCount ?? 0;
      const meta = [
        active ? tr('{0} ativo(s) agora', [active]) : '',
        candidate.sessions ? tr('{0} sessão(ões)', [candidate.sessions]) : '',
        candidate.lastAt ? relativeTime(candidate.lastAt, this.ctx.now()) : '',
      ].filter(Boolean).join(' · ');
      const button = h('button', {
        class: `ui-office-search__item${open ? ' is-open' : ''}`,
        type: 'button',
        title: candidate.path,
        attrs: { 'aria-label': open ? tr('Projeto aberto: {0}', [candidate.name]) : tr('Abrir projeto {0}', [candidate.name]) },
        on: {
          click: () => {
            if (open) {
              this.selectProjectByKey(candidate.pc, candidate.path);
            } else {
              this.openProject(candidate.pc, candidate.path, candidate.name);
              this.closeSearch(view);
            }
          },
        },
      },
        h('span', { class: 'ui-office-search__mark', text: open ? '✓' : '+' }),
        h('span', { class: 'ui-office-search__copy' },
          h('strong', { text: candidate.name }),
          h('small', { text: shortPath(candidate.path) }),
          meta ? h('em', { text: meta }) : null),
        active ? h('span', { class: 'ui-office-search__active', text: tr('ATIVO') }) : null,
        open ? h('span', { class: 'ui-office-search__open', text: tr('Aberto') }) : null,
      );
      return button;
    });
    search.results.replaceChildren(...rows);
  }

  private selectProjectByKey(pc: string, path: string): void {
    const view = this.pcViews.get(pc);
    const key = projectKey(pc, path);
    const project = view?.projects.get(key);
    if (project) {
      project.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      project.el.classList.add('is-highlight');
      window.setTimeout(() => project.el.classList.remove('is-highlight'), 1_500);
    }
  }

  // ---------------------------------------------------------------- pasta

  private openFolderPicker(pcId: string): void {
    const pcName = this.pcViews.get(pcId)?.name.textContent ?? pcId;
    const history: string[] = [];
    let current = '';
    const title = h('h3', { text: tr('Escolher pasta em {0}', [pcName]) });
    const pathLabel = h('code', { class: 'ui-office-folder__path', text: tr('Computadores disponíveis') });
    const list = h('div', { class: 'ui-office-folder__list' });
    const error = h('p', { class: 'ui-office-folder__error', hidden: true });
    const back = h('button', { class: 'ui-office-folder__btn', type: 'button', text: tr('Voltar'), on: { click: () => void goBack() } });
    const choose = h('button', { class: 'ui-office-folder__btn is-primary', type: 'button', text: tr('Escolher esta pasta'), on: { click: () => pick(current) } });
    const close = h('button', { class: 'ui-office-folder__btn', type: 'button', text: tr('Fechar'), on: { click: () => closePicker() } });
    const backdrop = h('div', { class: 'ui-office-folder__backdrop' });
    const card = h('section', { class: 'ui-office-folder', role: 'dialog', attrs: { 'aria-modal': 'true', 'aria-label': tr('Escolher pasta em {0}', [pcName]) } },
      h('header', {}, title, h('button', { class: 'ui-office-folder__x', type: 'button', text: '×', attrs: { 'aria-label': tr('Fechar') }, on: { click: () => closePicker() } })),
      pathLabel, error, list, h('footer', {}, back, choose, close));
    backdrop.append(card);
    this.ctx.root.append(backdrop);

    const closePicker = (): void => {
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closePicker();
      }
    };
    document.addEventListener('keydown', onKey);
    backdrop.addEventListener('click', (event) => { if (event.target === backdrop) closePicker(); });

    const pick = (path: string): void => {
      if (!path) return;
      this.openProject(pcId, path, projectFolderName(path));
      closePicker();
    };
    const goBack = async (): Promise<void> => {
      const previous = history.pop();
      await load(previous ?? '', false);
    };

    const load = async (path: string, push = true): Promise<void> => {
      error.hidden = true;
      list.replaceChildren(h('p', { class: 'ui-office-folder__empty', text: tr('Carregando pastas…') }));
      try {
        const response = pcId === 'local'
          ? await fetch(`/api/local/browse?path=${encodeURIComponent(path || '@roots')}`, { cache: 'no-store' })
          : await fetch(`/api/fx-workers/${encodeURIComponent(pcId)}/browse`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: path || '@roots' }) });
        const body = (await response.json().catch(() => ({}))) as { path?: string; entries?: BrowseEntry[]; error?: string };
        if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
        if (push && path) history.push(current);
        current = typeof body.path === 'string' ? body.path : path;
        pathLabel.textContent = current || tr('Computadores disponíveis');
        choose.disabled = !current;
        back.disabled = !history.length;
        const entries = (body.entries ?? []).filter((entry) => entry.path && entry.directory !== false);
        if (!entries.length) {
          list.replaceChildren(h('p', { class: 'ui-office-folder__empty', text: tr('Nenhuma subpasta aqui.') }));
        } else {
          list.replaceChildren(...entries.map((entry) => h('button', {
            class: 'ui-office-folder__item', type: 'button', title: entry.path,
            on: { click: () => void load(entry.path) },
          }, h('span', { text: '📁' }), h('span', {}, h('strong', { text: entry.name }), h('small', { text: shortPath(entry.path) })))),
          );
        }
      } catch (cause) {
        list.replaceChildren();
        error.hidden = false;
        error.textContent = cause instanceof Error ? cause.message : tr('Não foi possível carregar as pastas.');
      }
    };
    void load('', false);
  }

  // ---------------------------------------------------------------- render

  render(): void {
    const snap = this.ctx.store.snapshot;
    this.ensureSeeded();
    this.syncKnown();
    this.pcData = this.buildData();
    this.refreshCosts();

    const q = normalizeSearch(this.query).trim();
    const hidden = new Set(this.ctx.prefs.hiddenAccounts);
    const hasClaude = !snap || snap.meta.sources.some((source) => (source.provider ?? 'claude') === 'claude');
    for (const [provider, button] of this.providerButtons) {
      if (provider === 'claude') setHidden(button, !hasClaude);
      const marker = `__provider:${provider}`;
      const off = hidden.has(marker);
      button.classList.toggle('is-off', off);
      setAttr(button, 'aria-pressed', String(!off));
      setTitle(button, off
        ? tr('Mostrar {0} na lista, no feed e nos avisos', [provider])
        : tr('Ocultar {0} na lista, no feed e nos avisos (o escritório continua mostrando todos)', [provider]));
    }

    let visiblePcs = 0;
    for (const pc of this.pcData) {
      const view = this.ensurePcView(pc);
      const projects = pc.projects.filter((project) => this.projectMatches(project, q));
      const pcMatches = !q || normalizeSearch(pc.name).includes(q);
      const showPc = !q || pcMatches || projects.length > 0 || pc.hiddenActive.length > 0;
      setHidden(view.el, !showPc);
      if (!showPc) continue;
      visiblePcs++;
      setText(view.name, pc.name);
      view.dot.classList.toggle('is-online', pc.online);
      setTitle(view.dot, pc.online ? tr('Online') : tr('Offline'));
      const totalAgents = projects.reduce((sum, project) => sum + project.agents.length, 0);
      setText(view.meta, pc.id === 'local'
        ? (pc.projects.length ? tr('{0} projeto(s) · {1} agente(s)', [pc.projects.length, totalAgents]) : tr('este computador'))
        : (pc.online ? tr('{0} projeto(s) · {1} agente(s)', [pc.projects.length, totalAgents]) : tr('offline')));
      const hiddenActive = pc.hiddenActive.length;
      setHidden(view.warn, hiddenActive === 0);
      setText(view.warn, hiddenActive === 1 ? tr('1 ativo fora da lista') : tr('{0} ativos fora da lista', [hiddenActive]));
      setTitle(view.warn, hiddenActive === 1
        ? tr('Há 1 agente trabalhando em um projeto fechado. Clique para abrir a busca.')
        : tr('Há {0} agentes trabalhando em projetos fechados. Clique para abrir a busca.', [hiddenActive]));
      setAttr(view.add, 'aria-label', tr('Nova tarefa em {0}', [pc.name]));
      view.add.disabled = pc.id !== 'local' && !pc.online;
      setTitle(view.add, tr('Nova tarefa em {0}', [pc.name]));
      const projectNodes = projects.map((project) => this.ensureProjectView(pc, project).el);
      const sameOrder = view.projectsEl.children.length === projectNodes.length && projectNodes.every((el, index) => view.projectsEl.children[index] === el);
      if (!sameOrder) view.projectsEl.replaceChildren(...projectNodes);
      // Remove referências de projetos que não estão mais abertos neste PC.
      const ids = new Set(projects.map((project) => project.key));
      for (const key of [...view.projects.keys()]) if (!ids.has(key)) view.projects.delete(key);
    }

    // PCs que sumiram (Worker revogado) saem da árvore.
    const pcIds = new Set(this.pcData.map((pc) => pc.id));
    for (const [id, view] of this.pcViews) {
      if (pcIds.has(id)) continue;
      view.el.remove();
      this.pcViews.delete(id);
    }

    // Ordem: NOTEBOOK, depois a ordem da API de Workers.
    const order = this.pcData.map((pc) => pc.id);
    const nodes = order.map((id) => this.pcViews.get(id)?.el).filter((el): el is HTMLElement => !!el);
    if (this.tree.children.length !== nodes.length || nodes.some((el, index) => this.tree.children[index] !== el)) {
      this.tree.replaceChildren(...nodes);
    }

    if (!visiblePcs && q) {
      this.tree.replaceChildren(h('p', { class: 'ui-side__empty', text: tr('Nenhum projeto encontrado para “{0}”.', [this.query.trim()]) }));
    }

    this.renderDismissed();

    const sel = this.ctx.selection();
    const selKey = sel ? `${sel.type}:${sel.id}` : '';
    if (selKey !== this.lastSelKey) {
      this.lastSelKey = selKey;
      if (sel?.type === 'agent') {
        this.el.querySelector<HTMLElement>(`.ui-office-agent[data-agent-id="${CSS.escape(sel.id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      } else if (sel?.type === 'room') {
        this.el.querySelector<HTMLElement>(`.ui-office-project[data-path="${CSS.escape(sel.id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }

  private projectMatches(project: ProjectData, query: string): boolean {
    if (!query) return true;
    if (normalizeSearch(`${project.name} ${project.path}`).includes(query)) return true;
    return project.agents.some((agent) =>
      normalizeSearch(`${agent.name} ${agent.title ?? ''} ${agent.activity ?? ''} ${agent.provider}`).includes(query));
  }

  private ensurePcView(pcData: PcData): PcView {
    const existing = this.pcViews.get(pcData.id);
    if (existing) return existing;
    const dot = h('span', { class: 'ui-pc-dot', attrs: { 'aria-hidden': 'true' } });
    const name = h('span', { class: 'ui-pc-name' });
    const meta = h('small', { class: 'ui-pc-meta' });
    const warn = h('button', {
      class: 'ui-office-pc__warn', type: 'button', hidden: true,
      on: { click: () => this.toggleSearch(pcData.id) },
    });
    const searchIcon = h('span', { class: 'ui-office-pc__search-icon', attrs: { 'aria-hidden': 'true' } });
    searchIcon.innerHTML = ICONS.search;
    const searchBtn = h('button', {
      class: 'ui-office-pc__search', type: 'button', attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'false' },
      on: { click: () => this.toggleSearch(pcData.id) },
    }, searchIcon, h('span', { text: tr('Buscar projeto') }));
    const add = h('button', {
      class: 'ui-pc-add', type: 'button', text: '+',
      on: { click: () => window.dispatchEvent(new CustomEvent('hub:new-task', { detail: { workerId: pcData.id } })) },
    });
    const searchInput = h('input', {
      class: 'ui-office-search__input', type: 'search',
      attrs: { placeholder: tr('Buscar projeto em {0}', [pcData.name]), 'aria-label': tr('Buscar projeto em {0}', [pcData.name]), autocomplete: 'off' },
    }) as HTMLInputElement;
    const results = h('div', { class: 'ui-office-search__results' });
    const browse = h('button', {
      class: 'ui-office-search__browse', type: 'button', text: tr('Escolher pasta…'),
      on: { click: () => this.openFolderPicker(pcData.id) },
    });
    const closeSearch = iconButton(ICONS.close, tr('Fechar busca de projeto'), () => {
      const view = this.pcViews.get(pcData.id);
      if (view) this.closeSearch(view);
    }, 'ui-office-search__close');
    const searchEl = h('div', { class: 'ui-office-search', hidden: true },
      h('div', { class: 'ui-office-search__row' }, h('span', { class: 'ui-office-search__icon', attrs: { 'aria-hidden': 'true' } }), searchInput, browse, closeSearch),
      results,
    );
    searchInput.addEventListener('input', () => this.renderSearchResults(pcData.id));
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        const view = this.pcViews.get(pcData.id);
        if (view) this.closeSearch(view);
      }
    });
    const search: SearchView = { el: searchEl, input: searchInput, results, open: false, candidates: [], loadedAt: 0, loading: false, request: 0 };
    const projectsEl = h('div', { class: 'ui-office-projects' });
    const id = h('div', { class: 'ui-office-pc__id' }, name, meta);
    const head = h('div', { class: 'ui-pc-head ui-office-pc' }, dot, id, warn, searchBtn, add);
    const el = h('section', { class: 'ui-office-pc-group', role: 'listitem', attrs: { 'data-worker-id': pcData.id } }, head, searchEl, projectsEl);
    const view: PcView = { el, name, meta, dot, warn, add, searchBtn, search, projectsEl, projects: new Map() };
    this.pcViews.set(pcData.id, view);
    return view;
  }

  private ensureProjectView(pc: PcData, project: ProjectData): ProjectView {
    const pcView = this.pcViews.get(pc.id)!;
    const existing = pcView.projects.get(project.key);
    if (existing) {
      this.updateProjectView(existing, pc, project);
      return existing;
    }
    const close = h('button', {
      class: 'ui-office-project__close', type: 'button', title: tr('Fechar projeto (não interrompe os agentes)'),
      attrs: { 'aria-label': tr('Fechar projeto {0}', [project.name]) },
      on: { click: (event) => { event.stopPropagation(); this.closeProject(project.pc, project.path); } },
    });
    close.innerHTML = ICONS.close;
    const toggle = h('button', {
      class: 'ui-office-project__toggle', type: 'button', title: tr('Mostrar ou esconder os agentes'),
      on: { click: (event) => { event.stopPropagation(); this.toggleCollapsed(project.key); } },
    });
    toggle.innerHTML = ICONS.chevronDown;
    const name = h('span', { class: 'ui-office-project__name', text: project.name });
    const meta = h('span', { class: 'ui-office-project__meta' });
    const engines = h('span', { class: 'ui-office-project__engines' });
    const head = h('div', { class: 'ui-office-project__head' }, close, toggle, name, meta, engines);
    head.addEventListener('click', (event) => {
      if (event.target === close || close.contains(event.target as Node)) return;
      this.selectProject(project);
    });
    const body = h('div', { class: 'ui-office-project__body' });
    const list = h('ul', { class: 'ui-office-agents', role: 'list' });
    const empty = h('p', { class: 'ui-office-project__empty', hidden: true, text: tr('Nenhum agente neste projeto.') });
    const more = h('button', {
      class: 'ui-office-project__more', type: 'button', hidden: true,
      on: { click: (event) => { event.stopPropagation(); this.toggleExpanded(project.key); } },
    });
    body.append(list, empty, more);
    const el = h('section', {
      class: 'ui-office-project', role: 'listitem',
      attrs: { 'data-key': project.key, 'data-path': project.path },
    }, head, body);
    const view: ProjectView = { el, head, close, toggle, name, meta, engines, body, empty, more, list, agentViews: new Map(), engineSig: '' };
    pcView.projects.set(project.key, view);
    this.updateProjectView(view, pc, project);
    return view;
  }

  private updateProjectView(view: ProjectView, pc: PcData, project: ProjectData): void {
    setText(view.name, project.name);
    setTitle(view.name, `${project.name}\n${project.path}`);
    setAttr(view.close, 'aria-label', tr('Fechar projeto {0}', [project.name]));
    const collapsed = this.collapsed.has(project.key);
    view.el.classList.toggle('is-collapsed', collapsed);
    setHidden(view.body, collapsed);
    setAttr(view.toggle, 'aria-expanded', String(!collapsed));
    view.toggle.classList.toggle('is-open', !collapsed);
    const activeCount = project.activeCount;
    const cost = project.costUSD > 0 ? `≈ ${formatUSD(project.costUSD)}` : '';
    setText(view.meta, [activeCount ? tr('{0} ativo(s)', [activeCount]) : tr('{0} agente(s)', [project.agents.length]), cost].filter(Boolean).join(' · '));
    setTitle(view.meta, project.costUSD > 0 ? tr('Custo estimado do projeto: {0}', [formatUSD(project.costUSD)]) : '');
    const engineSig = project.engines.join(',');
    if (engineSig !== view.engineSig) {
      view.engineSig = engineSig;
      view.engines.replaceChildren(...project.engines.map(engineElement));
    }
    view.el.classList.toggle('is-empty', project.agents.length === 0);
    view.el.classList.toggle('is-waiting', project.agents.some((agent) => agent.statusKind === 'waiting'));

    // Ativos sempre aparecem; dos parados/recentes, só os últimos usados. O botão mostra o resto sem poluir.
    const active = project.agents.filter((agent) => agent.live && isActiveStatus(agent.statusKind));
    const others = project.agents.filter((agent) => !active.includes(agent));
    const limit = active.length + 5;
    const expanded = this.expandedProjects.has(project.key);
    const shown = expanded ? project.agents : [...active, ...others.slice(0, 5)];
    const hiddenCount = project.agents.length - shown.length;
    setHidden(view.more, hiddenCount === 0 && !(expanded && project.agents.length > limit));
    if (!view.more.hidden) {
      setText(view.more, expanded ? tr('Mostrar menos') : tr('Ver todos os {0} agentes', [project.agents.length]));
      setTitle(view.more, expanded ? tr('Mostrar só os últimos usados') : tr('Mostrar todos os agentes deste projeto'));
    }
    this.syncAgents(view, shown);
    setHidden(view.empty, project.agents.length > 0);
  }

  private syncAgents(view: ProjectView, agents: SideAgent[]): void {
    const seen = new Set<string>();
    let cursor: ChildNode | null = view.list.firstChild;
    for (const agent of agents) {
      if (seen.has(agent.key)) continue;
      seen.add(agent.key);
      let item = view.agentViews.get(agent.key);
      if (!item) {
        item = this.createAgentView(agent);
        view.agentViews.set(agent.key, item);
      }
      this.updateAgentView(item, agent);
      while (cursor && !seen.has((cursor as HTMLElement).dataset?.key ?? '')) cursor = cursor.nextSibling;
      if (cursor === item.el) cursor = item.el.nextSibling;
      else view.list.insertBefore(item.el, cursor);
    }
    for (const [key, item] of view.agentViews) {
      if (seen.has(key)) continue;
      item.el.remove();
      view.agentViews.delete(key);
    }
  }

  private createAgentView(agent: SideAgent): AgentView {
    if (agent.local) return this.createLocalAgentView(agent);
    if (agent.task) return this.createCompactAgentView(agent, 'remote');
    return this.createCompactAgentView(agent, 'known');
  }

  private createLocalAgentView(agent: SideAgent): LocalAgentView {
    const local = agent.local!;
    const row = createAgentRow(local, (id) => this.pick(id));
    const term = h('button', { class: 'ui-node__term', type: 'button' });
    term.innerHTML = ICONS.terminal;
    term.addEventListener('click', (event) => {
      event.stopPropagation();
      this.ctx.terminals?.toggle(local.id, term);
    });
    const edit = h('button', {
      class: 'ui-office-agent__edit', type: 'button', title: tr('Renomear tarefa'),
      attrs: { 'aria-label': tr('Renomear tarefa de {0}', [local.name]) },
    });
    edit.innerHTML = ICONS.pencil;
    edit.addEventListener('click', (event) => { event.stopPropagation(); void this.editAgentTitle(agent); });
    const archive = h('button', { class: 'ui-office-agent__archive', type: 'button', title: tr('Arquivar agente'), attrs: { 'aria-label': tr('Arquivar {0}', [local.name]) } });
    archive.innerHTML = ICONS.archive;
    archive.addEventListener('click', (event) => { event.stopPropagation(); void this.archiveAgent(agent); });
    const head = h('div', { class: 'ui-office-agent__head' }, row, h('div', { class: 'ui-office-agent__actions' }, term, edit, archive));
    const subsEl = h('ul', { class: 'ui-office-agent__subs', hidden: true });
    const el = h('li', { class: 'ui-office-agent is-local', attrs: { 'data-agent-id': local.id } }, head, subsEl);
    return { kind: 'local', el, row, term, archive, subsEl, subs: new Map() };
  }

  private createCompactAgentView(agent: SideAgent, kind: 'remote' | 'known'): CompactAgentView {
    const dot = h('span', { class: 'ui-status-dot', attrs: { 'aria-hidden': 'true' } });
    const name = h('strong', { class: 'ui-office-agent__name' });
    const cost = h('span', { class: 'ui-office-agent__cost', hidden: true });
    const title = h('span', { class: 'ui-office-agent__title' });
    const status = h('span', { class: 'ui-office-agent__status' });
    const copy = h('span', { class: 'ui-office-agent__copy' }, h('span', { class: 'ui-office-agent__top' }, name, cost), title, status);
    const main = kind === 'remote'
      ? h('button', { class: 'ui-office-agent__compact', type: 'button' }, dot, copy)
      : h('div', { class: 'ui-office-agent__compact' }, dot, copy);
    if (main instanceof HTMLButtonElement) {
      main.addEventListener('click', () => this.openTask(agent.pc, agent.taskId ?? agent.id));
    }
    const archive = h('button', { class: 'ui-office-agent__archive', type: 'button', title: tr('Arquivar agente'), attrs: { 'aria-label': tr('Arquivar {0}', [agent.name]) } });
    archive.innerHTML = ICONS.archive;
    archive.addEventListener('click', (event) => { event.stopPropagation(); void this.archiveAgent(agent); });
    const canEditTitle = agent.pc !== 'local' || !!agent.local;
    const edit = canEditTitle
      ? h('button', {
          class: 'ui-office-agent__edit', type: 'button', title: tr('Renomear tarefa'),
          attrs: { 'aria-label': tr('Renomear tarefa de {0}', [agent.name]) },
          on: { click: (event: Event) => { event.stopPropagation(); void this.editAgentTitle(agent); } },
        })
      : null;
    if (edit) edit.innerHTML = ICONS.pencil;
    const el = h('li', { class: `ui-office-agent is-${kind}`, attrs: { 'data-agent-id': agent.id } }, main, ...(edit ? [edit] : []), archive);
    return { kind, el, main, name, cost, title, status, dot, archive };
  }

  private updateAgentView(view: AgentView, agent: SideAgent): void {
    if (view.kind === 'local') {
      const local = agent.local!;
      const selected = this.ctx.selection();
      updateAgentRow(view.row, local, this.ctx.account(local.account), selected?.type === 'agent' && selected.id === local.id, this.ctx.now(), this.ctx.store.snapshot?.agents);
      const router = this.ctx.terminals;
      const canTerm = !!router?.available && local.status !== 'offline';
      setHidden(view.term, !canTerm);
      if (canTerm && router) {
        const open = router.openAgentId === local.id;
        const live = router.interactive(local.id);
        view.term.classList.toggle('is-on', open);
        view.term.classList.toggle('is-live', live);
        setTitle(view.term, open ? tr('Fechar o terminal') : tr('Abrir o terminal de {0} ({1})', [local.name, live ? tr('interativo') : tr('ao vivo')]));
      }
      setHidden(view.archive, !agent.canArchive);
      const subs = agent.subs ?? [];
      const seen = new Set<string>();
      let cursor: ChildNode | null = view.subsEl.firstChild;
      for (const sub of subs) {
        if (seen.has(sub.id)) continue;
        seen.add(sub.id);
        let item = view.subs.get(sub.id);
        if (!item) {
          const row = createAgentRow(sub, (id) => this.pick(id), 'sm');
          item = { row, el: h('li', { class: 'ui-office-agent__sub', attrs: { 'data-key': sub.id } }, row) };
          view.subs.set(sub.id, item);
        }
        updateAgentRow(item.row, sub, this.ctx.account(sub.account), false, this.ctx.now(), this.ctx.store.snapshot?.agents);
        while (cursor && !seen.has((cursor as HTMLElement).dataset?.key ?? '')) cursor = cursor.nextSibling;
        if (cursor === item.el) cursor = item.el.nextSibling;
        else view.subsEl.insertBefore(item.el, cursor);
      }
      for (const [id, item] of view.subs) {
        if (seen.has(id)) continue;
        item.el.remove();
        view.subs.delete(id);
      }
      setHidden(view.subsEl, subs.length === 0);
      return;
    }

    setText(view.name, agent.name);
    const showCost = typeof agent.costUSD === 'number' && Number.isFinite(agent.costUSD) && agent.costUSD > 0;
    setHidden(view.cost, !showCost);
    setText(view.cost, showCost ? `≈ ${formatUSD(agent.costUSD!)}` : '');
    setTitle(view.cost, showCost ? tr('Custo estimado da sessão: {0}', [formatUSD(agent.costUSD!)]) : '');
    setText(view.title, agent.title ?? '');
    setHidden(view.title, !agent.title);
    const age = agent.live ? '' : tr(' · {0}', [relativeTime(agent.lastAt, this.ctx.now())]);
    setText(view.status, `${agent.statusText}${age}`);
    setVariant(view.dot, 'is-', agent.live ? agent.statusKind : 'recent');
    setTitle(view.dot, agent.statusText);
    setAttr(view.dot, 'aria-label', agent.statusText);
    setHidden(view.archive, !agent.canArchive);
    if (view.kind === 'remote') {
      setTitle(view.main, `${agent.name} · ${agent.title ?? ''}\n${agent.pc}`);
      setAttr(view.main, 'aria-label', tr('Abrir a conversa de {0}', [agent.name]));
    }
  }

  /** Linha "N dispensados · Trazer de volta" no fim da lista (só os principais contam). */
  private renderDismissed(): void {
    const mains = (this.ctx.store.snapshot?.agents ?? []).filter((agent) => agent.kind === 'main' && this.ctx.dismissed.has(agent.id)).length;
    setHidden(this.dismissedLine, mains === 0);
    if (mains) setText(this.dismissedText, mains === 1 ? tr('1 agente arquivado') : tr('{0} agentes arquivados', [mains]));
  }

  private toggleProvider(provider: Provider): void {
    const hidden = new Set(this.ctx.prefs.hiddenAccounts);
    const marker = `__provider:${provider}`;
    if (hidden.has(marker)) hidden.delete(marker);
    else hidden.add(marker);
    this.ctx.updatePrefs({ hiddenAccounts: [...hidden] });
  }

  focusSearch(): void {
    this.input.focus();
    this.input.select();
  }
}
