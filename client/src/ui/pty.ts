// Terminal interativo: janela flutuante com o Claude Code rodando de verdade (pty no servidor, xterm.js aqui).
// Ao contrário do terminal ao vivo (ui/terminal.ts, que mostra a conversa), aqui dá para digitar, responder e encerrar.
// Sessão aberta noutro terminal (ex.: Windows Terminal) abre primeiro no terminal ao vivo, com "Assumir daqui";
// esta janela só mostra o aviso de "em outro terminal" quando o terminal ao vivo está desligado. As abas trocam
// entre os agentes do mesmo projeto; as duas janelas se revezam no mesmo lugar.
// As teclas não vazam para os atalhos do escritório (T, P, M, Esc...): Esc, por exemplo, interrompe o Claude.
// F6 alterna o foco entre o terminal e a barra da janela; com o foco fora do terminal, Esc fecha a janela, e o foco
// volta para quem a abriu.
// Fechar a janela não encerra a sessão; "Encerrar" encerra.
import type { AgentInfo, PtyInfo } from '../../../shared/types';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setHidden, setText } from './dom';
import { ICONS } from './icons';
import { maximizeButton, Movable } from './movable';
import { closePty, createPty, createShell, stopAgent, takeoverAgent } from './ptyapi';
import type { PaneLink, PtyPane } from './ptypane';
import { TermActions } from './termactions';
import { TermTabs } from './termtabs';
import { createAccountChip, updateAccountChip } from './widgets';
import { tr } from '../../../shared/i18n';

/** O que a gaveta e os atalhos usam do terminal interativo. */
export interface PtyControl {
  /** Recurso ligado (fora do Docker, com node-pty e acesso local). */
  readonly enabled: boolean;
  /** Por que está desligado. */
  readonly reason: string;
  /** Terminal interativo rodando deste agente. */
  ptyOf(agentId: string): PtyInfo | undefined;
  /** Agente aberto na janela (com pty ou aberto noutro terminal). */
  readonly agentId: string | null;
  readonly isOpen: boolean;
  /** Abre a janela no agente: o pty dele ou, se a sessão roda noutro terminal, a oferta de assumir. */
  openAgent(agentId: string): void;
  close(): void;
  takeover(agentId: string): Promise<void>;
  newSession(cwd: string, account?: string): Promise<void>;
  /** Shell do sistema na pasta (não depende do Claude Code). */
  newShell(cwd: string): Promise<void>;
  stop(agentId: string): Promise<void>;
}

export class PtyPanel implements UiComponent, PtyControl {
  readonly el: HTMLElement;
  private pane: PtyPane | null = null;
  private loading: Promise<PtyPane> | null = null;
  private info: PtyInfo | null = null;
  /** Agente aberto noutro terminal (sem pty aqui), mostrado com "Assumir daqui". */
  private external: string | null = null;
  private screen: HTMLElement;
  private away: HTMLElement;
  private awayTitle: HTMLElement;
  private nameEl: HTMLElement;
  private accEl: HTMLElement;
  private roomEl: HTMLElement;
  private stateEl: HTMLElement;
  private actions: TermActions;
  private tabs: TermTabs;
  private movable: Movable;
  /** Avisado quando a janela aparece (o terminal ao vivo fecha: a janela é uma só). */
  onShow: (() => void) | null = null;
  /** Agente a selecionar quando aparecer no snapshot (sessão recém-aberta ou assumida). */
  private pendingSelect: string | null = null;
  /** O pty aberto já apareceu no snapshot (se sumir de lá depois, o servidor não o tem mais: ex., reiniciou). */
  private seen = false;
  private link: PaneLink = 'live';
  /** Quem abriu a janela: recebe o foco de volta ao fechar. */
  private opener: HTMLElement | null = null;
  private closeBtn: HTMLElement;
  private tools: HTMLElement;
  private status: HTMLElement;
  private searchBar: HTMLElement;
  private searchInput: HTMLInputElement;
  private searchCount: HTMLElement;

