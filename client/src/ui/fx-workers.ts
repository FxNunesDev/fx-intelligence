import { PANEL_ICONS } from './panel-icons';
﻿import type { UiComponent } from './context';
import { h, iconButton, setText } from './dom';
import { renderMarkdown } from './markdown';
import { tr } from '../../../shared/i18n';
import { FX_WORKER_VERSION } from '../../../shared/fx-worker';
import type { FxWorkerVisual } from '../world/api';
import { folderName, pcDisplayName, projectDisplayName, taskAgentName } from './fx-projects';
import { friendlyModelLabel, normalizeCodexModels, realCodexModelId, resolveCodexSelection, resolveModelEffort, type NormalizedCodexModel } from '../../../shared/model-normalize';
import { pilotRecommendationNotice } from '../../../shared/model-recommendations';
import { filterModels, groupModelsByPrice, modelDisplayLabel, priceStateOf, providerFilterOptions, type DisplayModel } from './model-filter';

interface NodeInfo { id: string; name: string; os?: string; online: boolean; addresses: string[]; dnsName?: string }
interface WorkerInfo { id: string; nodeId: string; name: string; os: string; version?: string; status: string; opencode?: string; codex?: string; codexVersion?: string; claude?: string; claudeVersion?: string; desktop?: boolean; session?: number; currentTasks: string[]; models?: Array<{ id: string; name: string; free: boolean }>; mcp?: { rea?: boolean; ghidra?: boolean; java?: boolean; node?: boolean; opencodeConfig?: boolean; opencode?: boolean; opencodeMcp?: boolean; codex?: boolean; ready?: boolean; message?: string } }
type ModelCost = { input?: number; output?: number } | Array<{ input?: number; output?: number }>;
interface ModelChoice { id: string; providerID: string; name?: string; cost?: ModelCost }
interface BrowseEntry { name: string; path: string; directory: boolean; kind?: 'drive' | 'home' }
interface SavedProject { path: string; touched: number }
function projectKey(workerId: string): string { return `fx:worker-projects:${workerId}`; }
function loadProjects(workerId: string): SavedProject[] {
  try { const value = JSON.parse(localStorage.getItem(projectKey(workerId)) ?? '[]') as SavedProject[]; return Array.isArray(value) ? value.filter((p) => p && typeof p.path === 'string') : []; }
  catch { return []; }
}
function rememberProject(workerId: string, path: string): void {
  const projects = loadProjects(workerId).filter((p) => p.path.toLowerCase() !== path.toLowerCase());
  projects.unshift({ path, touched: Date.now() });
  try { localStorage.setItem(projectKey(workerId), JSON.stringify(projects.slice(0, 12))); } catch { /* The current session still works in private browsing. */ }
}
function projectName(path: string): string { return folderName(path); }
function supportsMode(worker: WorkerInfo): boolean {
  return (worker.version ?? '0.0.0').localeCompare('1.1.19', undefined, { numeric: true }) >= 0;
}
function modelCost(raw: ModelCost | undefined): { input?: number; output?: number } | undefined {
  const rows = Array.isArray(raw) ? raw : raw ? [raw] : [];
  if (!rows.length) return undefined;
  const input = rows.map((r) => r.input); const output = rows.map((r) => r.output);
  return { ...(input.every((v) => typeof v === 'number') ? { input: Math.max(...input as number[]) } : {}), ...(output.every((v) => typeof v === 'number') ? { output: Math.max(...output as number[]) } : {}) };
}
interface TaskInfo {
  effort?: string; id: string; title: string; project: string; state: string; agentName?: string; updatedAt?: number; sessionId?: string; model?: string; provider?: string; free?: boolean; engine?: string; mode?: string; error?: string; cost?: number; tokensIn?: number; tokensOut?: number; events: Array<{ at: number; kind?: string; text: string; detail?: string; permission?: { requestId?: string; sessionId?: string; permission?: string; title?: string; tool?: string; patterns?: string[] } }> }
interface State { gateway: { available: boolean; url?: string; message?: string; attempts?: number; nextRetryAt?: number }; workers: WorkerInfo[]; latestVersion?: string }

/** Custo com precisão suficiente para uma tarefa curta (US$ 0,0123). */
function formatCost(n: number): string {
  return `US$ ${n.toLocaleString('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 4 })}`;
}

