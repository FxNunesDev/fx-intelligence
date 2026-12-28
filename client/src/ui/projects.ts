import { PANEL_ICONS } from './panel-icons';
// Painel PROJETOS: busca, filtros, indicadores, detalhes, edição,
// confirmação humana de projeto/local, estado, revisão de duplicidades e auditoria.
// Toda validação/persistência fica no servidor local; com a flag desligada o painel só mostra o aviso.
import {
  PROJECT_KINDS,
  PROJECT_LOCATION_ROLES,
  type CatalogComputer,
  type DuplicateGroupView,
  type ProjectCatalogView,
  type ProjectDuplicateDecisionKind,
  type ProjectLocation,
  type ProjectLocationRole,
  type ProjectStatus,
} from '../../../shared/project-catalog';
import { tr } from '../../../shared/i18n';
import { duplicateReviewHints, type DuplicateReviewHint, type ProjectReviewItem, type ProjectReviewReason } from '../../../shared/project-review';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setText } from './dom';
import {
  PROJECT_ACTOR_STORAGE_KEY,
  actorLabel,
  auditActionLabel,
  buildCatalogQueryUrl,
  buildDecisionPayload,
  buildLocationEditPayload,
  buildProjectEditPayload,
  canActivateProject,
  cleanActor,
  computerLabel,
  decisionLabel,
  DEFAULT_PROJECT_QUERY,
  directorDisplay,
  duplicateKindLabel,
  duplicatePendingCount,
  formatDateTime,
  kindLabel,
  locationEditForm,
  locationSummary,
  originLabel,
  projectEditForm,
  projectIndicators,
  statusLabel,
  type LinkedAutomation,
  type ProjectComputersResponse,
  type ProjectDetailResponse,
  type ProjectDuplicatesResponse,
  type ProjectListResponse,
  type ProjectQueryState,
} from './projects-model';

interface DuplicateDraft {
  note: string;
  sourceId: string;
  targetId: string;
}

function loadStoredActor(): string {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(PROJECT_ACTOR_STORAGE_KEY) ?? '' : '';
  } catch {
    return '';
  }
}

function storeActor(value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(PROJECT_ACTOR_STORAGE_KEY, value);
  } catch {
    // Preferência local opcional.
  }
}

function optionEl(label: string, value: string): HTMLOptionElement {
  const opt = h('option', { text: label, attrs: { value } });
  opt.value = value;
  return opt;
}

function setOptions(select: HTMLSelectElement, items: Array<{ label: string; value: string }>, value: string): void {
  select.replaceChildren(...items.map((item) => optionEl(item.label, item.value)));
  select.value = items.some((item) => item.value === value) ? value : (items[0]?.value ?? '');
}

function textInput(name: string, value: string, placeholder = '', multiline = false): HTMLInputElement | HTMLTextAreaElement {
  const attrs = { name, 'data-field': name, placeholder, 'aria-label': placeholder || name };
  return multiline
    ? h('textarea', { class: 'ui-projects__input ui-projects__textarea', attrs: { ...attrs, rows: 2 } })
    : h('input', { class: 'ui-projects__input', type: 'text', attrs });
}

function field(label: string, control: HTMLElement): HTMLElement {
  return h('label', { class: 'ui-projects__field' }, h('span', { text: label }), control);
}

function badge(text: string, tone = ''): HTMLElement {
  return h('span', { class: `ui-projects__badge${tone ? ` is-${tone}` : ''}`, text });
}

export class ProjectsPanel implements UiComponent {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private readonly workspace: HTMLElement;
  private readonly statusLine: HTMLElement;
  private readonly feedback: HTMLElement;
  private readonly actorInput: HTMLInputElement;
  private readonly refreshBtn: HTMLButtonElement;
  private readonly indicators: HTMLElement;
  private readonly tabsBar: HTMLElement;
  private readonly tabProjects: HTMLButtonElement;
  private readonly tabDuplicates: HTMLButtonElement;
  private readonly tabReview: HTMLButtonElement;
  private readonly reviewPane: HTMLElement;
  private reviewItems: ProjectReviewItem[] = [];
  private reviewUnavailable = false;
  private readonly filters: HTMLElement;
  private readonly searchInput: HTMLInputElement;
  private readonly statusSelect: HTMLSelectElement;
  private readonly kindSelect: HTMLSelectElement;
  private readonly computerSelect: HTMLSelectElement;
  private readonly directorSelect: HTMLSelectElement;
  private readonly flagAutomation: HTMLInputElement;
  private readonly flagKnowledge: HTMLInputElement;
  private readonly flagUnconfirmed: HTMLInputElement;
  private readonly flagAuthorized: HTMLInputElement;
  private readonly projectsPane: HTMLElement;
  private readonly listPane: HTMLElement;
  private readonly detailPane: HTMLElement;
  private readonly duplicatesPane: HTMLElement;

  private enabled = false;
  private loading = false;
  private seq = 0;
  private projects: ProjectCatalogView[] = [];
  private counts = { active: 0, inactive: 0, archived: 0, unconfirmed: 0 };
  private total = 0;
  private duplicatesPending = 0;
  private duplicates: DuplicateGroupView[] = [];
  private computers: CatalogComputer[] = [];
  private selectedId: string | null = null;
  private detail: ProjectDetailResponse | null = null;
  private tab: 'projects' | 'duplicates' | 'review' = 'projects';
  private query: ProjectQueryState = { ...DEFAULT_PROJECT_QUERY };
  private searchTimer: number | null = null;
  private editingProject = false;
  private editingLocationId: string | null = null;
  private readonly duplicateDrafts = new Map<string, DuplicateDraft>();

