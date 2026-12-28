// Barra superior: marca, conexão, contadores, uso por conta e botões de controle.
import { access } from '../net/access';
import { SpawnPanel } from './spawn';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setAttr, setHidden, setText, setTitle, setVariant } from './dom';
import { formatDuration, formatInt, relativeTime } from './format';
import { FALLBACK_MARK, ICONS } from './icons';
import { getFxPresence } from './fx-presence';
import { computeCounters, isPresent, shellLine, shellWaitIn, shellWaitingAgents, waitingAgents, type Counters } from './model';
import { TIMELAPSE_ICONS } from './timelapse-icons';
import { focusPermission, nextPermissionAgent, permissionAgents } from './permission';
import { UsageCards } from './usage';
import { VersionChip } from './version';
import { wordmark } from './widgets';
import { intlLocale, tr } from '../../../shared/i18n';
import type { DeepSeekUsage } from '../../../shared/types';

interface CounterRefs {
  el: HTMLElement;
  value: HTMLElement;
  label: HTMLElement;
}

/** Contadores fixos: agentes, trabalhando e precisa de você são botões que vão até o próximo agente; shells fica ao lado, sempre visível. */
const COUNTERS: { key: Exclude<keyof Counters, 'shells'>; singular: string; plural: string; hint: string }[] = [
  { key: 'rooms', singular: tr('sala'), plural: tr('salas'), hint: tr('Salas abertas (uma por projeto)') },
  { key: 'agents', singular: tr('agente'), plural: tr('agentes'), hint: tr('Agentes no escritório (principais e subagentes)') },
  { key: 'working', singular: tr('trabalhando'), plural: tr('trabalhando'), hint: tr('Agentes processando um pedido agora') },
  { key: 'subagents', singular: tr('subagente'), plural: tr('subagentes'), hint: tr('Subagentes em atividade') },
  { key: 'waiting', singular: tr('precisa de você'), plural: tr('precisam de você'), hint: tr('Agentes esperando sua resposta no terminal') },
];
const WAITING_HINT = COUNTERS.find((c) => c.key === 'waiting')!.hint;
const AGENTS_HINT = COUNTERS.find((c) => c.key === 'agents')!.hint;
const WORKING_HINT = COUNTERS.find((c) => c.key === 'working')!.hint;
const NO_SHELLS = tr('Nenhum shell rodando no momento.');

/** "2.04" USD -> "US$ 2,04"; moeda desconhecida fica com o código da API. */
function formatDeepSeekBalance(b: { currency: string; total: string }): string {
  const n = Number(b.total);
  if (!Number.isFinite(n)) return `${b.total} ${b.currency}`;
  try {
    return new Intl.NumberFormat(intlLocale(), { style: 'currency', currency: b.currency }).format(n);
  } catch {
    return `${b.total} ${b.currency}`;
  }
}

export class TopBar implements UiComponent {
  readonly el: HTMLElement;
  private pill: HTMLElement;
  private pillText: HTMLElement;
  private demoBadge: HTMLElement;
  /** Linha de baixo da marca (conexão, versão, selos): o chip do FX World entra aqui (ui/index.ts). */
  private status: HTMLElement;
  private counters = new Map<keyof Counters, CounterRefs>();
  private shellsBtn: HTMLButtonElement;
  /** Próximo agente do botão de shells (cliques seguidos passam por todos, do que espera há mais tempo). */
  private shellCursor = 0;
  /** Próximos dos contadores Agentes/Trabalhando (cliques seguidos ciclam pela fila). */
  private agentCursor = 0;
  private workingCursor = 0;
  private usage: UsageCards;
  private openCodeQuick: HTMLButtonElement;
  private openCodeBalance: HTMLElement;
  private openCodeAction?: () => void;
  private version: VersionChip;
  private readonly gatewayRetry: HTMLButtonElement;
  private gatewayRetryAction?: () => void;
  private hadOpen = false;
  private sidebarBtn: HTMLButtonElement;
  private feedBtn: HTMLButtonElement;
  private timelapseBtn: HTMLButtonElement;
  readonly settingsBtn: HTMLButtonElement;
  /** Abre a janela do FX World (ao lado de Configurações); a janela decide quando ele aparece. */
  readonly worldBtn: HTMLButtonElement;
  private readonly spawnBtn: HTMLButtonElement;
  private readonly spawnPanel: SpawnPanel;
  /** Grupo dos botões de painéis (feed, FX World, configurações, ajuda); o histórico entra aqui (ui/index.ts). */
  readonly panelGroup: HTMLElement;