export class FxWorkersPanel implements UiComponent {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private status: HTMLElement;
  private list: HTMLElement;
  private closeButton: HTMLButtonElement;
  private busy = false;
  private updatingAll = false;
  private modal?: HTMLElement;
  private readonly presence?: (workers: readonly FxWorkerVisual[]) => void;
  constructor(presence?: (workers: readonly FxWorkerVisual[]) => void, private readonly retryHost?: { setGatewayRetry(visible: boolean, action?: () => void): void }) {
    this.presence = presence;
    this.button = iconButton(PANEL_ICONS.workers, 'FX Workers e tarefas remotas', () => void this.toggle(), 'ui-btn-fx-workers');
    this.button.setAttribute('aria-haspopup', 'dialog'); this.button.setAttribute('aria-expanded', 'false');
    this.closeButton = h('button', { class: 'ui-computers__close', type: 'button', text: '×', attrs: { 'aria-label': 'Fechar FX Workers' }, on: { click: () => this.close() } });
    this.status = h('p', { class: 'ui-computers__status', role: 'status', attrs: { 'aria-live': 'polite' }, text: 'Consultando o gateway privado…' });
    this.list = h('div', { class: 'ui-computers__list' });
    this.el = h('section', { class: 'ui-computers ui-fx-workers', role: 'dialog', attrs: { 'aria-label': 'FX Workers', 'aria-hidden': 'true' }, hidden: true },
      h('header', { class: 'ui-computers__head' }, h('div', {}, h('span', { class: 'ui-computers__eyebrow', text: 'EXECUÇÃO PRIVADA' }), h('h2', { text: 'FX Workers' })), this.closeButton),
      this.status, this.list,
      h('a', { class: 'ui-computers__refresh ui-fx-workers__download', text: 'Baixar pacote Windows do Worker', attrs: { href: '/fx-worker/FX-Worker-Windows.zip', download: '' } }),
      h('a', { class: 'ui-computers__refresh ui-fx-workers__download', text: tr('Baixar atualização do Worker'), attrs: { href: '/fx-worker/FX-Worker-Windows.zip', download: '' } }),
      h('a', { class: 'ui-computers__refresh ui-fx-workers__download', text: 'Firewall restrito do computador central', attrs: { href: '/fx-worker/allow-gateway-tailscale.ps1', download: '' } }),
      h('p', { class: 'ui-computers__note', text: 'Conexão HTTPS restrita à rede Tailscale. Este recurso não usa nem altera o Funnel e não abre o painel FX para a internet.' }),
      h('button', { class: 'ui-computers__refresh', type: 'button', text: 'Atualizar todos', on: { click: () => void this.updateAll() } }),
      h('button', { class: 'ui-computers__refresh', type: 'button', text: 'Atualizar', on: { click: () => void this.refresh() } }));
    void this.refresh();
    window.setInterval(() => { if (!document.hidden) void this.refresh(); }, 15_000);
    window.addEventListener('fx:open-task', ((event: CustomEvent<{ workerId?: string; taskId?: string }>) => {
      const workerId = event.detail?.workerId;
      const taskId = event.detail?.taskId;
      if (typeof workerId === 'string' && typeof taskId === 'string') void this.openTask(workerId, taskId);
    }) as EventListener);
  }
  render(): void {}
  /** Abre o catálogo remoto pelo atalho DeepSeek da barra superior. */
  openOpenCode(): void {
    this.el.hidden = false;
    this.el.setAttribute('aria-hidden', 'false');
    this.button.setAttribute('aria-expanded', 'true');
    void this.refresh();
  }
  private async openTask(workerId: string, taskId: string): Promise<void> {
    this.el.hidden = false;
    this.el.setAttribute('aria-hidden', 'false');
    this.button.setAttribute('aria-expanded', 'true');
    await this.refresh();
    const card = this.list.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(taskId)}"]`);
    if (!card) return;
    card.scrollIntoView({ block: 'center', behavior: 'smooth' });
    card.classList.add('is-highlight');
    setTimeout(() => card.classList.remove('is-highlight'), 3_000);
  }
  private async toggle(): Promise<void> { if (!this.el.hidden) return this.close(); this.el.hidden = false; this.el.setAttribute('aria-hidden', 'false'); this.button.setAttribute('aria-expanded', 'true'); await this.refresh(); }
  private close(): void { this.el.hidden = true; this.el.setAttribute('aria-hidden', 'true'); this.button.setAttribute('aria-expanded', 'false'); }
  private async refresh(): Promise<void> {
    if (this.busy) return; this.busy = true; setText(this.status, 'Consultando Workers e computadores…');
    try {
      const [wr, tailnetRes] = await Promise.all([fetch('/api/fx-workers'), fetch('/api/tailnet')]);
      if (!wr.ok) throw new Error(`FX Worker indisponível (HTTP ${wr.status}).`);
      const state = await wr.json() as State;
      const tailnet = tailnetRes.ok ? await tailnetRes.json() as { peers: NodeInfo[] } : { peers: [] };
      this.retryHost?.setGatewayRetry(true, () => void this.retryGateway());
      this.list.replaceChildren();
      this.list.append(this.gatewayBanner(state.gateway));
      const nav = h('nav', { class: 'ui-fx-workers__pc-nav', attrs: { 'aria-label': tr('Computadores') } });
      const visual = new Map(this.visualWorkers(state.workers).map((worker) => [worker.id, worker]));
      for (const worker of state.workers) {
        const response = await fetch(`/api/fx-workers/${worker.id}/tasks`);
        const tasks = response.ok ? (await response.json() as { tasks: TaskInfo[] }).tasks : [];
        const machine = visual.get(worker.id);
        if (machine && response.ok) machine.tasks = tasks.map((task) => ({ id: task.id, title: task.title, project: task.project, projectName: projectDisplayName(worker.id, task.project), agentName: taskAgentName(task, worker.id), mode: task.mode, state: task.state, model: task.model, free: task.free, activity: task.events.at(-1)?.text, updatedAt: task.updatedAt }));
        this.list.append(this.workerCard(worker, tasks, state.latestVersion ?? FX_WORKER_VERSION));
        nav.append(h('button', {
          class: 'ui-fx-workers__pc-tab', type: 'button',
          on: { click: () => this.list.querySelector<HTMLElement>(`[data-worker-id="${CSS.escape(worker.id)}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }) },
        },
          h('span', { class: `ui-fx-workers__pc-dot${worker.status === 'online' ? ' is-online' : ''}`, attrs: { 'aria-hidden': 'true' } }),
          h('span', { text: pcDisplayName(worker.id, worker.name) }),
          h('small', { text: String(tasks.length) })));
      }
      if (nav.children.length) this.list.insertBefore(nav, this.list.children[1] ?? null);
      const paired = new Set(state.workers.map((w) => w.nodeId));
      for (const node of tailnet.peers.filter((n) => n.online && !paired.has(n.id))) this.list.append(this.peerCard(node, state.gateway.available));
      this.presence?.([...visual.values()]);
      window.dispatchEvent(new CustomEvent('fx:refresh'));
      setText(this.status, `${state.workers.length} Worker(s) pareado(s) · gateway separado do Funnel`);
    } catch (e) { this.presence?.([]); this.retryHost?.setGatewayRetry(true, () => void this.retryGateway()); this.list.replaceChildren(); setText(this.status, e instanceof Error ? e.message : 'Não foi possível carregar FX Workers.'); }
    finally { this.busy = false; }
  }
  /** Estado do gateway com o motivo e a próxima tentativa; quando cai, oferece religar na hora. */
  private gatewayBanner(gateway: State['gateway']): HTMLElement {
    if (gateway.available) return h('p', { class: 'ui-computers__status', text: tr('Gateway pronto · {0}', [gateway.url ?? '']) });
    const attempts = typeof gateway.attempts === 'number' ? gateway.attempts : 0;
    const when = gateway.nextRetryAt ? new Date(gateway.nextRetryAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
    const meta = attempts > 0 && when
      ? tr('Tentativa {0} · nova tentativa às {1}', [String(attempts), when])
      : attempts > 0 ? tr('Tentativa {0}', [String(attempts)]) : '';
    return h('div', { class: 'ui-fx-workers__gateway is-down' },
      h('p', { class: 'ui-computers__status', text: tr('Gateway dos Workers indisponível: {0}', [gateway.message ?? tr('Gateway ainda não está pronto.')]) }),
      meta ? h('small', { class: 'ui-computers__note', text: meta }) : null);
  }
  private async retryGateway(): Promise<void> {
    setText(this.status, tr('Tentando religar o gateway…'));
    try {
      const res = await fetch('/api/fx-workers/gateway/retry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const body = await res.json() as { ok?: boolean; error?: string; gateway?: { available?: boolean; url?: string; message?: string } };
      if (!res.ok || body.ok === false) throw new Error(body.error ?? `HTTP ${res.status}`);
      setText(this.status, body.gateway?.available
        ? tr('Gateway pronto · {0}', [body.gateway.url ?? ''])
        : tr('O gateway ainda não subiu: {0}', [body.gateway?.message ?? tr('Tailscale ainda não está pronto.')]));
      await this.refresh();
    } catch (e) {
      setText(this.status, e instanceof Error ? e.message : tr('Não foi possível religar o gateway.'));
    }
  }
  private async updateAll(): Promise<void> {
    if (this.updatingAll) return;
    this.updatingAll = true;
    try {
      const res = await fetch('/api/fx-workers');
      if (!res.ok) throw new Error(`FX Worker indisponível (HTTP ${res.status}).`);
      const state = await res.json() as State;
      const latest = state.latestVersion ?? FX_WORKER_VERSION;
      const candidates = state.workers.filter((worker) => worker.status === 'online' && worker.version !== latest);
      const bootstrap = candidates.filter((worker) => (worker.version || '').localeCompare('1.1.0', undefined, { numeric: true }) < 0);
      const pending = candidates.filter((worker) => !bootstrap.includes(worker));
      for (const worker of bootstrap) setText(this.status, tr('{0} precisa de preparação inicial (update-worker.ps1).', [worker.name]));
      if (!pending.length) {
        if (!bootstrap.length) setText(this.status, tr('Todos os Workers online já estão na versão {0}.', [latest]));
        return;
      }
      let ok = 0;
      let fail = 0;
      for (const worker of pending) {
        setText(this.status, tr('Atualizando {0} ({1} → {2})…', [worker.name, worker.version, latest]));
        try {
          const response = await fetch(`/api/fx-workers/${worker.id}/update`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
          const body = await response.json() as { ok?: boolean; error?: string; alreadyUpdated?: boolean };
          if (!response.ok || body.ok === false) throw new Error(body.error ?? `HTTP ${response.status}`);
          ok += 1;
        } catch (e) {
          fail += 1;
          setText(this.status, tr('Falha ao atualizar {0}: {1}', [worker.name, e instanceof Error ? e.message : 'erro']));
        }
      }
      setText(this.status, tr('Atualização enviada: {0} ok, {1} falha(s).', [ok, fail]));
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await this.refresh();
    } catch (e) {
      setText(this.status, e instanceof Error ? e.message : tr('Não foi possível atualizar os Workers.'));
    } finally {
      this.updatingAll = false;
    }
  }
  private visualWorkers(workers: WorkerInfo[]): FxWorkerVisual[] {
    return workers.flatMap((worker) => {
      const name = worker.name.toLowerCase();
      const coreRoomId = name.includes('pc-remoto') ? 'core:lounge'
        : name.includes('escritorio') || name.includes('pc-escritorio') ? 'core:banheiros'
          : name.includes('srv-rede') || name.includes('servidor') ? 'core:copa' : 'core:recepcao';
      return [{ id: worker.id, name: worker.name, coreRoomId, online: worker.status === 'online', tasks: [] }];
    });
  }
  private workerCard(worker: WorkerInfo, tasks: TaskInfo[], latestVersion: string): HTMLElement {
    const active = tasks.some((task) => ['starting', 'working', 'waiting'].includes(task.state));
    const totalCost = tasks.reduce((sum, task) => sum + (typeof task.cost === 'number' ? task.cost : 0), 0);
    const current = worker.version === latestVersion;
    const needsBootstrap = !current && (worker.version ?? '0.0.0').localeCompare('1.1.0', undefined, { numeric: true }) < 0;
    const supportsRemoteUpdate = !current && !needsBootstrap;
    const update = h('button', { class: 'ui-computers__refresh', type: 'button', text: current ? tr('Worker atualizado') : needsBootstrap ? tr('Preparação inicial necessária') : active ? tr('Atualizar após as tarefas') : tr('Atualizar Worker'), attrs: { disabled: worker.status !== 'online' || current || active || needsBootstrap, title: current ? tr('Este Worker já está na versão mais recente.') : needsBootstrap ? tr('Esta versão antiga precisa do atualizador inicial no próprio computador. Baixe o pacote abaixo e execute update-worker.ps1 uma vez.') : active ? tr('A atualização espera todas as tarefas terminarem.') : tr('O FX confirma que o computador está ocioso antes de atualizar.') }, on: { click: () => void this.updateWorker(worker.id) } });
    const mcpReady = worker.mcp?.ready === true;
    const mcpLabel = tr('REA/Ghidra: {0}', [mcpReady ? tr('pronto') : tr('pendente')]) + (worker.mcp?.message && !mcpReady ? ` · ${worker.mcp.message}` : '');
    const mcpButton = h('button', { class: 'ui-computers__refresh', type: 'button', text: tr('Configurar REA/Ghidra'), attrs: { disabled: worker.status !== 'online' || active, title: tr('Copia o REA portátil e o Ghidra/JDK do notebook para este PC (quando faltarem), faz backup e atualiza o opencode.jsonc e o Codex.') }, on: { click: () => void this.setupMcp(worker) } });
    const card = h('article', { class: 'ui-computers__node', attrs: { 'data-worker-id': worker.id } }, h('span', { class: `ui-computers__dot${worker.status === 'online' ? ' is-online' : ''}`, attrs: { 'aria-hidden': 'true' } }),
      h('div', { class: 'ui-computers__node-main' }, h('strong', { text: pcDisplayName(worker.id, worker.name) }), h('span', { text: `${worker.status === 'online' ? 'Conectado' : worker.status === 'setup-required' ? 'OpenCode precisa de configuração' : 'Desconectado'} · ${worker.name} · ${worker.os}` }), h('small', { text: tr('Versão do Worker: {0}', [worker.version || tr('desconhecida')]) }), h('small', { text: worker.opencode ? `OpenCode ${worker.opencode}` : 'OpenCode não detectado' }), h('small', { text: worker.codex ? `Codex ${worker.codex}${worker.codexVersion ? ` · ${worker.codexVersion}` : ''}` : tr('Codex não detectado - instale o Codex CLI e faça login neste PC.') }), h('small', { text: worker.claude ? `Claude ${worker.claude}${worker.claudeVersion ? ` · ${worker.claudeVersion}` : ''}` : tr('Claude não detectado - instale o Claude Code CLI e faça login neste PC.') }), h('small', { text: mcpLabel }),
        ...(totalCost > 0 ? [h('small', { class: 'ui-fx-workers__usage', text: tr('Gasto registrado nas tarefas: {0}', [formatCost(totalCost)]) })] : []),
        h('div', { class: 'ui-fx-workers__actions' },
          h('button', { class: 'ui-computers__refresh', type: 'button', text: tr('Adicionar projeto'), on: { click: () => void this.pickProject(worker) } }),
          h('button', { class: 'ui-computers__refresh', type: 'button', text: tr('Ver modelos'), on: { click: () => void this.viewModels(worker) } }),
          mcpButton,
          ...(worker.claude ? [] : [h('button', { class: 'ui-computers__refresh', type: 'button', text: active ? tr('Instalar Claude após as tarefas') : tr('Instalar Claude'), attrs: { disabled: worker.status !== 'online' || active, title: tr('Instala o Claude Code CLI via npm neste Worker para habilitar o motor Claude.') }, on: { click: () => void this.setupClaude(worker) } })]),
          update,
          h('button', { class: 'ui-computers__refresh', type: 'button', text: 'Revogar', on: { click: () => void this.revoke(worker.id) } })),
        this.projectBoard(worker, tasks)));
    return card;
  }
  private async setupClaude(worker: WorkerInfo): Promise<void> {
    setText(this.status, tr('Instalando o Claude Code CLI em {0}.', [pcDisplayName(worker.id, worker.name)]));
    try {
      const body = await this.sendWorker(worker.id, 'setup-claude', {});
      const status = body.status && typeof body.status === 'object' ? body.status as { message?: string } : {};
      setText(this.status, status.message || tr('Claude Code CLI instalado em {0}.', [pcDisplayName(worker.id, worker.name)]));
      await this.refresh();
    } catch (e) {
      setText(this.status, tr('Não foi possível instalar o Claude Code CLI: {0}', [e instanceof Error ? e.message : 'erro']));
    }
  }
  private async setupMcp(worker: WorkerInfo): Promise<void> {
    setText(this.status, tr('Enviando provisionamento REA/Ghidra a {0}…', [pcDisplayName(worker.id, worker.name)]));
    try {
      await this.sendWorker(worker.id, 'setup-mcp', {});
      setText(this.status, tr('REA/Ghidra configurado em {0}.', [pcDisplayName(worker.id, worker.name)]));
      await this.refresh();
    } catch (e) {
      setText(this.status, tr('Não foi possível configurar REA/Ghidra: {0}', [e instanceof Error ? e.message : 'erro']));
    }
  }
  private async updateWorker(workerId: string): Promise<void> {
    setText(this.status, tr('Enviando atualização segura ao computador…'));
    try {
      const response = await fetch(`/api/fx-workers/${workerId}/update`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const body = await response.json() as { ok?: boolean; error?: string; alreadyUpdated?: boolean };
      if (!response.ok || body.ok === false) throw new Error(body.error ?? tr('Não foi possível atualizar o Worker.'));
      setText(this.status, body.alreadyUpdated ? tr('Este computador já está atualizado.') : tr('Atualização enviada. O Worker vai reiniciar sozinho.'));
      await this.refresh();
    } catch (e) { setText(this.status, e instanceof Error ? e.message : tr('Não foi possível atualizar o Worker.')); }
  }
  private projectBoard(worker: WorkerInfo, tasks: TaskInfo[]): HTMLElement {
    const saved = loadProjects(worker.id);
    const paths = [...new Set([...saved.map((p) => p.path), ...tasks.map((t) => t.project)].filter(Boolean))];
    if (!paths.length) return h('section', { class: 'ui-fx-workers__projects' },
      h('strong', { text: tr('Projetos deste computador') }),
      h('p', { class: 'ui-fx-workers__empty', text: tr('Adicione uma pasta uma vez. Depois, escolha o projeto e descreva a tarefa — sem redigitar caminhos.') }));
    const cards = paths.slice(0, 12).map((path) => {
      const projectTasks = tasks.filter((task) => task.project.toLowerCase() === path.toLowerCase());
      const active = projectTasks.filter((task) => ['starting', 'working', 'waiting'].includes(task.state)).length;
      const isSaved = saved.some((project) => project.path.toLowerCase() === path.toLowerCase());
      const actions = h('div', { class: 'ui-fx-workers__project-actions' },
        h('button', { class: 'ui-computers__refresh', type: 'button', text: tr('Nova tarefa'), on: { click: () => void this.composeTask(worker, path) } }),
        h('button', { class: 'ui-computers__refresh', type: 'button', text: tr('Adicionar outra pasta'), on: { click: () => void this.pickProject(worker) } }),
        isSaved ? h('button', { class: 'ui-fx-workers__forget', type: 'button', text: '×', title: tr('Remover da lista'), attrs: { 'aria-label': tr('Remover {0} da lista', [projectDisplayName(worker.id, path)]) }, on: { click: () => { const next = loadProjects(worker.id).filter((p) => p.path.toLowerCase() !== path.toLowerCase()); try { localStorage.setItem(projectKey(worker.id), JSON.stringify(next)); } catch { /* Optional local preference. */ } void this.refresh(); } } }) : null);
      return h('article', { class: 'ui-fx-workers__project' },
        h('div', { class: 'ui-fx-workers__project-head' }, h('span', { class: 'ui-fx-workers__room-mark', text: '⌂', attrs: { 'aria-hidden': 'true' } }), h('div', {}, h('strong', { text: projectDisplayName(worker.id, path) }), h('small', { text: path })), h('span', { class: `ui-fx-workers__project-count${active ? ' is-active' : ''}`, text: active ? `${active} ${tr('trabalhando')}` : `${projectTasks.length} ${tr('agentes')}` })),
        actions,
        projectTasks.length ? h('div', { class: 'ui-fx-workers__project-agents' }, ...projectTasks.slice(0, 6).map((task) => this.taskCard(worker, task))) : h('p', { class: 'ui-fx-workers__empty', text: tr('Nenhum agente trabalhando neste projeto.') }));
    });
    return h('section', { class: 'ui-fx-workers__projects' }, h('strong', { text: tr('Projetos deste computador') }), h('div', { class: 'ui-fx-workers__project-grid' }, ...cards));
  }
  private taskCard(worker: WorkerInfo, task: TaskInfo): HTMLElement {
    const decodeAnswer = (raw: string): string => {
      try {
        const bin = atob(raw);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new TextDecoder().decode(bytes);
      } catch { return raw; }
    };
    const answerEvents = task.events.filter((event) => event.kind === 'answer' || /^Resposta:/.test(event.text));
    const lastAnswer = answerEvents[answerEvents.length - 1];
    const answerText = lastAnswer ? (lastAnswer.kind === 'answer' ? decodeAnswer(lastAnswer.text) : lastAnswer.text.replace(/^Resposta:\s*/, '')) : '';
    const answer = answerText ? h('div', { class: 'ui-fx-workers__answer ui-md' }) : null;
    if (answer) answer.append(renderMarkdown(answerText));
    const activity = task.events.filter((event) => event.kind !== 'answer' && event.kind !== 'usage' && !/^Resposta:/.test(event.text)).slice(-4).map((event) => h('small', { text: `${new Date(event.at).toLocaleTimeString()} · ${event.text}` }));
    const usage = task.cost !== undefined ? h('small', { class: 'ui-fx-workers__usage', text: tr('Custo: {0} · {1} tokens de entrada / {2} de saída', [formatCost(task.cost), (task.tokensIn ?? 0).toLocaleString('pt-BR'), (task.tokensOut ?? 0).toLocaleString('pt-BR')]) }) : null;
    const resolved = new Set(task.events.filter((event) => event.kind === 'permission-result').map((event) => event.detail));
    const approvals = task.events.filter((event) => event.kind === 'permission' && event.permission?.requestId && !resolved.has(event.permission.requestId)).map((event) => {
      const p = event.permission!;
      return h('div', { class: 'ui-fx-workers__approval' }, h('small', { text: `${p.tool || p.permission || 'Ação'} solicita permissão${p.title ? `: ${p.title}` : ''}` }), h('small', { text: (p.patterns ?? []).join(', ') }),
        h('button', { class: 'ui-computers__refresh', type: 'button', text: 'Aprovar uma vez', on: { click: () => void this.request(worker.id, 'permission', { taskId: task.id, sessionId: p.sessionId, requestId: p.requestId, reply: 'once' }) } }),
        h('button', { class: 'ui-computers__refresh', type: 'button', text: 'Recusar', on: { click: () => void this.request(worker.id, 'permission', { taskId: task.id, sessionId: p.sessionId, requestId: p.requestId, reply: 'reject' }) } }));
    });
    const chat = h('div', { class: 'ui-fx-workers__chat' });
    if (task.sessionId) {
      const input = h('input', { attrs: { type: 'text', placeholder: tr('Mensagem para o agente (Enter envia)…'), 'aria-label': tr('Mensagem para o agente') } }) as HTMLInputElement;
      const chatStatus = h('small', { class: 'ui-fx-workers__chat-status' });
      const send = async (): Promise<void> => {
        const prompt = input.value.trim();
        if (!prompt) return;
        input.disabled = true;
        setText(chatStatus, tr('Enviando…'));
        try {
          await this.sendWorker(worker.id, 'prompt', { taskId: task.id, sessionId: task.sessionId, prompt, project: task.project, providerID: task.provider, modelID: task.model, engine: task.engine, mode: task.mode, effort: task.effort });
          input.value = '';
          setText(chatStatus, tr('Mensagem enviada.'));
          await this.refresh();
        } catch (e) {
          setText(chatStatus, e instanceof Error ? e.message : tr('Não foi possível enviar.'));
        } finally {
          input.disabled = false;
          input.focus();
        }
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } });
      chat.append(input, h('button', { class: 'ui-computers__refresh', type: 'button', text: 'Enviar', on: { click: () => void send() } }), chatStatus);
    } else {
      chat.append(h('small', { class: 'ui-fx-workers__chat-status', text: tr('Sessão não iniciada. Crie uma nova tarefa para este projeto.') }));
    }
    const stop = task.sessionId && ['starting', 'working', 'waiting'].includes(task.state) ? h('button', { class: 'ui-computers__refresh', type: 'button', text: 'Interromper esta tarefa', on: { click: () => void this.request(worker.id, 'cancel', { taskId: task.id, sessionId: task.sessionId }) } }) : null;
    const activeTask = ['starting', 'working', 'waiting'].includes(task.state);
    const mode = task.mode === 'plan' ? 'plan' : 'build';
    const modeControl = task.engine !== 'codex' && (task.engine === 'claude' || task.sessionId) && supportsMode(worker)
      ? h('label', { class: 'ui-fx-workers__field ui-fx-workers__mode' },
          h('span', { text: tr('Modo') }),
          h('select', {
            class: 'ui-fx-workers__select',
            attrs: { 'aria-label': tr('Modo da tarefa') },
            on: { change: (event: Event) => void this.request(worker.id, 'mode', { taskId: task.id, sessionId: task.sessionId, engine: task.engine, mode: (event.target as HTMLSelectElement).value }) },
          }, new Option(tr('Planejar'), 'plan', false, mode === 'plan'), new Option(tr('Executar'), 'build', false, mode === 'build')))
      : null;
    const modeText = h('small', { text: task.engine === 'codex' ? tr('Codex · modo {0} (fixo no thread)', [mode === 'plan' ? tr('Planejar') : tr('Executar')]) : tr('Modo: {0}', [mode === 'plan' ? tr('Planejar') : tr('Executar')]) });
    const remove = !activeTask ? h('button', { class: 'ui-computers__refresh', type: 'button', text: 'Remover', on: { click: () => void this.removeTask(worker.id, task.id) } }) : null;
    const engineLabel = task.engine === 'codex' ? 'Codex' : task.engine === 'claude' ? 'Claude' : 'OpenCode';
    const taskModel = task.engine === 'codex'
      ? `${task.model && task.model !== 'codex' ? friendlyModelLabel(task.model) : 'Padr?o do Codex'}${task.effort ? ` ? ${task.effort}` : ''}`
      : task.engine === 'claude'
        ? `${task.model ? friendlyModelLabel(task.model) : 'Padr?o do Claude'}${task.effort ? ` ? ${task.effort}` : ''}`
        : `${task.model ? friendlyModelLabel(task.model) : ''}${task.effort ? ` ? ${task.effort}` : ''}${task.free === true ? ' ? gratuito' : task.free === false ? ' ? pago' : ''}`;
    return h('div', { class: 'ui-fx-workers__task', attrs: { 'data-task-id': task.id } }, h('strong', { text: task.title }), h('small', { text: `${task.state} ? ${engineLabel}${taskModel ? ` ? ${taskModel}` : ''}` }), h('small', { text: task.project }), modeText, ...(modeControl ? [modeControl] : []), chat, ...(task.error ? [h('small', { text: task.error })] : []), ...(usage ? [usage] : []), stop, remove, ...approvals, answer, ...activity);
  }
  private async removeTask(workerId: string, taskId: string): Promise<void> {
    try {
      const res = await fetch(`/api/fx-workers/${encodeURIComponent(workerId)}/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setText(this.status, tr('Tarefa removida.'));
      await this.refresh();
    } catch (e) {
      setText(this.status, e instanceof Error ? e.message : tr('Não foi possível remover a tarefa.'));
    }
  }
  private peerCard(node: NodeInfo, ready: boolean): HTMLElement {
    return h('article', { class: 'ui-computers__node' }, h('span', { class: 'ui-computers__dot is-online', attrs: { 'aria-hidden': 'true' } }), h('div', { class: 'ui-computers__node-main' },
      h('strong', { text: node.name }), h('span', { text: `${node.os ?? 'Windows'} · conectado à rede privada` }),
      h('button', { class: 'ui-computers__refresh', type: 'button', text: ready ? 'Gerar código de instalação' : 'Aguardando gateway', attrs: { disabled: !ready }, on: { click: () => void this.pair(node) } })));
  }
  private async pair(node: NodeInfo): Promise<void> {
    try { const res = await fetch('/api/fx-workers/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nodeId: node.id }) }); const body = await res.json(); if (!res.ok) throw new Error(body.error); window.alert(`No computador ${node.name}, extraia o pacote FX Worker e execute install.ps1.\n\nGateway: ${body.gateway.url}\nO código de uso único expira em dez minutos.`); window.prompt('Cole este código no instalador do computador selecionado:', body.code); await this.refresh(); }
    catch (e) { setText(this.status, e instanceof Error ? e.message : 'Falha ao preparar o pareamento.'); }
  }
  private openModal(title: string, subtitle = ''): { body: HTMLElement; close: () => void } {
    this.closeModal();
    const body = h('div', { class: 'ui-fx-workers__modal-body' });
    const close = () => this.closeModal();
    this.modal = h('div', { class: 'ui-fx-workers__backdrop', on: { click: (event) => { if (event.target === this.modal) close(); } } },
      h('section', { class: 'ui-fx-workers__modal', role: 'dialog', attrs: { 'aria-modal': 'true', 'aria-label': title } },
        h('header', { class: 'ui-fx-workers__modal-head' }, h('div', {}, h('span', { class: 'ui-computers__eyebrow', text: tr('FX WORKER') }), h('h2', { text: title }), subtitle ? h('p', { text: subtitle }) : null), h('button', { class: 'ui-computers__close', type: 'button', text: '×', attrs: { 'aria-label': tr('Fechar') }, on: { click: close } })), body));
    document.body.append(this.modal);
    return { body, close };
  }
  private closeModal(): void { this.modal?.remove(); this.modal = undefined; }
  private async sendWorker(workerId: string, action: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await fetch(`/api/fx-workers/${workerId}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const body = await res.json() as Record<string, unknown>;
    if (!res.ok || body.ok === false) throw new Error(typeof body.error === 'string' ? body.error : tr('O computador não conseguiu concluir a solicitação.'));
    return body;
  }
  private async request(id: string, action: string, data: Record<string, unknown>): Promise<void> {
    try { await this.sendWorker(id, action, data); setText(this.status, tr('Solicitação enviada ao Worker.')); await this.refresh(); }
    catch (e) { setText(this.status, e instanceof Error ? e.message : tr('A ação do Worker falhou.')); }
  }
  private async pickProject(worker: WorkerInfo, onChosen?: (path: string) => void): Promise<void> {
    const { body, close } = this.openModal(tr('Adicionar projeto'), tr('Escolha a pasta no computador {0}. Esse caminho ficará salvo neste navegador.', [worker.name]));
    const heading = h('div', { class: 'ui-fx-workers__location', text: tr('Localizando pastas…') });
    const error = h('p', { class: 'ui-fx-workers__modal-status', role: 'status' });
    const recent = h('div', { class: 'ui-fx-workers__recent' });
    const rows = h('div', { class: 'ui-fx-workers__folder-list' });
    const back = h('button', { class: 'ui-computers__refresh', type: 'button', text: tr('Voltar'), attrs: { disabled: true } }) as HTMLButtonElement;
    const choose = h('button', { class: 'ui-fx-workers__primary', type: 'button', text: tr('Usar esta pasta'), attrs: { disabled: true } }) as HTMLButtonElement;
    const footer = h('div', { class: 'ui-fx-workers__modal-actions' }, back, h('button', { class: 'ui-computers__refresh', type: 'button', text: tr('Cancelar'), on: { click: close } }), choose);
    body.append(heading, recent, rows, error, footer);
    let currentPath = '';
    const history: string[] = [];
    const load = async (path: string, push = true) => {
      setText(error, ''); rows.replaceChildren(); heading.classList.add('is-loading'); setText(heading, tr('Carregando pastas…'));
      try {
        const result = await this.sendWorker(worker.id, 'browse', { path: path || '@roots' }) as { path?: string; entries?: BrowseEntry[] };
        if (push && currentPath) history.push(currentPath);
        currentPath = result.path ?? '';
        setText(heading, currentPath || tr('Computadores disponíveis'));
        choose.disabled = !currentPath;
        back.disabled = !history.length;
        const entries = result.entries ?? [];
        if (!entries.length && currentPath) rows.append(h('p', { class: 'ui-fx-workers__empty', text: tr('Esta pasta não contém subpastas.') }));
        for (const entry of entries) rows.append(h('button', { class: 'ui-fx-workers__folder', type: 'button', on: { click: () => void load(entry.path) } },
          h('span', { class: 'ui-fx-workers__folder-icon', text: entry.kind === 'drive' ? '▰' : entry.kind === 'home' ? '⌂' : '▸', attrs: { 'aria-hidden': 'true' } }),
          h('span', {}, h('strong', { text: entry.name }), h('small', { text: entry.path }))));
      } catch (e) { setText(heading, currentPath || tr('Computadores disponíveis')); setText(error, `${e instanceof Error ? e.message : tr('Falha ao listar pastas.')} ${tr('Confira se o FX Worker deste PC está atualizado.')}`); }
      finally { heading.classList.remove('is-loading'); }
    };
    back.addEventListener('click', () => { const previous = history.pop(); if (previous !== undefined) void load(previous, false); });
    choose.addEventListener('click', () => { if (!currentPath) return; const path = currentPath; rememberProject(worker.id, path); close(); setText(this.status, tr('Projeto adicionado: {0}', [path])); void this.refresh(); onChosen?.(path); });
    const saved = loadProjects(worker.id);
    if (saved.length) {
      recent.append(h('strong', { text: tr('Usados recentemente') }));
      for (const item of saved.slice(0, 5)) recent.append(h('button', { class: 'ui-fx-workers__recent-item', type: 'button', text: projectDisplayName(worker.id, item.path), title: item.path, on: { click: () => { history.length = 0; void load(item.path, false); } } }));
    }
    await load('@roots', false);
  }
  private async catalog(worker: WorkerInfo, directory: string): Promise<ModelChoice[]> {
    const body = await this.sendWorker(worker.id, 'models', { directory });
    return Array.isArray(body.models) ? body.models as ModelChoice[] : [];
  }
  private async viewModels(worker: WorkerInfo): Promise<void> {
    const recent = loadProjects(worker.id)[0]?.path;
    if (!recent) return this.pickProject(worker, (path) => void this.showModels(worker, path));
    await this.showModels(worker, recent);
  }
  private async showModels(worker: WorkerInfo, directory: string): Promise<void> {
    const { body } = this.openModal(tr('Modelos disponíveis'), projectDisplayName(worker.id, directory));
    body.append(h('p', { class: 'ui-fx-workers__modal-status', text: tr('Consultando catálogo…') }));
    try {
      const rawModels = await this.catalog(worker, directory);
      const models = rawModels.map((model) => ({ ...model, cost: modelCost(model.cost) }));
      const groups = groupModelsByPrice(models);
      const free = groups.free; const paid = groups.paid; const unknown = groups.unknown;
      body.replaceChildren(h('div', { class: 'ui-fx-workers__catalog-summary' }, h('strong', { text: tr('{0} gratuitos', [free.length]) }), h('span', { text: tr('{0} pagos · {1} com preço desconhecido (bloqueados)', [paid.length, unknown.length]) })), this.modelGroup(tr('Gratuitos confirmados'), free, true), this.modelGroup(tr('Pagos · exigem autorização por tarefa'), paid, false), this.modelGroup(tr('Preço desconhecido · bloqueados'), unknown, false));
    } catch (e) { body.replaceChildren(h('p', { class: 'ui-fx-workers__modal-status', text: e instanceof Error ? e.message : tr('Não foi possível consultar os modelos.') })); }
  }
  private modelGroup(title: string, models: ModelChoice[], free: boolean): HTMLElement {
    return h('section', { class: 'ui-fx-workers__model-group' }, h('h3', { text: title }), ...(models.length ? models.map((model) => {
      const cost = modelCost(model.cost);
      const detail = free ? tr('Custo confirmado: zero') : cost ? tr('Entrada ${0} · saída ${1} por milhão de tokens', [cost.input ?? '—', cost.output ?? '—']) : tr('Preço desconhecido');
      return h('div', { class: 'ui-fx-workers__model-row' }, h('strong', { text: model.name ?? model.id }), h('small', { text: `${model.providerID} · ${detail}` }));
    }) : [h('p', { class: 'ui-fx-workers__empty', text: tr('Nenhum modelo nesta categoria.') })]));
  }
  private async composeTask(worker: WorkerInfo, project: string): Promise<void> {
    const { body, close } = this.openModal(tr('Nova tarefa'), `${projectDisplayName(worker.id, project)} · ${worker.name}`);
    body.append(h('p', { class: 'ui-fx-workers__modal-status', text: tr('Carregando modelos disponíveis…') }));
    let models: ModelChoice[] = [];
    let catalogError = '';
    try { models = await this.catalog(worker, project); }
    catch (e) { catalogError = e instanceof Error ? e.message : tr('Não foi possível consultar os modelos.'); }
    // Às vezes o OpenCode devolve o catálogo antes de preencher `cost`; tenta mais uma vez antes de bloquear tudo.
    if (models.length && !models.some((model) => modelCost(model.cost))) {
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      try { const again = await this.catalog(worker, project); if (again.length) models = again; } catch { /* mantém a primeira resposta */ }
    }
    const displayModels = models.map((model) => ({ ...model, cost: modelCost(model.cost) }));
    const groups = groupModelsByPrice(displayModels);
    const free = groups.free; const paid = groups.paid; const unknown = groups.unknown;
    const engineSelect = h('select', { class: 'ui-fx-workers__select', attrs: { 'aria-label': tr('Motor da tarefa') } }) as HTMLSelectElement;
    engineSelect.append(new Option(tr('OpenCode · API e modelos'), 'opencode'));
    const codexOption = new Option(worker.codex ? tr('Codex · usa o seu Plus') : tr('Codex · não detectado neste PC'), 'codex');
    codexOption.disabled = !worker.codex;
    engineSelect.append(codexOption);
    const claudeOption = new Option(worker.claude ? tr('Claude · CLI neste PC') : tr('Claude · não detectado neste PC'), 'claude');
    claudeOption.disabled = !worker.claude;
    engineSelect.append(claudeOption);
    const modeSelect = h('select', { class: 'ui-fx-workers__select', attrs: { 'aria-label': tr('Modo da tarefa') } }) as HTMLSelectElement;
    modeSelect.append(new Option(tr('Executar'), 'build'), new Option(tr('Planejar (read-only)'), 'plan'));
    modeSelect.value = 'build';
    modeSelect.disabled = !supportsMode(worker);
    const modeHint = supportsMode(worker) ? null : h('p', { class: 'ui-fx-workers__modal-status', text: tr('Atualize este Worker para 1.1.19 para usar Planejar/Executar.') });
    const modelProvider = h('select', { class: 'ui-fx-workers__select', attrs: { 'aria-label': tr('Filtrar por provedor'), title: tr('Filtrar modelos por provedor') } }) as HTMLSelectElement;
    modelProvider.append(new Option(tr('Todos os provedores'), ''));
    modelProvider.disabled = !displayModels.length;
    const modelSelect = h('select', { class: 'ui-fx-workers__select', attrs: { 'aria-label': tr('Modelo') } }) as HTMLSelectElement;
    const renderModelOptions = (preset?: { id: string; providerID: string }): void => {
      modelSelect.replaceChildren();
      const filtered = filterModels(displayModels, modelProvider.value);
      const visible = groupModelsByPrice(filtered);
      const addGroup = (label: string, list: DisplayModel[], disabled = false) => {
        if (!list.length) return;
        const group = document.createElement('optgroup'); group.label = label; modelSelect.append(group);
        for (const model of list) { const option = document.createElement('option'); option.value = `${model.providerID}\n${model.id}`; option.textContent = modelDisplayLabel(model); option.title = modelDisplayLabel(model); option.disabled = disabled; group.append(option); }
      };
      addGroup(tr('Gratuitos confirmados'), visible.free); addGroup(tr('Pagos · requerem autorização'), visible.paid); addGroup(tr('Preço desconhecido · bloqueados'), visible.unknown, true);
      if (preset) {
        const value = `${preset.providerID}\n${preset.id}`;
        if ([...modelSelect.options].some((option) => option.value === value)) modelSelect.value = value;
      }
    };
    const preferred = free.find((model) => /deepseek/i.test(`${model.id} ${model.name ?? ''}`)) ?? free[0];
    renderModelOptions(preferred ? { id: preferred.id, providerID: preferred.providerID } : undefined);
    modelProvider.addEventListener('change', () => { renderModelOptions(preferred ? { id: preferred.id, providerID: preferred.providerID } : undefined); sync(); });
    const paidConsent = h('label', { class: 'ui-fx-workers__paid-consent', hidden: true }, h('input', { type: 'checkbox', attrs: { 'aria-label': tr('Autorizo o custo deste modelo nesta tarefa') } }), h('span', { text: tr('Autorizo o custo deste modelo nesta tarefa.') })) as HTMLLabelElement;
    const paidCost = h('small', { class: 'ui-fx-workers__paid-cost', hidden: true });
    const engineHint = h('p', { class: 'ui-fx-workers__modal-status', hidden: true, text: tr('Codex usa o Codex/Plus instalado neste PC; o modelo e o nível vêm do catálogo do CLI.') });
    const providerField = h('label', { class: 'ui-fx-workers__field' }, h('span', { text: tr('OpenCode · provedor') }), modelProvider);
    const modelField = h('label', { class: 'ui-fx-workers__field' }, h('span', { text: tr('OpenCode · modelo') }), modelSelect);
    const recommendationNote = h('p', { class: 'ui-fx-workers__modal-status', text: pilotRecommendationNotice() });
    const codexModelSelect = h('select', { class: 'ui-fx-workers__select', attrs: { 'aria-label': tr('Modelo do Codex') } }) as HTMLSelectElement;
    const codexEffortSelect = h('select', { class: 'ui-fx-workers__select', attrs: { 'aria-label': tr('Nível de inteligência do Codex') } }) as HTMLSelectElement;
    const codexModelField = h('label', { class: 'ui-fx-workers__field', hidden: true }, h('span', { text: tr('Codex · modelo') }), codexModelSelect);
    const codexEffortField = h('label', { class: 'ui-fx-workers__field', hidden: true }, h('span', { text: tr('Codex · nível de inteligência') }), codexEffortSelect);
    const codexEffortHints: Record<string, string> = { minimal: tr('mínimo'), low: tr('mais econômico'), medium: tr('equilibrado'), high: tr('mais raciocínio'), xhigh: tr('extra alto'), max: tr('máximo'), ultra: tr('ultra') };
    let codexModels: NormalizedCodexModel[] = [];
    const fillCodexEfforts = (preferred?: string): void => {
      const chosen = codexModels.find((item) => item.id === realCodexModelId(codexModelSelect.value)) ?? codexModels[0];
      codexEffortSelect.replaceChildren(new Option(tr('Nível padrão'), ''));
      for (const level of chosen?.efforts ?? []) codexEffortSelect.append(new Option(`${level} · ${codexEffortHints[level] ?? level}`, level));
      codexEffortSelect.value = resolveModelEffort(chosen, preferred);
      codexEffortSelect.disabled = !(chosen?.efforts?.length);
    };
    codexModelSelect.addEventListener('change', () => fillCodexEfforts());
    if (worker.codex) {
      codexModelSelect.append(new Option(tr('Carregando modelos do Codex…'), ''));
      codexModelSelect.disabled = true;
      codexEffortSelect.disabled = true;
      void this.sendWorker(worker.id, 'codex-models', {}).then((body) => {
        codexModels = normalizeCodexModels(Array.isArray(body.models) ? body.models : []);
        const first = codexModels[0];
        codexModelSelect.replaceChildren(new Option(first ? `${tr('Padrão do Codex')} (${first.name}${first.defaultEffort ? ` · ${first.defaultEffort}` : ''})` : tr('Padrão do Codex'), ''));
        for (const item of codexModels) codexModelSelect.append(new Option(`${item.name} · ${item.id}`, item.id));
        codexModelSelect.value = '';
        fillCodexEfforts();
        codexModelSelect.disabled = !codexModels.length;
      }).catch((error) => {
        codexModelSelect.replaceChildren(new Option(error instanceof Error ? error.message : tr('Catálogo do Codex indisponível'), ''));
      });
    } else {
      codexModelSelect.append(new Option(tr('Codex não detectado neste PC'), ''));
      codexModelSelect.disabled = true;
      codexEffortSelect.disabled = true;
    }
    const claudeModelSelect = h('select', { class: 'ui-fx-workers__select', attrs: { 'aria-label': tr('Modelo do Claude') } }) as HTMLSelectElement;
    const claudeEffortSelect = h('select', { class: 'ui-fx-workers__select', attrs: { 'aria-label': tr('Nível de inteligência do Claude') } }) as HTMLSelectElement;
    const claudeModelField = h('label', { class: 'ui-fx-workers__field', hidden: true }, h('span', { text: tr('Claude · modelo') }), claudeModelSelect);
    const claudeEffortField = h('label', { class: 'ui-fx-workers__field', hidden: true }, h('span', { text: tr('Claude · nível de inteligência') }), claudeEffortSelect);
    let claudeModels: NormalizedCodexModel[] = [];
    const fillClaudeEfforts = (preferred?: string): void => {
      const chosen = claudeModels.find((item) => item.id === claudeModelSelect.value) ?? claudeModels[0];
      claudeEffortSelect.replaceChildren(new Option(tr('Nível padrão'), ''));
      for (const level of chosen?.efforts ?? []) claudeEffortSelect.append(new Option(`${level} · ${codexEffortHints[level] ?? level}`, level));
      claudeEffortSelect.value = resolveModelEffort(chosen, preferred);
      claudeEffortSelect.disabled = !(chosen?.efforts?.length);
    };
    claudeModelSelect.addEventListener('change', () => fillClaudeEfforts());
    if (worker.claude) {
      claudeModelSelect.append(new Option(tr('Carregando modelos do Claude.'), ''));
      claudeModelSelect.disabled = true;
      claudeEffortSelect.disabled = true;
      void this.sendWorker(worker.id, 'claude-models', {}).then((body) => {
        claudeModels = normalizeCodexModels(Array.isArray(body.models) ? body.models : []);
        const first = claudeModels[0];
        claudeModelSelect.replaceChildren(new Option(first ? `${tr('Padrão do Claude')} (${first.name}${first.defaultEffort ? ` · ${first.defaultEffort}` : ''})` : tr('Padrão do Claude'), ''));
        for (const item of claudeModels) claudeModelSelect.append(new Option(`${item.name} · ${item.id}`, item.id));
        claudeModelSelect.value = '';
        fillClaudeEfforts();
        claudeModelSelect.disabled = !claudeModels.length;
      }).catch((error) => {
        claudeModelSelect.replaceChildren(new Option(error instanceof Error ? error.message : tr('Catálogo do Claude indisponível'), ''));
      });
    } else {
      claudeModelSelect.append(new Option(tr('Claude não detectado neste PC'), ''));
      claudeModelSelect.disabled = true;
      claudeEffortSelect.disabled = true;
    }
    const reloadModels = h('button', {
      class: 'ui-computers__refresh',
      type: 'button',
      text: tr('Recarregar modelos'),
      on: { click: () => { close(); void this.composeTask(worker, project); } },
    });
    const catalogNote = catalogError
      ? h('div', { class: 'ui-fx-workers__modal-status' }, h('span', { text: catalogError }), reloadModels)
      : (!models.length
          ? h('div', { class: 'ui-fx-workers__modal-status' }, h('span', { text: tr('O catálogo não retornou modelos para este projeto.') }), reloadModels)
          : ((!free.length && !paid.length)
              ? h('div', { class: 'ui-fx-workers__modal-status' }, h('span', { text: tr('O catálogo veio sem preço confirmado. Recarregue ou use o motor Codex.') }), reloadModels)
              : (!free.length ? h('p', { class: 'ui-fx-workers__modal-status', text: tr('Este projeto não tem modelo gratuito confirmado. Para usar um pago, escolha-o e autorize o custo nesta tarefa.') }) : null)));
    const title = h('input', { class: 'ui-fx-workers__input', attrs: { type: 'text', maxlength: 100, placeholder: tr('Nome curto da tarefa'), 'aria-label': tr('Nome da tarefa') } }) as HTMLInputElement;
    const projectLabel = h('input', { class: 'ui-fx-workers__input', attrs: { type: 'text', maxlength: 24, placeholder: tr('Automático (deixe em branco para escolher um nome único)'), 'aria-label': tr('Nome do agente') } }) as HTMLInputElement;
    const prompt = h('textarea', { class: 'ui-fx-workers__textarea', attrs: { rows: 5, maxlength: 20000, placeholder: tr('O que você quer que o agente faça?'), 'aria-label': tr('Descrição da tarefa') } }) as HTMLTextAreaElement;
    const status = h('p', { class: 'ui-fx-workers__modal-status', role: 'status' });
    const submit = h('button', { class: 'ui-fx-workers__primary', type: 'button', text: tr('Iniciar tarefa'), attrs: { disabled: true } }) as HTMLButtonElement;
    const sync = () => {
      const codex = engineSelect.value === 'codex';
      const claude = engineSelect.value === 'claude';
      const nativeModel = codex || claude;
      providerField.hidden = nativeModel;
      modelField.hidden = nativeModel;
      recommendationNote.hidden = nativeModel;
      codexModelField.hidden = !codex;
      codexEffortField.hidden = !codex;
      claudeModelField.hidden = !claude;
      claudeEffortField.hidden = !claude;
      engineHint.hidden = !nativeModel;
      setText(engineHint, claude
        ? tr('Claude usa o Claude Code CLI instalado neste PC; o modelo e o nível vêm do catálogo do CLI.')
        : tr('Codex usa o Codex/Plus instalado neste PC; o modelo e o nível vêm do catálogo do CLI.'));
      if (catalogNote) catalogNote.hidden = nativeModel;
      const [providerID, modelID] = modelSelect.value.split('\n');
      const selected = displayModels.find((model) => model.providerID === providerID && model.id === modelID);
      const state = selected ? priceStateOf(selected) : undefined;
      const isPaid = !nativeModel && state === 'paid';
      const blocked = !nativeModel && state === 'unknown';
      paidConsent.hidden = !isPaid;
      paidCost.hidden = !isPaid;
      const input = paidConsent.querySelector('input')!;
      if (!isPaid) input.checked = false;
      const cost = modelCost(selected?.cost);
      setText(paidCost, isPaid ? tr('Preço indicado pelo catálogo · entrada ${0} e saída ${1} por milhão de tokens.', [cost?.input ?? '-', cost?.output ?? '-']) : '');
      submit.disabled = !prompt.value.trim() || (!nativeModel && (!selected || blocked || (isPaid && !input.checked)));
    };
    submit.addEventListener('click', async () => {
      const codex = engineSelect.value === 'codex';
      const claude = engineSelect.value === 'claude';
      const nativeModel = codex || claude;
      const [providerID, modelID] = modelSelect.value.split('\n');
      const model = displayModels.find((item) => item.id === modelID && item.providerID === providerID);
      if (!prompt.value.trim() || (!nativeModel && !model)) return;
      const isPaid = !nativeModel && !!model && priceStateOf(model) === 'paid';
      if (isPaid && !paidConsent.querySelector('input')!.checked) return;
      submit.disabled = true;
      setText(status, tr('Enviando tarefa ao computador.'));
      try {
        const agentName = projectLabel.value.trim();
        const common = { project, prompt: prompt.value.trim(), title: title.value.trim() || prompt.value.trim().slice(0, 80), ...(agentName ? { agentName } : {}) };
        const codexChoice = resolveCodexSelection(codexModels, codexModelSelect.value, codexEffortSelect.value);
        const claudeChoice = resolveCodexSelection(claudeModels, claudeModelSelect.value, claudeEffortSelect.value);
        const result = await this.sendWorker(worker.id, 'start', codex
          ? {
              ...common, engine: 'codex', mode: modeSelect.value,
              ...(codexChoice ? { modelID: codexChoice.modelID, effort: codexChoice.effort } : {}),
            }
          : claude
            ? {
                ...common, engine: 'claude', mode: modeSelect.value,
                ...(claudeChoice ? { modelID: claudeChoice.modelID, effort: claudeChoice.effort } : {}),
              }
            : { ...common, engine: 'opencode', mode: modeSelect.value, modelID, providerID, paidApproved: isPaid }) as { taskId?: string; agentName?: string };
        rememberProject(worker.id, project);
        close();
        setText(this.status, tr('Tarefa enviada para {0}.', [result.agentName || agentName || projectDisplayName(worker.id, project)]));
        await this.refresh();
      } catch (e) {
        setText(status, e instanceof Error ? e.message : tr('A tarefa não foi iniciada.'));
        submit.disabled = false;
      }
    });
    prompt.addEventListener('input', sync); engineSelect.addEventListener('change', sync); modelSelect.addEventListener('change', sync); claudeModelSelect.addEventListener('change', sync); claudeEffortSelect.addEventListener('change', sync); paidConsent.querySelector('input')!.addEventListener('change', sync);
    body.replaceChildren(
      h('div', { class: 'ui-fx-workers__chosen-project' }, h('span', { text: '⌂', attrs: { 'aria-hidden': 'true' } }), h('div', {}, h('strong', { text: projectDisplayName(worker.id, project) }), h('small', { text: project }))),
      h('label', { class: 'ui-fx-workers__field' }, h('span', { text: tr('Nome do agente') }), projectLabel),
      h('label', { class: 'ui-fx-workers__field' }, h('span', { text: tr('Motor') }), engineSelect),
      h('label', { class: 'ui-fx-workers__field' }, h('span', { text: tr('Modo') }), modeSelect),
      ...(modeHint ? [modeHint] : []),
      engineHint,
      providerField,
      modelField,
      recommendationNote,
      codexModelField,
      codexEffortField,
      claudeModelField,
      claudeEffortField,
      ...(catalogNote ? [catalogNote] : []),
      paidConsent, paidCost,
      h('label', { class: 'ui-fx-workers__field' }, h('span', { text: tr('Nome da tarefa · opcional') }), title),
      h('label', { class: 'ui-fx-workers__field' }, h('span', { text: tr('Instrução para o agente') }), prompt),
      status, h('div', { class: 'ui-fx-workers__modal-actions' }, h('button', { class: 'ui-computers__refresh', type: 'button', text: tr('Cancelar'), on: { click: close } }), submit));
    sync();
  }
  private async revoke(id: string): Promise<void> { if (!window.confirm('Revogar este Worker? Ele deixará de aceitar comandos do FX.')) return; const res = await fetch(`/api/fx-workers/${id}`, { method: 'DELETE' }); if (res.ok) await this.refresh(); }
}