  constructor(private readonly ctx: UiContext) {
    this.button = h('button', {
      class: 'ui-btn-projects', type: 'button', title: tr('Projetos — Cadastro Central'),
      attrs: { 'aria-label': tr('Projetos'), 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
      on: { click: () => void this.toggle() },
    });
    const icon = h('span', { class: 'ui-btn-projects__icon', attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = PANEL_ICONS.projects;
    this.button.append(icon, h('span', { class: 'ui-btn-projects__label', text: tr('Projetos') }));

    const close = h('button', { class: 'ui-projects__close', type: 'button', text: '×', attrs: { 'aria-label': tr('Fechar Projetos') }, on: { click: () => this.close() } });
    this.actorInput = h('input', {
      class: 'ui-projects__input ui-projects__actor', type: 'text',
      attrs: { 'data-role': 'actor', placeholder: tr('Operador (obrigatório para editar/confirmar)'), 'aria-label': tr('Operador') },
    });
    this.actorInput.value = loadStoredActor();
    this.actorInput.addEventListener('input', () => storeActor(this.actorInput.value));
    this.refreshBtn = h('button', { class: 'ui-projects__btn ui-projects__btn--primary', type: 'button', text: tr('Atualizar'), attrs: { 'data-action': 'refresh' }, on: { click: () => void this.refreshAll(false) } });
    this.statusLine = h('p', { class: 'ui-projects__status', role: 'status', attrs: { 'aria-live': 'polite' }, text: tr('Carregando projetos…') });
    this.feedback = h('p', { class: 'ui-projects__feedback', role: 'status', attrs: { 'aria-live': 'polite' }, hidden: true });
    this.indicators = h('div', { class: 'ui-projects__indicators', attrs: { 'data-role': 'indicators' } });

    this.tabProjects = h('button', { class: 'ui-projects__tab', type: 'button', text: tr('Projetos'), attrs: { 'data-action': 'tab-projects' }, on: { click: () => this.setTab('projects') } });
    this.tabDuplicates = h('button', { class: 'ui-projects__tab', type: 'button', text: tr('Duplicidades'), attrs: { 'data-action': 'tab-duplicates' }, on: { click: () => this.setTab('duplicates') } });
    this.tabReview = h('button', { class: 'ui-projects__tab', type: 'button', text: tr('Fila de revisão'), attrs: { 'data-action': 'tab-review' }, on: { click: () => this.setTab('review') } });
    this.tabsBar = h('div', { class: 'ui-projects__tabs', role: 'group', attrs: { 'aria-label': tr('Seções do cadastro') } }, this.tabProjects, this.tabDuplicates, this.tabReview);

    this.searchInput = h('input', {
      class: 'ui-projects__input ui-projects__search', type: 'search',
      attrs: { 'data-role': 'search', placeholder: tr('Buscar por nome, alias, caminho, computador ou diretor…'), 'aria-label': tr('Buscar projetos') },
    });
    this.statusSelect = h('select', { class: 'ui-projects__select', attrs: { 'data-filter': 'status', 'aria-label': tr('Filtrar por estado') } });
    this.kindSelect = h('select', { class: 'ui-projects__select', attrs: { 'data-filter': 'kind', 'aria-label': tr('Filtrar por tipo') } });
    this.computerSelect = h('select', { class: 'ui-projects__select', attrs: { 'data-filter': 'computer', 'aria-label': tr('Filtrar por computador') } });
    this.directorSelect = h('select', { class: 'ui-projects__select', attrs: { 'data-filter': 'director', 'aria-label': tr('Filtrar por diretor') } });
    this.flagAutomation = h('input', { type: 'checkbox', attrs: { 'data-filter': 'hasAutomation' } });
    this.flagKnowledge = h('input', { type: 'checkbox', attrs: { 'data-filter': 'hasKnowledge' } });
    this.flagUnconfirmed = h('input', { type: 'checkbox', attrs: { 'data-filter': 'unconfirmed' } });
    this.flagAuthorized = h('input', { type: 'checkbox', attrs: { 'data-filter': 'authorized' } });
    this.filters = h('div', { class: 'ui-projects__filters' },
      this.searchInput,
      this.statusSelect,
      this.kindSelect,
      this.computerSelect,
      this.directorSelect,
      h('label', { class: 'ui-projects__check' }, this.flagAutomation, h('span', { text: tr('Com automação') })),
      h('label', { class: 'ui-projects__check' }, this.flagKnowledge, h('span', { text: tr('Com Obsidian') })),
      h('label', { class: 'ui-projects__check' }, this.flagUnconfirmed, h('span', { text: tr('Não confirmados') })),
      h('label', { class: 'ui-projects__check' }, this.flagAuthorized, h('span', { text: tr('Autorizados') })),
    );

    this.listPane = h('div', { class: 'ui-projects__list', attrs: { 'data-role': 'list' } });
    this.detailPane = h('aside', { class: 'ui-projects__detail', attrs: { 'data-role': 'detail' } });
    this.projectsPane = h('div', { class: 'ui-projects__content' }, this.listPane, this.detailPane);
    this.duplicatesPane = h('div', { class: 'ui-projects__duplicates', attrs: { 'data-role': 'duplicates' }, hidden: true });
    this.reviewPane = h('div', { class: 'ui-projects__duplicates', attrs: { 'data-role': 'review' }, hidden: true });

    this.workspace = h('div', { class: 'ui-projects__workspace' },
      h('header', { class: 'ui-projects__head' },
        h('div', { class: 'ui-projects__heading' },
          h('span', { class: 'ui-projects__eyebrow', text: 'FX PROJETOS' }),
          h('div', { class: 'ui-projects__title-row' }, h('h2', { text: tr('Projetos') }), h('span', { class: 'ui-projects__subtitle', text: tr('Cadastro Central de Projetos') })),
        ),
        h('div', { class: 'ui-projects__head-actions' },
          h('label', { class: 'ui-projects__actor-wrap' }, h('span', { text: tr('Operador') }), this.actorInput),
          this.refreshBtn,
          close,
        ),
      ),
      this.statusLine,
      this.feedback,
      this.indicators,
      this.tabsBar,
      this.filters,
      this.projectsPane,
      this.duplicatesPane,
      this.reviewPane,
    );
    this.el = h('div', {
      class: 'ui-projects', hidden: true,
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': tr('Projetos') },
    }, this.workspace);
    this.el.addEventListener('click', (event) => { if (event.target === this.el) this.close(); });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !this.el.hidden) {
        event.preventDefault();
        this.close();
      }
    });

    this.searchInput.addEventListener('input', () => {
      this.query = { ...this.query, q: this.searchInput.value, offset: 0 };
      if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => {
        this.searchTimer = null;
        void this.refreshAll(false);
      }, 250);
    });
    this.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
        this.query = { ...this.query, q: this.searchInput.value, offset: 0 };
        void this.refreshAll(false);
      }
    });
    this.statusSelect.addEventListener('change', () => { this.query = { ...this.query, status: this.statusSelect.value, offset: 0 }; void this.refreshAll(false); });
    this.kindSelect.addEventListener('change', () => { this.query = { ...this.query, kind: this.kindSelect.value, offset: 0 }; void this.refreshAll(false); });
    this.computerSelect.addEventListener('change', () => { this.query = { ...this.query, computer: this.computerSelect.value, offset: 0 }; void this.refreshAll(false); });
    this.directorSelect.addEventListener('change', () => { this.query = { ...this.query, director: this.directorSelect.value, offset: 0 }; void this.refreshAll(false); });
    this.flagAutomation.addEventListener('change', () => { this.query = { ...this.query, hasAutomation: this.flagAutomation.checked, offset: 0 }; void this.refreshAll(false); });
    this.flagKnowledge.addEventListener('change', () => { this.query = { ...this.query, hasKnowledge: this.flagKnowledge.checked, offset: 0 }; void this.refreshAll(false); });
    this.flagUnconfirmed.addEventListener('change', () => { this.query = { ...this.query, unconfirmed: this.flagUnconfirmed.checked, offset: 0 }; void this.refreshAll(false); });
    this.flagAuthorized.addEventListener('change', () => { this.query = { ...this.query, authorized: this.flagAuthorized.checked, offset: 0 }; void this.refreshAll(false); });
    this.renderList();
    this.renderDetail();
    this.renderDuplicates();
  }

  render(): void {
    // Atualizações vêm de refreshAll()/ações; nada a fazer a cada quadro.
  }

  private setVisible(visible: boolean): void {
    this.el.hidden = !visible;
    this.el.setAttribute('aria-hidden', String(!visible));
    this.button.setAttribute('aria-expanded', String(visible));
    this.button.classList.toggle('is-active', visible);
  }

  private async toggle(): Promise<void> {
    if (!this.el.hidden) return this.close();
    this.setVisible(true);
    await this.refreshAll(true);
  }

  private close(): void {
    this.setVisible(false);
    this.editingProject = false;
    this.editingLocationId = null;
  }

  private setFeedback(text: string, error = false): void {
    this.feedback.hidden = !text;
    this.feedback.classList.toggle('is-error', error);
    this.feedback.classList.toggle('is-ok', !error && !!text);
    setText(this.feedback, text);
  }

  private setTab(tab: 'projects' | 'duplicates' | 'review'): void {
    this.tab = tab;
    this.renderTabs();
  }

  private requireActor(): string {
    const actor = cleanActor(this.actorInput.value);
    if (!actor) {
      this.setFeedback(tr('Informe o operador (quem está editando/confirmando).'), true);
      this.actorInput.focus();
      throw new Error(tr('Informe o operador (quem está editando/confirmando).'));
    }
    return actor;
  }

  private async run(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      this.setFeedback(error instanceof Error ? error.message : tr('Não foi possível concluir a ação.'), true);
    }
  }

  private async mutate(path: string, method: string, body: Record<string, unknown>, successMessage: string): Promise<void> {
    const res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({})) as { error?: string };
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    this.setFeedback(successMessage, false);
    this.ctx.announce(successMessage);
    await this.refreshAll(false);
  }

  private async refreshAll(initial: boolean): Promise<void> {
    const seq = ++this.seq;
    this.loading = true;
    this.refreshBtn.disabled = true;
    if (initial) this.setFeedback('');
    setText(this.statusLine, tr('Carregando projetos…'));
    try {
      const res = await fetch(buildCatalogQueryUrl(this.query), { cache: 'no-store' });
      const data = await res.json().catch(() => ({})) as Partial<ProjectListResponse> & { error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.enabled !== true) {
        if (seq === this.seq) this.renderDisabled();
        return;
      }
      const [computersRes, duplicatesRes, reviewRes] = await Promise.all([
        fetch('/api/project-catalog/computers', { cache: 'no-store' }).catch(() => null),
        fetch('/api/project-catalog/duplicates', { cache: 'no-store' }).catch(() => null),
        fetch('/api/project-catalog/review-queue', { cache: 'no-store' }).catch(() => null),
      ]);
      if (seq !== this.seq) return;
      const compBody = computersRes?.ok ? await computersRes.json().catch(() => ({})) as Partial<ProjectComputersResponse> : {};
      const dupBody = duplicatesRes?.ok ? await duplicatesRes.json().catch(() => ({})) as Partial<ProjectDuplicatesResponse> : {};
      const reviewBody = reviewRes?.ok ? await reviewRes.json().catch(() => ({})) as { items?: ProjectReviewItem[] } : {};
      if (seq !== this.seq) return;
      this.enabled = true;
      this.projects = Array.isArray(data.projects) ? data.projects : [];
      this.counts = data.counts ?? { active: 0, inactive: 0, archived: 0, unconfirmed: 0 };
      this.total = typeof data.total === 'number' ? data.total : this.projects.length;
      this.computers = Array.isArray(compBody.computers) ? compBody.computers : [];
      this.duplicates = Array.isArray(dupBody.duplicates) ? dupBody.duplicates : [];
      this.duplicatesPending = duplicatePendingCount(this.duplicates);
      this.reviewUnavailable = !Array.isArray(reviewBody.items);
      this.reviewItems = Array.isArray(reviewBody.items) ? reviewBody.items : [];
      this.renderChrome();
      if (this.selectedId) await this.loadDetail(this.selectedId, false);
      else {
        this.detail = null;
        this.renderDetail();
      }
    } catch (error) {
      if (seq !== this.seq) return;
      setText(this.statusLine, tr('Falha ao consultar o catálogo de projetos.'));
      this.setFeedback(error instanceof Error ? error.message : tr('Não foi possível carregar o catálogo de projetos.'), true);
    } finally {
      if (seq === this.seq) {
        this.loading = false;
        this.refreshBtn.disabled = false;
      }
    }
  }

  private renderDisabled(): void {
    this.enabled = false;
    this.projects = [];
    this.duplicates = [];
    this.reviewItems = [];
    this.detail = null;
    this.selectedId = null;
    setText(this.statusLine, tr('Cadastro de projetos desligado (FX_PROJECT_CATALOG_ENABLED=0).'));
    this.indicators.hidden = true;
    this.tabsBar.hidden = true;
    this.filters.hidden = true;
    this.projectsPane.hidden = true;
    this.duplicatesPane.hidden = true;
    this.reviewPane.hidden = true;
    this.actorInput.disabled = true;
    this.refreshBtn.hidden = true;
    this.el.classList.add('is-disabled');
  }

  private renderChrome(): void {
    this.indicators.hidden = false;
    this.tabsBar.hidden = false;
    this.filters.hidden = false;
    this.actorInput.disabled = false;
    this.refreshBtn.hidden = false;
    this.el.classList.remove('is-disabled');
    setText(this.statusLine, tr('{0} projeto(s) no catálogo · {1} duplicidade(s) em aberto', [this.total, this.duplicatesPending]));
    this.renderIndicators();
    this.renderFilters();
    this.renderTabs();
    this.renderList();
    this.renderDuplicates();
    this.renderReview();
  }

  private renderIndicators(): void {
    const cards = projectIndicators(this.counts, this.duplicates);
    this.indicators.replaceChildren(...cards.map((card) => {
      const active = (card.key === 'duplicates' && this.tab === 'duplicates')
        || (card.key === 'active' && this.query.status === 'active')
        || (card.key === 'inactive' && this.query.status === 'inactive')
        || (card.key === 'archived' && this.query.status === 'archived')
        || (card.key === 'unconfirmed' && this.query.unconfirmed);
      return h('button', {
        class: `ui-projects__indicator${active ? ' is-active' : ''}`, type: 'button',
        attrs: { 'data-indicator': card.key, 'aria-pressed': String(active) },
        on: {
          click: () => {
            if (card.key === 'duplicates') { this.setTab('duplicates'); return; }
            if (card.key === 'unconfirmed') {
              this.query = { ...this.query, unconfirmed: !this.query.unconfirmed, offset: 0 };
            } else {
              const status = card.key as ProjectStatus;
              this.query = { ...this.query, status: this.query.status === status ? '' : status, offset: 0 };
            }
            this.setTab('projects');
            void this.refreshAll(false);
          },
        },
      }, h('strong', { text: String(card.value) }), h('span', { text: card.label }));
    }));
  }

  private renderFilters(): void {
    if (this.searchInput.value !== this.query.q) this.searchInput.value = this.query.q;
    setOptions(this.statusSelect, [
      { label: tr('Todos os estados'), value: '' },
      { label: statusLabel('active'), value: 'active' },
      { label: statusLabel('inactive'), value: 'inactive' },
      { label: statusLabel('archived'), value: 'archived' },
    ], this.query.status);
    setOptions(this.kindSelect, [
      { label: tr('Todos os tipos'), value: '' },
      ...PROJECT_KINDS.map((kind) => ({ label: kindLabel(kind), value: kind })),
    ], this.query.kind);
    const computerItems = [{ label: tr('Todos os computadores'), value: '' }, ...this.computers.map((computer) => ({
      label: `${computer.label}${computer.hostname && computer.hostname !== computer.label ? ` (${computer.hostname})` : ''}`,
      value: computer.id,
    }))];
    if (this.query.computer && !computerItems.some((item) => item.value === this.query.computer)) {
      computerItems.push({ label: this.query.computer, value: this.query.computer });
    }
    setOptions(this.computerSelect, computerItems, this.query.computer);
    const directors = new Map<string, string>();
    for (const computer of this.computers) {
      if (!computer.directorId) continue;
      if (!directors.has(computer.directorId)) directors.set(computer.directorId, `${computer.directorName ?? computer.directorId}${computer.label ? ` · ${computer.label}` : ''}`);
    }
    const directorItems = [{ label: tr('Todos os diretores'), value: '' }, ...[...directors.entries()].map(([value, label]) => ({ label, value }))];
    if (this.query.director && !directorItems.some((item) => item.value === this.query.director)) {
      directorItems.push({ label: this.query.director, value: this.query.director });
    }
    setOptions(this.directorSelect, directorItems, this.query.director);
    this.flagAutomation.checked = this.query.hasAutomation;
    this.flagKnowledge.checked = this.query.hasKnowledge;
    this.flagUnconfirmed.checked = this.query.unconfirmed;
    this.flagAuthorized.checked = this.query.authorized;
  }

  private renderTabs(): void {
    setText(this.tabProjects, tr('Projetos ({0})', [this.total]));
    setText(this.tabDuplicates, tr('Duplicidades ({0})', [this.duplicatesPending]));
    setText(this.tabReview, tr('Fila de revisão ({0})', [this.reviewItems.length]));
    this.tabProjects.setAttribute('aria-pressed', String(this.tab === 'projects'));
    this.tabDuplicates.setAttribute('aria-pressed', String(this.tab === 'duplicates'));
    this.tabReview.setAttribute('aria-pressed', String(this.tab === 'review'));
    this.tabProjects.classList.toggle('is-active', this.tab === 'projects');
    this.tabDuplicates.classList.toggle('is-active', this.tab === 'duplicates');
    this.tabReview.classList.toggle('is-active', this.tab === 'review');
    if (this.enabled) {
      this.projectsPane.hidden = this.tab !== 'projects';
      this.duplicatesPane.hidden = this.tab !== 'duplicates';
      this.reviewPane.hidden = this.tab !== 'review';
      this.filters.hidden = this.tab === 'review';
    }
  }

  private async openProject(id: string, locationId?: string): Promise<void> {
    this.selectedId = id;
    this.tab = 'projects';
    this.editingProject = false;
    this.editingLocationId = null;
    this.renderTabs();
    this.renderList();
    await this.loadDetail(id, true);
    if (locationId && this.selectedId === id) {
      const location = Array.from(this.detailPane.querySelectorAll<HTMLElement>('article[data-location-id]'))
        .find((entry) => entry.dataset.locationId === locationId);
      location?.scrollIntoView({ block: 'nearest' });
      location?.focus({ preventScroll: true });
    }
  }

  private async loadDetail(id: string, rerenderList: boolean): Promise<void> {
    try {
      const res = await fetch(`/api/project-catalog/${encodeURIComponent(id)}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({})) as Partial<ProjectDetailResponse> & { error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (this.selectedId !== id) return;
      this.detail = data as ProjectDetailResponse;
      if (Array.isArray(data.computers) && data.computers.length) this.computers = data.computers;
      this.renderDetail();
      if (rerenderList) this.renderList();
    } catch (error) {
      if (this.selectedId === id) {
        this.detail = null;
        this.renderDetail();
      }
      this.setFeedback(error instanceof Error ? error.message : tr('Não foi possível carregar o projeto.'), true);
    }
  }

  private renderList(): void {
    if (!this.projects.length) {
      this.listPane.replaceChildren(h('p', { class: 'ui-projects__empty', text: this.enabled ? tr('Nenhum projeto encontrado com os filtros atuais.') : tr('Catálogo indisponível.') }));
      return;
    }
    this.listPane.replaceChildren(...this.projects.map((project) => {
      const selected = project.id === this.selectedId;
      const meta = [
        project.computerLabels.join(' · ') || computerLabel(project.originComputerId, this.computers),
        `${tr('Diretor')}: ${directorDisplay(project.responsibleDirectorId, this.computers)}`,
        locationSummary(project),
        project.automationCount > 0 ? tr('{0} automação(ões)', [project.automationCount]) : '',
        originLabel(project.origin.kind),
      ].filter(Boolean).join(' · ');
      return h('button', {
        class: `ui-projects__row${selected ? ' is-selected' : ''}`, type: 'button',
        attrs: { 'data-project-id': project.id, 'aria-pressed': String(selected) },
        on: { click: () => void this.run(() => this.openProject(project.id)) },
      },
        h('div', { class: 'ui-projects__row-head' },
          h('strong', { text: project.name }),
          ...(project.code ? [h('code', { class: 'ui-projects__code', text: project.code })] : []),
          badge(statusLabel(project.status), project.status),
          badge(kindLabel(project.kind), project.kind),
          project.unconfirmed ? badge(tr('Sem confirmação'), 'unconfirmed') : null,
          project.mergedIntoId ? badge(tr('Unido manualmente'), 'merged') : null,
        ),
        h('small', { class: 'ui-projects__row-meta', text: meta }),
        project.aliases.length ? h('small', { class: 'ui-projects__row-alias', text: `${tr('Aliases')}: ${project.aliases.slice(0, 4).join(', ')}` }) : null,
        project.locations[0] ? h('code', { class: 'ui-projects__row-path', text: project.locations[0].path }) : null,
      );
    }));
  }

  private renderDetail(): void {
    const project = this.detail?.project;
    if (!this.selectedId) {
      this.detailPane.replaceChildren(h('p', { class: 'ui-projects__empty', text: tr('Selecione um projeto para ver detalhes, locais, automações, origem e auditoria.') }));
      return;
    }
    if (!project || project.id !== this.selectedId) {
      this.detailPane.replaceChildren(h('p', { class: 'ui-projects__empty', text: tr('Carregando detalhes do projeto…') }));
      return;
    }
    const detail = this.detail!;
    const children: HTMLElement[] = [];
    const confirmDisabled = !!project.mergedIntoId;
    const canActivate = canActivateProject(project);
    children.push(h('header', { class: 'ui-projects__detail-head' },
      h('div', {},
        h('div', { class: 'ui-projects__detail-title' },
          h('h3', { text: project.name }),
          ...(project.code ? [h('code', { class: 'ui-projects__code', text: project.code })] : []),
        ),
        h('code', { class: 'ui-projects__id', text: project.id }),
        h('div', { class: 'ui-projects__badges' },
          badge(statusLabel(project.status), project.status),
          badge(kindLabel(project.kind), project.kind),
          project.unconfirmed ? badge(tr('Sem confirmação'), 'unconfirmed') : badge(tr('Confirmado'), 'confirmed'),
          project.mergedIntoId ? badge(tr('Unido manualmente'), 'merged') : null,
        ),
      ),
      h('button', { class: 'ui-projects__btn', type: 'button', text: tr('Fechar detalhe'), attrs: { 'data-action': 'close-detail' }, on: { click: () => { this.selectedId = null; this.detail = null; this.editingProject = false; this.editingLocationId = null; this.renderList(); this.renderDetail(); } } }),
    ));
    if (project.statusReason) children.push(h('p', { class: 'ui-projects__hint', text: `${tr('Motivo do estado')}: ${project.statusReason}` }));
    if (project.mergedIntoId) {
      const target = this.projects.find((item) => item.id === project.mergedIntoId);
      children.push(h('p', { class: 'ui-projects__hint is-warning', text: tr('Projeto arquivado por união manual em {0} ({1}).', [target?.name ?? project.mergedIntoId, project.mergedIntoId]) }));
    }

    const actions = h('div', { class: 'ui-projects__actions' });
    const confirmButton = h('button', {
      class: 'ui-projects__btn ui-projects__btn--primary', type: 'button', text: tr('Confirmar projeto'), attrs: { 'data-action': 'confirm-project', ...(confirmDisabled ? { disabled: true } : {}) },
      on: { click: () => void this.run(async () => { await this.mutate(`/api/project-catalog/${encodeURIComponent(project.id)}/confirm`, 'POST', { actor: this.requireActor() }, tr('Projeto confirmado.')); }) },
    });
    const editButton = h('button', {
      class: 'ui-projects__btn', type: 'button', text: this.editingProject ? tr('Cancelar edição') : tr('Editar'), attrs: { 'data-action': 'edit-project' },
      on: { click: () => { this.editingProject = !this.editingProject; this.renderDetail(); } },
    });
    actions.append(confirmButton, editButton);
    if (project.status !== 'active') {
      actions.append(h('button', {
        class: 'ui-projects__btn', type: 'button', text: tr('Ativar'), attrs: { 'data-action': 'activate', ...(!canActivate ? { disabled: true, title: tr('Confirme o projeto e ao menos um local autorizado antes de ativar.') } : {}) },
        on: { click: () => void this.run(async () => { await this.mutate(`/api/project-catalog/${encodeURIComponent(project.id)}/status`, 'POST', { actor: this.requireActor(), status: 'active', reason: tr('Ativado pelo painel') }, tr('Projeto ativado.')); }) },
      }));
    }
    if (project.status === 'active') {
      actions.append(h('button', {
        class: 'ui-projects__btn', type: 'button', text: tr('Desativar'), attrs: { 'data-action': 'deactivate' },
        on: { click: () => void this.run(async () => { await this.mutate(`/api/project-catalog/${encodeURIComponent(project.id)}/status`, 'POST', { actor: this.requireActor(), status: 'inactive', reason: tr('Desativado pelo painel') }, tr('Projeto desativado.')); }) },
      }));
    }
    if (project.status !== 'archived' && !project.mergedIntoId) {
      actions.append(h('button', {
        class: 'ui-projects__btn ui-projects__btn--danger', type: 'button', text: tr('Arquivar'), attrs: { 'data-action': 'archive' },
        on: { click: () => void this.run(async () => { if (typeof window.confirm === 'function' && !window.confirm(tr('Arquivar o projeto {0}?', [project.name]))) return; await this.mutate(`/api/project-catalog/${encodeURIComponent(project.id)}/status`, 'POST', { actor: this.requireActor(), status: 'archived', reason: tr('Arquivado pelo painel') }, tr('Projeto arquivado.')); }) },
      }));
    }
    children.push(actions);

    if (this.editingProject) children.push(this.projectEditForm(project));

    children.push(h('section', { class: 'ui-projects__section' },
      h('h4', { text: tr('Informações') }),
      h('div', { class: 'ui-projects__info' },
        this.infoRow(tr('Computador de origem'), computerLabel(project.originComputerId, this.computers)),
        this.infoRow(tr('Diretor responsável'), directorDisplay(project.responsibleDirectorId, this.computers)),
        this.infoRow(tr('Origem'), `${originLabel(project.origin.kind)}${project.origin.detail ? ` · ${project.origin.detail}` : ''} · ${formatDateTime(project.origin.at)}`),
        this.infoRow(tr('Última confirmação'), project.lastConfirmedAt ? `${actorLabel(project.lastConfirmedBy)} · ${formatDateTime(project.lastConfirmedAt)}` : tr('Sem confirmação')),
        this.infoRow(tr('Última observação'), project.lastSeenAt ? `${formatDateTime(project.lastSeenAt)}${project.lastSeenSource ? ` · ${originLabel(project.lastSeenSource)}` : ''}` : '—'),
        this.infoRow(tr('Aliases'), project.aliases.length ? project.aliases.join(', ') : '—'),
        this.infoRow(tr('Tags'), project.tags.length ? project.tags.join(', ') : '—'),
        this.infoRow(tr('Projeto-pai'), project.parentProjectId ?? '—'),
        this.infoRow(tr('Notas'), project.notes ?? '—'),
        ...(project.knowledge ? [this.infoRow(tr('Conhecimento (referência)'), [...project.knowledge.aliases, ...project.knowledge.scopeProjectNames, ...project.knowledge.noteFolders].join(' · ') || '—')] : []),
      ),
    ));

    children.push(h('section', { class: 'ui-projects__section' },
      h('h4', { text: tr('Locais ({0})', [project.locations.length]) }),
      ...(project.locations.length ? project.locations.map((location) => this.locationCard(project, location)) : [h('p', { class: 'ui-projects__empty', text: tr('Este projeto não possui locais (arquivado por união manual).') })]),
    ));

    children.push(h('section', { class: 'ui-projects__section' },
      h('h4', { text: tr('Automações vinculadas ({0})', [detail.linkedAutomations.length]) }),
      ...(detail.linkedAutomations.length ? detail.linkedAutomations.map((item) => this.automationRow(item)) : [h('p', { class: 'ui-projects__empty', text: tr('Nenhuma automação vinculada em leitura.') })]),
    ));

    if (detail.duplicates?.length) {
      children.push(h('section', { class: 'ui-projects__section' },
        h('h4', { text: tr('Revisão de duplicidades') }),
        ...detail.duplicates.map((group) => h('div', { class: 'ui-projects__dup-mini' },
          h('strong', { text: `${duplicateKindLabel(group.kind)}: ${group.key}` }),
          h('small', { text: group.decision ? `${decisionLabel(group.decision.decision)} · ${actorLabel(group.decision.decidedBy)} · ${formatDateTime(group.decision.decidedAt)}` : tr('Sem decisão humana') }),
          h('button', { class: 'ui-projects__link', type: 'button', text: tr('Abrir revisão de duplicidades'), on: { click: () => this.setTab('duplicates') } }),
        )),
      ));
    }

    children.push(h('section', { class: 'ui-projects__section' },
      h('h4', { text: tr('Auditoria ({0})', [detail.audit?.length ?? 0]) }),
      ...(detail.audit?.length ? detail.audit.slice(0, 30).map((entry) => h('div', { class: 'ui-projects__audit-row' },
        h('div', { class: 'ui-projects__audit-head' }, h('strong', { text: `${auditActionLabel(entry.action)} · ${entry.actor}` }), h('time', { text: formatDateTime(entry.at) })),
        h('span', { text: entry.summary }),
        ...(entry.changes?.length ? [h('small', { text: entry.changes.map((change) => `${change.field}: ${change.from ?? '—'} → ${change.to ?? '—'}`).join(' · ') })] : []),
      )) : [h('p', { class: 'ui-projects__empty', text: tr('Nenhuma ação humana registrada ainda.') })]),
    ));
    this.detailPane.replaceChildren(...children);
  }

  private infoRow(label: string, value: string): HTMLElement {
    return h('div', { class: 'ui-projects__info-row' }, h('span', { text: label }), h('strong', { text: value }));
  }

  private projectEditForm(project: ProjectCatalogView): HTMLElement {
    const form = projectEditForm(project);
    const name = textInput('name', form.name, tr('Nome do projeto')) as HTMLInputElement;
    const code = textInput('code', form.code, tr('Código curto (opcional)')) as HTMLInputElement;
    const kind = h('select', { class: 'ui-projects__select', attrs: { 'data-field': 'kind', 'aria-label': tr('Tipo') } });
    setOptions(kind, PROJECT_KINDS.map((item) => ({ label: kindLabel(item), value: item })), form.kind);
    const aliases = textInput('aliases', form.aliases, tr('Aliases (um por linha ou vírgula)'), true) as HTMLTextAreaElement;
    const tags = textInput('tags', form.tags, tr('Tags separadas por vírgula')) as HTMLInputElement;
    const notes = textInput('notes', form.notes, tr('Notas'), true) as HTMLTextAreaElement;
    const responsibleDirectorId = textInput('responsibleDirectorId', form.responsibleDirectorId, tr('ID do diretor responsável')) as HTMLInputElement;
    const originComputerId = h('select', { class: 'ui-projects__select', attrs: { 'data-field': 'originComputerId', 'aria-label': tr('Computador de origem') } });
    setOptions(originComputerId, this.computers.map((computer) => ({ label: `${computer.label}${computer.hostname !== computer.label ? ` (${computer.hostname})` : ''}`, value: computer.id })), form.originComputerId);
    const parentProjectId = textInput('parentProjectId', form.parentProjectId, tr('ID do projeto-pai (opcional)')) as HTMLInputElement;
    const save = h('button', {
      class: 'ui-projects__btn ui-projects__btn--primary', type: 'button', text: tr('Salvar projeto'), attrs: { 'data-action': 'save-project' },
      on: {
        click: () => void this.run(async () => {
          const payload = buildProjectEditPayload({
            name: name.value, code: code.value, kind: kind.value as ProjectCatalogView['kind'],
            aliases: aliases.value, tags: tags.value, notes: notes.value,
            responsibleDirectorId: responsibleDirectorId.value, originComputerId: originComputerId.value,
            parentProjectId: parentProjectId.value,
          }, this.actorInput.value);
          await this.mutate(`/api/project-catalog/${encodeURIComponent(project.id)}`, 'PATCH', payload, tr('Projeto editado.'));
          this.editingProject = false;
          this.renderDetail();
        }),
      },
    });
    const cancel = h('button', { class: 'ui-projects__btn', type: 'button', text: tr('Cancelar'), attrs: { 'data-action': 'cancel-edit' }, on: { click: () => { this.editingProject = false; this.renderDetail(); } } });
    return h('section', { class: 'ui-projects__section is-editing', attrs: { 'data-role': 'project-edit-form' } },
      h('h4', { text: tr('Editar projeto') }),
      h('div', { class: 'ui-projects__form-grid' },
        field(tr('Nome'), name), field(tr('Código'), code), field(tr('Tipo'), kind),
        field(tr('Aliases'), aliases), field(tr('Tags'), tags), field(tr('Notas'), notes),
        field(tr('Diretor responsável (id)'), responsibleDirectorId), field(tr('Computador de origem'), originComputerId),
        field(tr('Projeto-pai (id)'), parentProjectId),
      ),
      h('div', { class: 'ui-projects__actions' }, save, cancel),
    );
  }

  private locationCard(project: ProjectCatalogView, location: ProjectLocation): HTMLElement {
    const rows: HTMLElement[] = [
      h('div', { class: 'ui-projects__loc-head' },
        h('strong', { text: computerLabel(location.computerId, this.computers) }),
        badge(tr('Papel: {0}', [location.role]), location.role),
        location.authorized ? badge(tr('Autorizado'), 'authorized') : badge(tr('Não autorizado'), 'unconfirmed'),
        location.lastConfirmedAt ? badge(tr('Confirmado'), 'confirmed') : badge(tr('Sem confirmação'), 'unconfirmed'),
      ),
      h('code', { class: 'ui-projects__loc-path', text: location.path }),
      h('small', { class: 'ui-projects__row-meta', text: `${tr('Confirmado por {0} em {1}', [actorLabel(location.lastConfirmedBy), formatDateTime(location.lastConfirmedAt)])}` }),
      ...(location.pathAliases.length ? [h('small', { class: 'ui-projects__row-alias', text: `${tr('Aliases de caminho')}: ${location.pathAliases.join(', ')}` })] : []),
      ...(location.notes ? [h('p', { class: 'ui-projects__hint', text: location.notes })] : []),
    ];
    if (!project.mergedIntoId) {
      rows.push(h('div', { class: 'ui-projects__actions' },
        h('button', {
          class: 'ui-projects__btn ui-projects__btn--primary', type: 'button', text: tr('Confirmar local'),
          attrs: { 'data-action': 'confirm-location', 'data-location-id': location.id },
          on: {
            click: () => void this.run(async () => {
              await this.mutate(`/api/project-catalog/${encodeURIComponent(project.id)}/locations/${encodeURIComponent(location.id)}/confirm`, 'POST', { actor: this.requireActor() }, tr('Local confirmado e autorizado.'));
            }),
          },
        }),
        h('button', {
          class: 'ui-projects__btn', type: 'button', text: this.editingLocationId === location.id ? tr('Cancelar edição do local') : tr('Editar local'),
          attrs: { 'data-action': 'edit-location', 'data-location-id': location.id },
          on: { click: () => { this.editingLocationId = this.editingLocationId === location.id ? null : location.id; this.renderDetail(); } },
        }),
      ));
    }
    if (this.editingLocationId === location.id) rows.push(this.locationEditForm(project, location));
    return h('article', { class: 'ui-projects__loc', attrs: { 'data-location-id': location.id, tabindex: '-1' } }, ...rows);
  }

  private locationEditForm(project: ProjectCatalogView, location: ProjectLocation): HTMLElement {
    const form = locationEditForm(location);
    const computer = h('select', { class: 'ui-projects__select', attrs: { 'data-field': 'computerId', 'aria-label': tr('Computador do local') } });
    const computerItems = this.computers.map((item) => ({ label: `${item.label}${item.hostname !== item.label ? ` (${item.hostname})` : ''}`, value: item.id }));
    if (form.computerId && !computerItems.some((item) => item.value === form.computerId)) computerItems.push({ label: form.computerId, value: form.computerId });
    setOptions(computer, computerItems, form.computerId);
    const path = textInput('path', form.path, tr('Caminho absoluto do local')) as HTMLInputElement;
    const pathAliases = textInput('pathAliases', form.pathAliases, tr('Aliases de caminho (um por linha)'), true) as HTMLTextAreaElement;
    const role = h('select', { class: 'ui-projects__select', attrs: { 'data-field': 'role', 'aria-label': tr('Papel do local') } });
    setOptions(role, PROJECT_LOCATION_ROLES.map((item) => ({ label: item, value: item })), form.role);
    const notes = textInput('notes', form.notes, tr('Notas do local'), true) as HTMLTextAreaElement;
    const save = h('button', {
      class: 'ui-projects__btn ui-projects__btn--primary', type: 'button', text: tr('Salvar local'), attrs: { 'data-action': 'save-location', 'data-location-id': location.id },
      on: {
        click: () => void this.run(async () => {
          const payload = buildLocationEditPayload({ computerId: computer.value, path: path.value, pathAliases: pathAliases.value, role: role.value as ProjectLocationRole, notes: notes.value }, this.actorInput.value);
          await this.mutate(`/api/project-catalog/${encodeURIComponent(project.id)}/locations/${encodeURIComponent(location.id)}`, 'PATCH', payload, tr('Local editado.'));
          this.editingLocationId = null;
          this.renderDetail();
        }),
      },
    });
    const cancel = h('button', { class: 'ui-projects__btn', type: 'button', text: tr('Cancelar'), on: { click: () => { this.editingLocationId = null; this.renderDetail(); } } });
    return h('div', { class: 'ui-projects__form-grid is-nested', attrs: { 'data-role': 'location-edit-form' } },
      field(tr('Computador do local'), computer), field(tr('Caminho'), path), field(tr('Aliases de caminho'), pathAliases), field(tr('Papel'), role), field(tr('Notas'), notes),
      h('p', { class: 'ui-projects__hint is-warning', attrs: { 'data-role': 'location-invalidation-hint' }, text: tr('Alterar o caminho ou o computador revoga a confirmação e a autorização deste local.') }),
      h('div', { class: 'ui-projects__actions' }, save, cancel),
    );
  }

  private automationRow(item: LinkedAutomation): HTMLElement {
    return h('div', { class: 'ui-projects__automation' },
      h('strong', { text: item.taskName || item.taskId }),
      h('small', { class: 'ui-projects__row-meta', text: [item.computerName || item.computerId, item.projectName, item.path].filter(Boolean).join(' · ') }),
      h('small', { class: 'ui-projects__row-alias', text: `${tr('Vínculo')}: ${item.matchedBy || '—'} · ${item.authorized ? tr('local autorizado') : tr('local não autorizado')}` }),
    );
  }

  private renderDuplicates(): void {
    if (!this.duplicates.length) {
      this.duplicatesPane.replaceChildren(h('p', { class: 'ui-projects__empty', text: tr('Nenhuma duplicidade detectada no catálogo.') }));
      return;
    }
    this.duplicatesPane.replaceChildren(...this.duplicates.map((group) => this.duplicateCard(group)));
  }

  private renderReview(): void {
    if (this.reviewUnavailable || !this.reviewItems.length) {
      this.reviewPane.replaceChildren(h('p', { class: 'ui-projects__empty', text: this.reviewUnavailable
        ? tr('Fila de revisão indisponível. Atualize para tentar novamente.')
        : tr('Nenhum projeto pendente de revisão.') }));
      return;
    }
    const reasonLabel = (reason: ProjectReviewReason): string => ({
      'project-unconfirmed': tr('Projeto sem confirmação'),
      'location-unconfirmed': tr('Local sem autorização ou confirmação'),
      duplicate: tr('Duplicidade em revisão'),
    })[reason];
    const pendingGroups = this.duplicates.filter((group) => !group.decision || group.decision.decision === 'defer');
    const openGroup = (key: string) => {
      this.setTab('duplicates');
      const card = Array.from(this.duplicatesPane.querySelectorAll<HTMLElement>('[data-group-key]')).find((entry) => entry.dataset.groupKey === key);
      card?.scrollIntoView({ block: 'nearest' });
    };
    this.reviewPane.replaceChildren(
      h('p', { class: 'ui-projects__hint', text: tr('Revise cada projeto e local individualmente. Nenhuma decisão é automática.') }),
      ...(pendingGroups.length ? [
        h('h3', { text: tr('Grupos de duplicidade pendentes') }),
        ...pendingGroups.map((group) => h('article', { class: 'ui-projects__dup' },
          h('strong', { text: group.key }),
          h('p', { class: 'ui-projects__hint', text: group.entries.map((entry) => [entry.projectName, entry.computerLabel, entry.path].filter(Boolean).join(' · ')).join(' | ') }),
          h('button', { class: 'ui-projects__btn', type: 'button', text: tr('Revisar duplicidade'), on: { click: () => openGroup(group.groupKey) } }),
        )),
      ] : []),
      h('h3', { text: tr('Projetos pendentes') }),
      ...this.reviewItems.map((item) => h('article', { class: 'ui-projects__dup' },
        h('div', { class: 'ui-projects__dup-head' }, h('strong', { text: item.name }), badge(statusLabel(item.status), item.status)),
        h('p', { class: 'ui-projects__hint', text: item.reasons.map(reasonLabel).join(' · ') }),
        h('p', { class: 'ui-projects__hint', text: [originLabel(item.origin), directorDisplay(item.responsibleDirectorId, this.computers)].filter(Boolean).join(' · ') }),
        ...item.locations.filter((location) => !location.authorized || !location.confirmed).map((location) => h('div', { class: 'ui-projects__dup-mini' },
          h('strong', { text: computerLabel(location.computerId, this.computers) }),
          h('code', { text: location.path }),
          h('small', { text: location.authorized ? tr('Sem confirmação') : tr('Não autorizado') }),
          h('button', { class: 'ui-projects__link', type: 'button', text: tr('Revisar local'), on: { click: () => void this.run(() => this.openProject(item.projectId, location.id)) } }),
        )),
        h('div', { class: 'ui-projects__actions' },
          h('button', { class: 'ui-projects__btn', type: 'button', text: tr('Revisar projeto'), on: { click: () => void this.run(() => this.openProject(item.projectId)) } }),
        ),
      )),
    );
  }

  private duplicateCard(group: DuplicateGroupView): HTMLElement {
    const hints: Record<DuplicateReviewHint, string> = {
      'nested-paths': tr('Um caminho está dentro do outro. Confira se é uma instalação ou componente.'),
      'different-computers': tr('Há locais em computadores diferentes. Confira a função de cada cópia.'),
      'same-path': tr('O mesmo caminho aparece no mesmo computador. Confira os registros antes de unir.'),
      'alias-collision': tr('Os nomes ou aliases coincidem. Confira a identidade dos projetos.'),
      'compare-records': tr('Compare os locais, a origem e a finalidade dos projetos.'),
    };
    const pending = this.duplicates.filter((item) => !item.decision || item.decision.decision === 'defer');
    const next = pending.length > 1 ? pending[(pending.findIndex((item) => item.groupKey === group.groupKey) + 1) % pending.length] : undefined;
    const openNext = () => {
      if (!next) return;
      const card = Array.from(this.duplicatesPane.querySelectorAll<HTMLElement>('[data-group-key]'))
        .find((entry) => entry.dataset.groupKey === next.groupKey && entry.tagName === 'ARTICLE');
      card?.scrollIntoView({ block: 'start' });
      card?.focus({ preventScroll: true });
    };
    const draft = this.duplicateDrafts.get(group.groupKey) ?? {
      note: '',
      sourceId: group.projectIds[0] ?? '',
      targetId: group.projectIds[1] ?? group.projectIds[0] ?? '',
    };
    this.duplicateDrafts.set(group.groupKey, draft);
    const projectName = (id: string) => this.projects.find((project) => project.id === id)?.name ?? group.entries.find((entry) => entry.projectId === id)?.projectName ?? id;
    const note = textInput('dup-note', draft.note, tr('Nota da decisão (opcional)')) as HTMLInputElement;
    note.setAttribute('data-role', 'dup-note');
    note.addEventListener('input', () => { draft.note = note.value; });
    const canMerge = group.projectIds.length >= 2;
    let sourceSelect: HTMLSelectElement | undefined;
    let targetSelect: HTMLSelectElement | undefined;
    if (canMerge) {
      sourceSelect = h('select', { class: 'ui-projects__select', attrs: { 'data-role': 'dup-source', 'aria-label': tr('Projeto de origem') } });
      targetSelect = h('select', { class: 'ui-projects__select', attrs: { 'data-role': 'dup-target', 'aria-label': tr('Projeto de destino') } });
      const items = group.projectIds.map((id) => ({ label: `${projectName(id)} (${id})`, value: id }));
      setOptions(sourceSelect, items, draft.sourceId);
      setOptions(targetSelect, items, draft.targetId);
      sourceSelect.addEventListener('change', () => { draft.sourceId = sourceSelect!.value; if (sourceSelect!.value === draft.targetId) { draft.targetId = items.find((item) => item.value !== sourceSelect!.value)?.value ?? draft.targetId; targetSelect!.value = draft.targetId; } });
      targetSelect.addEventListener('change', () => { draft.targetId = targetSelect!.value; if (targetSelect!.value === draft.sourceId) { draft.sourceId = items.find((item) => item.value !== targetSelect!.value)?.value ?? draft.sourceId; sourceSelect!.value = draft.sourceId; } });
    }
    const decisionButton = (decision: ProjectDuplicateDecisionKind, label: string, extraClass = '') => h('button', {
      class: `ui-projects__btn${extraClass ? ` ${extraClass}` : ''}`, type: 'button', text: label, attrs: { 'data-action': `decision-${decision}`, 'data-group-key': group.groupKey },
      on: {
        click: () => void this.run(async () => {
          const confirmMerge = decision !== 'merge' || typeof window.confirm !== 'function' || window.confirm(tr('Unir manualmente {0} em {1}? O projeto de origem será arquivado e seus locais/aliases transferidos.', [projectName(draft.sourceId), projectName(draft.targetId)]));
          const payload = buildDecisionPayload(group.groupKey, decision, this.actorInput.value, {
            note: draft.note,
            ...(decision === 'merge' ? { sourceProjectId: draft.sourceId, targetProjectId: draft.targetId, confirmMerge } : {}),
          });
          await this.mutate('/api/project-catalog/duplicates/decision', 'POST', payload, decision === 'merge' ? tr('União manual registrada.') : tr('Decisão de duplicidade registrada.'));
          this.duplicateDrafts.delete(group.groupKey);
        }),
      },
    });
    return h('article', { class: 'ui-projects__dup', attrs: { 'data-group-key': group.groupKey, tabindex: '-1' } },
      h('div', { class: 'ui-projects__dup-head' },
        badge(duplicateKindLabel(group.kind), group.kind),
        h('strong', { text: group.key }),
        group.decision ? badge(decisionLabel(group.decision.decision), group.decision.decision) : badge(tr('Sem decisão'), 'unconfirmed'),
      ),
      h('p', { class: 'ui-projects__hint', text: group.message }),
      h('div', { class: 'ui-projects__dup-mini' },
        h('strong', { text: tr('Orientação de revisão') }),
        ...duplicateReviewHints(group).map((hint) => h('small', { text: hints[hint] })),
      ),
      h('div', { class: 'ui-projects__dup-entries' },
        ...group.entries.map((entry) => h('button', {
          class: 'ui-projects__dup-entry', type: 'button',
          attrs: { 'data-project-id': entry.projectId },
          on: { click: () => void this.run(() => this.openProject(entry.projectId)) },
        },
          h('strong', { text: entry.projectName }),
          h('small', { text: [statusLabel(entry.status), entry.computerLabel, entry.path].filter(Boolean).join(' · ') }),
          h('code', { text: entry.projectId }),
        )),
      ),
      ...(group.decision ? [h('p', { class: 'ui-projects__hint', text: `${tr('Decisão')}: ${decisionLabel(group.decision.decision)} · ${actorLabel(group.decision.decidedBy)} · ${formatDateTime(group.decision.decidedAt)}${group.decision.note ? ` · ${group.decision.note}` : ''}` })] : []),
      h('div', { class: 'ui-projects__dup-controls' },
        note,
        ...(canMerge ? [sourceSelect!, targetSelect!] : []),
      ),
      h('div', { class: 'ui-projects__actions' },
        decisionButton('separate', tr('Manter separados')),
        decisionButton('defer', tr('Adiar revisão')),
        canMerge ? decisionButton('merge', tr('Unir manualmente'), 'ui-projects__btn--danger') : null,
        next ? h('button', { class: 'ui-projects__btn', type: 'button', text: tr('Próximo grupo pendente'), on: { click: openNext } }) : null,
      ),
    );
  }
}