  constructor(private ctx: UiContext) {
    const icon = h('span', { class: 'ui-term__icon', attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = ICONS.terminal;
    this.accEl = createAccountChip('sm');
    this.nameEl = h('strong', { class: 'ui-term__name' });
    this.roomEl = h('span', { class: 'ui-term__room' });
    this.stateEl = h('span', { class: 'ui-pty__state', role: 'status' });
    this.actions = new TermActions(ctx, this, false, async () => {
      if (this.info) await closePty(this.info.id);
    });
    this.tabs = new TermTabs(ctx);
    const tool = (text: string, title: string, onClick: () => void): HTMLButtonElement =>
      h('button', { class: 'ui-pty__tool', type: 'button', text, title, on: { click: onClick } }) as HTMLButtonElement;
    this.tools = h('div', { class: 'ui-pty__tools' },
      tool('Codex', tr('Rodar o Codex nesta pasta'), () => this.run('codex')),
      tool('OpenCode', tr('Rodar o OpenCode nesta pasta'), () => this.run('opencode')),
      h('span', { class: 'ui-pty__sep' }),
      tool(tr('Buscar'), tr('Buscar na tela (Ctrl+F)'), () => this.openSearch()),
      tool(tr('Copiar caminho'), tr('Copiar a pasta do terminal'), () => this.copyCwd()),
      tool(tr('Copiar tudo'), tr('Copiar toda a tela do terminal'), () => this.copyAll()),
      tool(tr('Limpar'), tr('Limpar a tela'), () => this.pane?.clear()),
      tool('-', tr('Diminuir a fonte'), () => this.zoom(-1)),
      tool('+', tr('Aumentar a fonte'), () => this.zoom(1)),
    );
    this.searchInput = h('input', {
      class: 'ui-pty__search-input',
      type: 'search',
      attrs: { 'aria-label': tr('Buscar no terminal'), placeholder: tr('Buscar na tela'), spellcheck: 'false' },
    }) as HTMLInputElement;
    this.searchCount = h('span', { class: 'ui-pty__search-count', role: 'status' });
    const searchBtn = (text: string, title: string, onClick: () => void): HTMLButtonElement =>
      h('button', { class: 'ui-pty__tool', type: 'button', text, title, on: { click: onClick } }) as HTMLButtonElement;
    this.searchBar = h(
      'div',
      { class: 'ui-pty__search', hidden: true },
      this.searchInput,
      this.searchCount,
      searchBtn('↑', tr('Ocorrência anterior (Shift+Enter)'), () => this.runSearch(false)),
      searchBtn('↓', tr('Próxima ocorrência (Enter)'), () => this.runSearch(true)),
      searchBtn('✕', tr('Fechar a busca (Esc)'), () => this.closeSearch()),
    );
    // Enter/Shift+Enter andam entre as ocorrências; Esc fecha só a busca (não a janela).
    this.searchInput.addEventListener('input', () => {
      this.pane?.clearSearch();
      this.runSearch(true);
    });
    this.searchInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        this.runSearch(!e.shiftKey);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeSearch();
      }
    });
    this.status = h('span', { class: 'ui-pty__statusline' });
    const close = (this.closeBtn = iconButton(ICONS.close, tr('Fechar a janela (a sessão continua rodando)'), () => this.close(), 'ui-icon-btn--sm ui-term__close'));
    const bar = h(
      'div',
      { class: 'ui-term__bar' },
      icon,
      h('span', { class: 'ui-term__kind', text: tr('terminal') }),
      h('div', { class: 'ui-term__who' }, this.accEl, this.nameEl, this.roomEl),
      this.stateEl,
      h('span', { class: 'ui-pty__live', text: tr('interativo') }),
      this.actions.el,
      maximizeButton(() => this.movable, () => requestAnimationFrame(() => this.pane?.refit(true))),
      close,
    );
    this.screen = h('div', { class: 'ui-pty__body' });
    this.awayTitle = h('p', { class: 'ui-pty__away-title' });
    this.away = h(
      'div',
      { class: 'ui-pty__away', hidden: true },
      h('strong', { text: tr('Esta sessão está aberta em outro terminal') }),
      this.awayTitle,
      h('p', { class: 'ui-muted', text: tr('Use "Assumir daqui" (no topo) para encerrar lá e continuar a mesma conversa nesta janela, podendo digitar.') }),
    );
    this.el = h('section', { class: 'ui-term ui-pty', role: 'dialog', hidden: true, attrs: { 'aria-label': tr('Terminal') } }, bar, this.tabs.el, this.tools, this.searchBar, this.screen, this.status, this.away);
    // Teclas digitadas no terminal são do Claude Code, não dos atalhos do escritório.
    this.el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      // Fora do terminal (na barra, nas abas): Esc fecha a janela; F6 volta ao terminal.
      if (e.ctrlKey || e.metaKey || e.altKey || this.pane?.el.contains(e.target as Node)) return;
      // Esc dentro da busca fecha só a busca (tratado no próprio campo).
      if (this.searchBar.contains(e.target as Node)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      } else if (e.key === 'F6' && this.info && !this.screen.hidden) {
        e.preventDefault();
        this.pane?.focus();
      }
    });
    this.movable = new Movable(this.el, bar, { key: 'fx-intelligence.move.term', enabled: () => !ctx.isNarrow(), onMove: () => this.pane?.refit(true) });
    this.el.addEventListener('keyup', (e) => e.stopPropagation());
  }

  get enabled(): boolean {
    return !!this.ctx.store.snapshot?.meta.pty?.enabled && !this.ctx.store.replaying;
  }

  get reason(): string {
    if (this.ctx.store.replaying) return tr('Sem terminal no timelapse');
    return this.ctx.store.snapshot?.meta.pty?.reason ?? tr('Terminal interativo desligado');
  }

  get isOpen(): boolean {
    return this.info !== null || this.external !== null;
  }

  get agentId(): string | null {
    return this.info?.agentId ?? this.external;
  }

  ptyOf(agentId: string): PtyInfo | undefined {
    return this.ctx.store.snapshot?.ptys?.find((p) => p.agentId === agentId && p.exitedAt === undefined);
  }

  openAgent(agentId: string): void {
    const p = this.ptyOf(agentId);
    if (p) return this.show(p);
    this.pane?.detach();
    this.info = null;
    this.external = agentId;
    this.reveal();
    this.render();
    this.ctx.invalidate();
  }

  close(): void {
    if (!this.isOpen) return;
    const hadFocus = this.el.contains(document.activeElement) || document.activeElement === document.body;
    this.pane?.detach();
    this.info = null;
    this.external = null;
    this.el.hidden = true;
    const opener = this.opener;
    this.opener = null;
    if (hadFocus && opener?.isConnected) opener.focus({ preventScroll: true });
    this.ctx.invalidate();
  }

  async takeover(agentId: string): Promise<void> {
    const p = await takeoverAgent(agentId);
    if (p) this.show(p, true);
  }

  async newSession(cwd: string, account?: string): Promise<void> {
    const p = await createPty(cwd, account);
    if (p) this.show(p, true);
  }

  async newShell(cwd: string): Promise<void> {
    const p = await createShell(cwd);
    if (p) this.show(p, true);
  }

  private run(cmd: string): void {
    this.pane?.pasteText(`${cmd}\r`);
  }

  private copyCwd(): void {
    if (this.info) void navigator.clipboard?.writeText(this.info.cwd).catch(() => undefined);
  }

  private copyAll(): void {
    const text = this.pane?.copyAll();
    if (text) void navigator.clipboard?.writeText(text).catch(() => undefined);
  }

  private zoom(delta: number): void {
    const size = this.pane?.zoom(delta);
    if (size) this.saveFontSize(size);
  }

  /** Volta a fonte ao padrão (Ctrl+0). */
  private resetFont(): void {
    const size = this.pane?.setFontSize(14);
    if (size) this.saveFontSize(size);
  }

  private saveFontSize(size: number): void {
    try { localStorage.setItem('fx.term.fontSize', String(size)); } catch { /* preferência opcional */ }
    this.renderStatus();
  }

  private openSearch(): void {
    this.searchBar.hidden = false;
    this.searchInput.focus();
    this.searchInput.select();
    if (this.searchInput.value) this.runSearch(true);
  }

  private closeSearch(): void {
    this.searchBar.hidden = true;
    this.searchInput.value = '';
    this.searchCount.textContent = '';
    this.pane?.clearSearch();
    this.pane?.focus();
  }

  private runSearch(forward: boolean): void {
    const query = this.searchInput.value.trim();
    if (!query) {
      this.pane?.clearSearch();
      this.searchCount.textContent = '';
      return;
    }
    const result = this.pane?.search(query, forward);
    this.searchCount.textContent = !result || !result.total ? tr('sem resultado') : `${result.index}/${result.total}`;
  }

  private renderStatus(): void {
    const info = this.info;
    if (!info) { this.status.textContent = ''; return; }
    const provider = info.kind === 'shell' ? 'PowerShell' : 'Claude Code';
    const state = this.link === 'reconnecting' ? tr('reconectando') : info.exitedAt !== undefined ? tr('encerrado') : tr('interativo');
    this.status.textContent = `${provider} · ${info.cwd} · PID ${info.pid} · ${state}`;
  }

  async stop(agentId: string): Promise<void> {
    await stopAgent(agentId);
    this.ctx.announce(tr('Sessão encerrada.'));
  }

  render(): void {
    if (this.external) return this.renderExternal(this.external);
    const info = this.info;
    if (!info) return;
    // A lista do snapshot traz o estado mais novo (encerrado, código de saída).
    const snap = this.ctx.store.snapshot;
    const fresh = snap?.ptys?.find((p) => p.id === info.id);
    if (fresh) this.info = fresh;
    if (fresh) this.seen = true;
    const cur = this.info ?? info;
    // Sumiu do servidor (reiniciou sem retomar, ou a ligação não volta): conta como encerrado.
    const gone = (this.seen && !!snap && !fresh) || this.link === 'lost';
    const agent: AgentInfo | undefined = this.ctx.agent(cur.agentId);
    if (agent && this.pendingSelect === cur.agentId) {
      this.pendingSelect = null;
      this.ctx.select({ type: 'agent', id: agent.id });
    }
    setText(this.nameEl, agent?.name ?? (cur.kind === 'shell' ? tr('Terminal') : 'Claude Code'));
    updateAccountChip(this.accEl, this.ctx.account(cur.account), cur.account);
    // Sem título da conversa: o nome da sala (o caminho inteiro espremia o nome do agente).
    const room = agent ? this.ctx.store.room(agent.roomId) : undefined;
    setText(this.roomEl, agent?.title ?? room?.name ?? folderName(cur.cwd));
    const ended = cur.exitedAt !== undefined || gone;
    setText(
      this.stateEl,
      ended ? tr('encerrado') : this.link === 'reconnecting' ? tr('reconectando…') : agent || cur.kind === 'shell' ? '' : cur.resumed ? tr('retomando…') : tr('iniciando…'),
    );
    this.actions.withTakeover = false;
    this.actions.render(ended ? null : (agent ?? null));
    this.tabs.render(agent ? agent.id : null);
    this.setMode(false);
    this.renderStatus();
  }

  /** Sessão aberta noutro terminal: quem é, do que se trata e o "Assumir daqui". */
  private renderExternal(id: string): void {
    // Assumida (por aqui ou por outra aba do navegador): vira o terminal de verdade.
    const own = this.ptyOf(id);
    if (own) return this.show(own);
    const agent = this.ctx.agent(id);
    setText(this.nameEl, agent?.name ?? tr('Agente'));
    if (agent) updateAccountChip(this.accEl, this.ctx.account(agent.account), agent.account);
    const room = agent ? this.ctx.store.room(agent.roomId) : undefined;
    setText(this.roomEl, room?.name ?? '');
    setText(this.stateEl, agent ? tr('em outro terminal') : tr('saiu do escritório'));
    setText(this.awayTitle, agent?.title ?? '');
    setHidden(this.awayTitle, !agent?.title);
    this.actions.withTakeover = true;
    this.actions.render(agent ?? null);
    this.tabs.render(agent ? id : null);
    this.setMode(true);
  }

  private setMode(away: boolean): void {
    setHidden(this.away, !away);
    setHidden(this.screen, away);
    this.el.classList.toggle('is-away', away);
  }

  private reveal(): void {
    if (this.el.hidden) {
      this.movable.restore();
      const active = document.activeElement;
      this.opener = active instanceof HTMLElement && active !== document.body && !this.el.contains(active) ? active : null;
    }
    this.el.hidden = false;
    this.onShow?.();
  }

  private show(p: PtyInfo, fresh = false): void {
    if (this.info?.id !== p.id) {
      this.seen = false;
      this.link = 'live';
    }
    this.info = p;
    this.external = null;
    if (fresh) this.pendingSelect = p.agentId;
    this.reveal();
    this.render();
    void this.ensurePane().then((pane) => {
      if (this.info?.id !== p.id) return;
      pane.attach(p.id);
      requestAnimationFrame(() => {
        pane.refit(true);
        pane.focus();
      });
    });
    this.ctx.invalidate();
  }

  private ensurePane(): Promise<PtyPane> {
    if (this.pane) return Promise.resolve(this.pane);
    this.loading ??= import('./ptypane').then(({ PtyPane }) => {
      this.pane = new PtyPane(
        () => this.ctx.invalidate(),
        (link) => {
          this.link = link;
          this.render();
        },
        () => this.closeBtn.focus(),
      );
      this.screen.append(this.pane.el);
      this.pane.onSearch = () => this.openSearch();
      this.pane.onZoomKey = (delta) => (delta === 'reset' ? this.resetFont() : this.zoom(delta));
      const saved = Number(localStorage.getItem('fx.term.fontSize'));
      if (Number.isFinite(saved) && saved >= 10 && saved <= 24) this.pane.setFontSize(saved);
      return this.pane;
    });
    return this.loading;
  }
}

/** Último pedaço do caminho (Windows ou POSIX). */
function folderName(cwd: string): string {
  return cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
}