  constructor(private ctx: UiContext) {
    // Marca: usa o logo do projeto se existir; senão, o prédio em pixels.
    const mark = h('span', { class: 'ui-brand__mark' });
    const logo = h('img', { attrs: { src: '/assets/brand/fx-intelligence.png', alt: 'FX Intelligence', width: 120, height: 62, draggable: 'false' } });
    logo.addEventListener('error', () => {
      mark.innerHTML = FALLBACK_MARK;
    });
    // Logo customizada (maior que o 4x da marca em pixels): desenho liso, sem serrilhar.
    logo.addEventListener('load', () => logo.classList.toggle('is-smooth', logo.naturalWidth > 128));
    mark.append(logo);

    this.pillText = h('span', { class: 'ui-pill__text' });
    this.pill = h('span', { class: 'ui-pill', role: 'status', attrs: { 'aria-live': 'polite' } }, h('span', { class: 'ui-pill__dot' }), this.pillText);
    this.demoBadge = h('span', { class: 'ui-demo-badge', text: tr('Demonstração'), title: tr('Agentes de demonstração ligados (desligue em Configurações)'), hidden: true });

    const counterWrap = h('div', { class: 'ui-counters', role: 'group', attrs: { 'aria-label': tr('Resumo do escritório') } });
    for (const c of COUNTERS) {
      const value = h('span', { class: 'ui-counter__value', text: '0' });
      const label = h('span', { class: 'ui-counter__label', text: c.plural });
      let el: HTMLElement;
      if (c.key === 'waiting') {
        // Em telas pequenas o rótulo some e fica a mão levantada.
        const icon = h('span', { class: 'ui-counter__icon', attrs: { 'aria-hidden': 'true' } });
        icon.innerHTML = ICONS.hand;
        el = h('button', { class: 'ui-counter ui-counter--waiting', type: 'button', title: tr('{0}. Clique para ir até o primeiro.', [c.hint]), on: { click: () => this.focusFirstWaiting() } }, icon, value, label);
      } else if (c.key === 'agents' || c.key === 'working') {
        // Como na demonstração: Agentes e Trabalhando também são clicáveis e passam de agente em agente.
        const counterKey = c.key;
        el = h('button', { class: `ui-counter ui-counter--${counterKey}`, type: 'button', title: c.hint, on: { click: () => this.focusNextCounter(counterKey) } }, value, label);
      } else {
        el = h('div', { class: `ui-counter ui-counter--${c.key}`, title: c.hint }, value, label);
      }
      this.counters.set(c.key, { el, value, label });
      counterWrap.append(el);
    }

    // "⏳ N shells": entre os subagentes e o "precisa de você"; sempre visível (apagado quando não há shells).
    {
      const icon = h('span', { class: 'ui-counter__icon ui-hourglass', attrs: { 'aria-hidden': 'true' } });
      icon.innerHTML = ICONS.hourglass;
      const value = h('span', { class: 'ui-counter__value', text: '0' });
      const label = h('span', { class: 'ui-counter__label', text: 'shells' });
      this.shellsBtn = h(
        'button',
        { class: 'ui-counter ui-counter--shells', type: 'button', title: NO_SHELLS, attrs: { disabled: true }, on: { click: () => this.focusNextShell() } },
        icon,
        h('span', { class: 'ui-counter__stack' }, value, label),
      );
      this.counters.set('shells', { el: this.shellsBtn, value, label });
      counterWrap.insertBefore(this.shellsBtn, this.counters.get('waiting')!.el);
    }

    this.usage = new UsageCards(ctx);
    this.openCodeBalance = h('small', { class: 'ui-opencode-quick__balance', hidden: true });
    this.openCodeQuick = h('button', {
      class: 'ui-opencode-quick',
      type: 'button',
      title: tr('DeepSeek API: escolha um PC remoto, projeto e modelo. No notebook, use Selecionar agente e modelo.'),
      on: { click: () => this.openCodeAction?.() },
    }, h('span', { class: 'ui-opencode-quick__chip', text: 'D', attrs: { 'aria-hidden': 'true' } }),
    h('span', { class: 'ui-opencode-quick__copy' }, h('strong', { text: 'DeepSeek API' }), this.openCodeBalance));

    this.sidebarBtn = iconButton(ICONS.sidebar, tr('Painel lateral ( [ )'), () => ctx.togglePanel('sidebar'), 'ui-btn-sidebar');
    this.feedBtn = iconButton(ICONS.feed, tr('Feed de atividade ( ] )'), () => ctx.togglePanel('feed'), 'ui-btn-feed');
    this.timelapseBtn = iconButton(TIMELAPSE_ICONS.timelapse, tr('Timelapse: reproduzir o dia (L)'), () => ctx.toggleTimelapse(), 'ui-btn-timelapse');
    // FX World: escondido até a janela dele (ui/world/world-dialog.ts) dizer que há servidor do mundo configurado.
    this.worldBtn = iconButton(ICONS.city, tr('FX World'), () => ctx.toggleWorld(), 'ui-btn-world');
    this.worldBtn.setAttribute('aria-haspopup', 'dialog');
    this.worldBtn.hidden = true;
    this.settingsBtn = iconButton(ICONS.settings, tr('Configurações'), () => ctx.toggleSettings());
    this.settingsBtn.setAttribute('aria-haspopup', 'dialog');
    this.spawnPanel = new SpawnPanel(ctx);
    ctx.root.append(this.spawnPanel.el);
    this.spawnBtn = iconButton(ICONS.newAgent, tr('Novo agente: começa uma sessão do Claude Code no computador'), () => this.spawnPanel.toggle(this.spawnBtn), 'ui-btn-spawn');
    this.spawnBtn.setAttribute('aria-haspopup', 'dialog');
    this.spawnBtn.hidden = true;
    this.version = new VersionChip(ctx, this.settingsBtn);
    this.status = h('div', { class: 'ui-topbar__status' }, this.pill, this.version.el, this.demoBadge);
    this.gatewayRetry = h('button', {
      class: 'ui-topbar__retry', type: 'button', text: tr('Tentar novamente'), hidden: true,
      on: { click: () => void this.gatewayRetryAction?.() },
    });
    const viewGroup = h(
      'div',
      { class: 'ui-btn-group', role: 'group', attrs: { 'aria-label': tr('Câmera') } },
      iconButton(ICONS.overview, tr('Visão geral (O)'), () => ctx.camera('overview')),
      iconButton(ICONS.zoomOut, tr('Afastar (−)'), () => ctx.camera('zoomOut')),
      iconButton(ICONS.zoomIn, tr('Aproximar (+)'), () => ctx.camera('zoomIn')),
    );
    const panelGroup = h(
      'div',
      { class: 'ui-btn-group', role: 'group', attrs: { 'aria-label': tr('Painéis') } },
      this.spawnBtn,
      this.timelapseBtn,
      this.feedBtn,
      this.worldBtn,
      this.settingsBtn,
      iconButton(ICONS.help, tr('Ajuda (?)'), () => ctx.openHelp()),
    );
    this.panelGroup = panelGroup;

    this.el = h(
      'header',
      { class: 'ui-topbar', role: 'banner' },
      h(
        'div',
        { class: 'ui-topbar__left' },
        this.sidebarBtn,
        h(
          'div',
          { class: 'ui-brand' },
          mark,
          h('div', { class: 'ui-brand__text' }, wordmark(), this.status, this.gatewayRetry),
        ),
      ),
      counterWrap,
      this.usage.el,
      this.openCodeQuick,
      h('div', { class: 'ui-topbar__right' }, viewGroup, panelGroup),
    );
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => {
        const height = Math.ceil(this.el.getBoundingClientRect().height);
        if (height > 64) ctx.root.style.setProperty('--top-h', `${height}px`);
        else ctx.root.style.removeProperty('--top-h');
      }).observe(this.el);
    }
  }

  /** Acrescenta um selo à linha de status da marca, depois da versão (ex.: o chip do FX World). */
  addStatus(el: HTMLElement): void {
    this.status.append(el);
  }

  /** Botão "Tentar novamente" abaixo de "Conectado · vX.Y.Z": aparece quando o gateway dos Workers cai. */
  setGatewayRetry(visible: boolean, action?: () => void): void {
    this.gatewayRetry.hidden = !visible;
    if (action) this.gatewayRetryAction = action;
  }

  /** Ação do cartão OpenCode ao lado do Codex. */
  setOpenCodeAction(action: () => void): void {
    this.openCodeAction = action;
  }

  /** Botão Mundo (troca de cena), ao lado do Timelapse. */
  addSceneButton(btn: HTMLElement): void {
    this.panelGroup.insertBefore(btn, this.timelapseBtn);
  }

  /** Acrescenta um botão de janela própria (ex.: Meu dia) ao começo do grupo de painéis. */
  addPanelButton(btn: HTMLElement): void {
    this.panelGroup.prepend(btn);
  }

  /** Mantém os acessos principais à vista e os demais disponíveis no menu. */
  organizePanels(primary: ReadonlyArray<readonly [HTMLButtonElement, string]>): void {
    const secondary = [...this.panelGroup.children].filter((el): el is HTMLElement =>
      el instanceof HTMLElement && !primary.some(([button]) => button === el));
    const menu = h('details', { class: 'ui-header-menu' });
    const trigger = h('summary', { class: 'ui-header-menu__trigger', text: tr('Mais') });
    const items = h('div', { class: 'ui-header-menu__items' });
    const views = this.el.querySelector<HTMLElement>('.ui-topbar__right > .ui-btn-group:first-child');
    if (views) {
      views.classList.add('ui-header-menu__views');
      items.append(views);
    }
    for (const button of secondary) {
      if (button.classList.contains('ui-icon-btn')) {
        const label = button.getAttribute('aria-label') || button.title;
        if (label) button.append(h('span', { class: 'ui-header-menu__label', text: label }));
      }
      items.append(button);
    }
    items.addEventListener('click', (event) => {
      if ((event.target as Element).closest('button')) (menu as HTMLDetailsElement).open = false;
    });
    menu.append(trigger, items);
    menu.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        (menu as HTMLDetailsElement).open = false;
        trigger.focus();
      }
    });
    document.addEventListener('click', (event) => {
      if (!menu.contains(event.target as Node)) (menu as HTMLDetailsElement).open = false;
    });
    this.panelGroup.replaceChildren();
    for (const [button, label] of primary) {
      button.classList.add('ui-header-primary');
      if (button.classList.contains('ui-icon-btn')) {
        button.append(h('span', { class: 'ui-header-primary__label', text: label }));
      }
      this.panelGroup.append(button);
    }
    this.panelGroup.append(menu);
  }

  render(): void {
    const { store } = this.ctx;
    const snap = store.snapshot;

    // Conexão.
    const conn = store.connection;
    if (conn === 'open') this.hadOpen = true;
    const label =
      conn === 'open' ? tr('Conectado') : conn === 'mock' ? tr('Simulação') : conn === 'closed' ? tr('Desconectado') : this.hadOpen ? tr('Reconectando…') : tr('Conectando…');
    setText(this.pillText, label);
    setVariant(this.pill, 'is-', conn);
    setTitle(
      this.pill,
      conn === 'mock'
        ? tr('Dados simulados no navegador (?mock=1)')
        : conn === 'open'
          ? tr('Recebendo eventos do servidor em tempo real')
          : tr('Sem conexão com o servidor do FX Intelligence'),
    );
    setHidden(this.demoBadge, !(conn === 'open' && snap?.meta.demo));

    // Contadores.
    const now = this.ctx.now();
    const c = computeCounters(snap, now);
    const remote = getFxPresence();
    if (remote.length) {
      c.rooms += new Set(remote.map((agent) => `${agent.workerId}:${agent.project}`)).size;
      c.agents += remote.length;
      c.working += remote.filter((agent) => agent.state === 'working' || agent.state === 'starting').length;
      c.waiting += remote.filter((agent) => agent.state === 'waiting').length;
    }
    for (const def of COUNTERS) {
      const refs = this.counters.get(def.key)!;
      const n = c[def.key];
      setText(refs.value, formatInt(n));
      setText(refs.label, n === 1 ? def.singular : def.plural);
      setAttr(refs.el, 'aria-label', `${formatInt(n)} ${n === 1 ? def.singular : def.plural}`);
    }
    // Agentes/Trabalhando clicáveis: apagam quando não há ninguém na fila.
    const agentsBtn = this.counters.get('agents')!.el as HTMLButtonElement;
    agentsBtn.disabled = c.agents === 0;
    setTitle(agentsBtn, c.agents > 0 ? tr('{0}. Clique para ir até o próximo.', [AGENTS_HINT]) : AGENTS_HINT);
    const workingBtn = this.counters.get('working')!.el as HTMLButtonElement;
    workingBtn.disabled = c.working === 0;
    setTitle(workingBtn, c.working > 0 ? tr('{0}. Clique para ir até o próximo.', [WORKING_HINT]) : WORKING_HINT);
    const waiting = this.counters.get('waiting')!.el as HTMLButtonElement;
    waiting.classList.toggle('is-active', c.waiting > 0);
    waiting.disabled = c.waiting === 0;
    // Pedidos que dá para responder por aqui (hook de permissão: permissões e perguntas): a dica diz quantos.
    const answerable = permissionAgents(snap?.agents ?? []).length;
    waiting.classList.toggle('has-answer', answerable > 0);
    setTitle(
      waiting,
      answerable
        ? tr('{0}. {1} para responder por aqui: clique para ir até {2} (P).', [WAITING_HINT, answerable === 1 ? tr('1 pedido (permissão ou pergunta) dá') : tr('{0} pedidos (permissões ou perguntas) dão', [answerable]), answerable === 1 ? tr('ele') : tr('cada um')])
        : tr('{0}. Clique para ir até o primeiro.', [WAITING_HINT]),
    );
    this.renderShells(c.shells, now);

    this.usage.render();
    this.renderDeepSeek(snap?.meta.deepseek, now);
    this.version.render();
    setHidden(this.spawnBtn, !access().spawn || store.mock || store.replaying);

    this.sidebarBtn.setAttribute('aria-pressed', String(this.ctx.isPanelOpen('sidebar')));
    this.feedBtn.setAttribute('aria-pressed', String(this.ctx.isPanelOpen('feed')));
    this.timelapseBtn.setAttribute('aria-pressed', String(this.ctx.isTimelapseOpen()));
    setHidden(this.timelapseBtn, store.mock);
  }

  /** Saldo da DeepSeek API no atalho do topo (quando há chave configurada e o saldo foi lido). */
  private renderDeepSeek(usage: DeepSeekUsage | undefined, now: number): void {
    const balances = usage?.balances ?? [];
    const text = balances.map(formatDeepSeekBalance).join(' · ');
    setHidden(this.openCodeBalance, !text);
    setText(this.openCodeBalance, text ? tr('Saldo {0}', [text]) : '');
    const base = tr('DeepSeek API: escolha um PC remoto, projeto e modelo. No notebook, use Selecionar agente e modelo.');
    setTitle(
      this.openCodeQuick,
      text
        ? `${base}\n${tr('Saldo da DeepSeek API: {0}{1} (consultado {2})', [text, usage?.available ? '' : tr(' · sem créditos para usar agora'), relativeTime(usage!.fetchedAt, now)])}`
        : base,
    );
  }

  private renderShells(n: number, now: number): void {
    const refs = this.counters.get('shells')!;
    // Sempre visível como na demonstração; sem shells fica apagado e desabilitado.
    this.shellsBtn.disabled = n === 0;
    if (n === 0) {
      this.shellCursor = 0;
      setText(refs.value, '0');
      setText(refs.label, 'shells');
      setAttr(refs.el, 'aria-label', NO_SHELLS);
      setTitle(refs.el, NO_SHELLS);
      return;
    }
    const all = this.ctx.store.snapshot?.agents ?? [];
    const agents = shellWaitingAgents(all, now);
    setText(refs.value, formatInt(n));
    setText(refs.label, n === 1 ? 'shell' : 'shells');
    const who = agents.length === 1 ? agents[0].name : tr('{0} agentes', [formatInt(agents.length)]);
    setAttr(refs.el, 'aria-label', tr('{0} {1}; {2} esperando. Ir até o próximo.', [formatInt(n), n === 1 ? tr('shell rodando') : tr('shells rodando'), who]));
    // Dica: quem espera o quê, do que espera há mais tempo.
    const lines = agents.slice(0, 6).map((a) => {
      const w = shellWaitIn(a, all, now)!;
      return `${a.name}: ${shellLine(w, now).label} (${formatDuration(now - w.since)})`;
    });
    if (agents.length > 6) lines.push(tr('… e mais {0}', [agents.length - 6]));
    setTitle(refs.el, tr('Shells rodando: {0} terminar.\n{1}\nClique para ir até {2}.', [agents.length === 1 ? tr('o agente espera') : tr('os agentes esperam'), lines.join('\n'), agents.length > 1 ? tr('cada um') : tr('ele')]));
  }

  private focusNextShell(): void {
    const agents = shellWaitingAgents(this.ctx.store.snapshot?.agents ?? [], this.ctx.now());
    if (!agents.length) return;
    // Se o atual já está selecionado, passa para o próximo da fila.
    const sel = this.ctx.selection();
    let i = this.shellCursor % agents.length;
    if (sel?.type === 'agent' && agents[i].id === sel.id) i = (i + 1) % agents.length;
    this.shellCursor = i + 1;
    this.ctx.select({ type: 'agent', id: agents[i].id }, { focus: true });
  }

  /** Agentes/Trabalhando: cliques seguidos ciclam pelos agentes locais e depois pelas tarefas dos Workers. */
  private focusNextCounter(kind: 'agents' | 'working'): void {
    const now = this.ctx.now();
    const all = this.ctx.store.snapshot?.agents ?? [];
    const local = all.filter((a) => isPresent(a) && (kind === 'agents' || (a.status === 'working' && !shellWaitIn(a, all, now))));
    const remote = getFxPresence().filter((a) => kind === 'agents' || a.state === 'working' || a.state === 'starting');
    type Target = { agentId: string } | { workerId: string; taskId: string };
    const targets: Target[] = [
      ...local.map((a): Target => ({ agentId: a.id })),
      ...remote.map((a): Target => ({ workerId: a.workerId, taskId: a.taskId })),
    ];
    if (!targets.length) return;
    const cursor = kind === 'agents' ? this.agentCursor : this.workingCursor;
    const sel = this.ctx.selection();
    let i = cursor % targets.length;
    const current = targets[i];
    if (sel?.type === 'agent' && 'agentId' in current && current.agentId === sel.id) i = (i + 1) % targets.length;
    if (kind === 'agents') this.agentCursor = i + 1;
    else this.workingCursor = i + 1;
    const target = targets[i];
    if ('agentId' in target) this.ctx.select({ type: 'agent', id: target.agentId }, { focus: true });
    else window.dispatchEvent(new CustomEvent('hub:open-task', { detail: { workerId: target.workerId, taskId: target.taskId } }));
  }

  private focusFirstWaiting(): void {
    // Quem tem pedido para responder pelo escritório vem antes (cliques seguidos passam por todos).
    const agents = this.ctx.store.snapshot?.agents ?? [];
    const sel = this.ctx.selection();
    const next = nextPermissionAgent(agents, sel?.type === 'agent' ? sel.id : undefined);
    if (next) return focusPermission(this.ctx, next.id);
    const first = waitingAgents(agents)[0];
    if (first) this.ctx.select({ type: 'agent', id: first.id }, { focus: true });
    // Sem ninguém local esperando, o próximo da fila pode ser uma tarefa de Worker aguardando aprovação.
    const remoteWaiting = getFxPresence().find((a) => a.state === 'waiting');
    if (remoteWaiting) {
      window.dispatchEvent(new CustomEvent('hub:open-task', { detail: { workerId: remoteWaiting.workerId, taskId: remoteWaiting.taskId } }));
    }
  }
}
