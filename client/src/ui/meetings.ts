import { PANEL_ICONS } from './panel-icons';
// Sala de Reunião: painel local com cena pixel art, convocação explícita, debate controlado e ata.
// Toda a autorização, custo, limites e execução ficam no servidor; o painel só exibe e envia comandos humanos.
import type {
  MeetingAction,
  MeetingApproval,
  MeetingDecision,
  MeetingListItem,
  MeetingParticipant,
  MeetingRecord,
  MeetingStatus,
} from '../../../shared/meetings';
import { tr } from '../../../shared/i18n';
import { modelPilotRecommendationReasonText, modelPilotRecommendationText, pilotRecommendationNotice } from '../../../shared/model-recommendations';
import type { UiComponent, UiContext } from './context';
import { copyText, h, iconButton, setText } from './dom';
import {
  meetingActionBlockReason,
  meetingAtaText,
  meetingCostKindLabel as costKindLabel,
  meetingOptionCostLabel,
  meetingOverview,
  meetingStatusLabel as statusLabel,
  meetingUiActions,
} from './meeting-presentation';

interface OptionParticipant {
  key: string;
  kind: 'director' | 'specialist';
  refId: string;
  name: string;
  pc: string;
  pcName: string;
  project: string;
  engine: 'codex' | 'opencode';
  modelID: string;
  providerID?: string;
  effort: string;
  costPolicy: string;
  costKind: string;
  roleHint?: string;
  allowedPcs?: string[];
  allowedProjects?: string[];
}

interface CatalogLocationOption {
  id: string;
  computerId: string;
  path: string;
  authorized?: boolean;
  lastConfirmedAt?: number;
}

interface CatalogProjectOption {
  id: string;
  name: string;
  status?: string;
  locations?: CatalogLocationOption[];
}

interface MeetingOptionsResponse {
  enabled: boolean;
  catalogEnabled: boolean;
  directors: OptionParticipant[];
  specialists: OptionParticipant[];
  workers: Array<{ id: string; name: string; status: string; version?: string }>;
  knowledge: { enabled: boolean; available: boolean; notesIndexed?: number; reason?: string };
}

type Tab = 'agenda' | 'ata' | 'debate' | 'proposals' | 'decisions' | 'approvals' | 'cost' | 'history';
type ConvocationMode = 'specialists' | 'directors' | 'both';
type DiscussionKind = 'new-product' | 'existing-project';

const ACTIVE_STATUSES: MeetingStatus[] = ['running', 'paused', 'awaiting-approval', 'closing'];

function participantStatusLabel(status: MeetingParticipant['status']): string {
  switch (status) {
    case 'ready': return tr('pronto');
    case 'unavailable': return tr('indisponível');
    case 'busy': return tr('ocupado');
    case 'speaking': return tr('falando');
    case 'cancelling': return tr('cancelando');
    case 'spoke': return tr('falou');
    case 'timeout': return tr('tempo esgotado');
    case 'cancelled': return tr('cancelada');
    case 'error': return tr('erro');
    case 'skipped': return tr('pulado');
    default: return status;
  }
}

function timeText(at?: number): string {
  return at ? new Date(at).toLocaleString('pt-BR') : '—';
}

/** Cena pixel art da sala: mesa, quadro, assentos e participantes; decorativa (o texto acessível fica no DOM). */
function drawScene(canvas: HTMLCanvasElement, meeting?: MeetingRecord): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const W = 96;
  const H = 54;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.scale(canvas.width / W, canvas.height / H);
  const px = (x: number, y: number, w: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  };
  // Parede e piso em tábuas (pixel art chapado, sem suavização).
  px(0, 0, W, 16, '#d8d2c6');
  px(0, 14, W, 2, '#8f8aa3');
  px(0, 16, W, H - 16, '#b98a5e');
  for (let x = 0; x < W; x += 8) px(x, 16, 1, H - 16, '#aa7c52');
  for (let y = 20; y < H; y += 6) px(0, y, W, 1, '#a27349');
  // Janela e relógio.
  px(8, 3, 12, 9, '#cfe6f0');
  px(13, 3, 1, 9, '#9fb9c6');
  px(8, 7, 12, 1, '#9fb9c6');
  px(83, 4, 6, 6, '#4f5968');
  px(85, 6, 1, 1, '#e9e5dc');
  px(86, 7, 1, 1, '#e9e5dc');
  // Quadro branco com post-its de propostas/divergências.
  px(33, 2, 34, 12, '#8f8aa3');
  px(34, 3, 32, 10, '#f4f6f8');
  const notes = meeting ? (meeting.proposals.length + meeting.divergences.length) : 0;
  const noteColors = ['#f2c94c', '#6fcf97', '#eb5757', '#56ccf2', '#bb6bd9', '#f2994a'];
  for (let i = 0; i < Math.min(6, notes); i += 1) {
    px(36 + (i % 3) * 9, 4 + Math.floor(i / 3) * 4, 5, 3, noteColors[i % noteColors.length]);
  }
  // Porta na parede sul / tapete central.
  px(22, 24, 52, 22, '#4f6d8f');
  px(24, 26, 48, 18, '#5b7a9d');
  // Mesa 3x2 e pés.
  px(34, 30, 28, 10, '#8a5a32');
  px(35, 31, 26, 8, '#a9713f');
  px(36, 40, 3, 3, '#6f4523');
  px(57, 40, 3, 3, '#6f4523');
  // Assentos/participantes ao redor (8 posições) — desenha quem estiver na reunião.
  const seats: Array<{ x: number; y: number; dir: 'up' | 'down' | 'left' | 'right' }> = [
    { x: 36, y: 24, dir: 'down' }, { x: 47, y: 24, dir: 'down' }, { x: 58, y: 24, dir: 'down' },
    { x: 36, y: 44, dir: 'up' }, { x: 47, y: 44, dir: 'up' }, { x: 58, y: 44, dir: 'up' },
    { x: 27, y: 33, dir: 'right' }, { x: 66, y: 33, dir: 'left' },
  ];
  const participants = meeting?.participants.filter((p) => p.role !== 'observer') ?? [];
  const colors = ['#3f7fd8', '#27ae60', '#9b51e0', '#e67e22', '#16a085', '#c0392b', '#2d9cdb', '#f2c94c'];
  seats.forEach((seat, i) => {
    // cadeira
    px(seat.x, seat.y, 6, 5, '#3c4350');
    px(seat.x + 1, seat.y - 1, 4, 2, '#4d5666');
    const p = participants[i];
    if (!p) return;
    const idx = Math.max(0, meeting?.participants.findIndex((x) => x.id === p.id) ?? i);
    const body = colors[idx % colors.length];
    // corpo/cabeça em pixels
    px(seat.x + 1, seat.y + 1, 4, 3, p.status === 'unavailable' || p.status === 'skipped' ? '#6b7280' : body);
    px(seat.x + 1, seat.y - 2, 4, 3, '#e8c39e');
    px(seat.x + 1, seat.y - 3, 4, 1, '#3b2f2f');
    if (p.status === 'speaking') {
      px(seat.x + 6, seat.y - 5, 7, 4, '#ffffff');
      px(seat.x + 6, seat.y - 1, 1, 1, '#ffffff');
      px(seat.x + 7, seat.y - 4, 5, 1, '#2b2b2b');
    } else if (p.status === 'error' || p.status === 'timeout') {
      px(seat.x + 6, seat.y - 4, 3, 3, '#eb5757');
    } else if (p.status === 'spoke') {
      px(seat.x + 6, seat.y - 4, 3, 3, '#6fcf97');
    }
  });
  // Plantas nos cantos.
  px(3, 42, 5, 7, '#8a5a32');
  px(2, 37, 7, 6, '#2f7d4f');
  px(88, 42, 5, 7, '#8a5a32');
  px(87, 37, 7, 6, '#2f7d4f');
  ctx.restore();
}

export class MeetingsPanel implements UiComponent {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private status: HTMLElement;
  private scene: HTMLCanvasElement;
  private sceneCaption: HTMLElement;
  private toolbar: HTMLElement;
  private formSection: HTMLElement;
  private detailSection: HTMLElement;
  private historySection: HTMLElement;
  private tabsBar: HTMLElement;
  private pane: HTMLElement;
  private formError: HTMLElement;
  private titleInput: HTMLInputElement;
  private objectiveInput: HTMLTextAreaElement;
  private topicsInput: HTMLTextAreaElement;
  private criteriaInput: HTMLTextAreaElement;
  private catalogSelect: HTMLSelectElement;
  private catalogRow: HTMLElement;
  private catalogNote: HTMLElement;
  private catalogProjects: CatalogProjectOption[] = [];
  private integrationEnabled = false;
  private contextProjectInput: HTMLInputElement;
  private contextComputerInput: HTMLInputElement;
  private knowledgeHint: HTMLElement;
  private roundsInput: HTMLInputElement;
  private minutesInput: HTMLInputElement;
  private policySelect: HTMLSelectElement;
  private outputsWrap: HTMLElement;
  private participantsWrap: HTMLElement;
  private submitBtn: HTMLButtonElement;
  private cancelEditBtn: HTMLButtonElement;
  private newBtn: HTMLButtonElement;
  private refreshBtn: HTMLButtonElement;
  private enabled = false;
  private checkedEnabled = false;
  private loaded = false;
  private loading = false;
  private options?: MeetingOptionsResponse;
  private meetings: MeetingListItem[] = [];
  private selectedId: string | null = null;
  private meeting?: MeetingRecord;
  private activeTab: Tab = 'agenda';
  private editingId: string | null = null;
  private selectedKeys = new Set<string>();
  private selectedOutputs = new Set<string>(['propostas']);
  private busyAction = false;
  private humanDraft = '';
  private detailSig = '';
  private formErrorText = '';
  private discussionKind: DiscussionKind = 'new-product';
  private convocationMode: ConvocationMode = 'specialists';
  private discussionSelect: HTMLSelectElement;
  private modeSelect: HTMLSelectElement;
  private contextFields: HTMLElement;

  constructor(private readonly ctx: UiContext) {
    this.button = iconButton(PANEL_ICONS.meetings, 'SL REUNIÃO', () => void this.toggle(), 'ui-btn-meetings');
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.hidden = true;
    this.status = h('p', { class: 'ui-computers__status', role: 'status', attrs: { 'aria-live': 'polite' }, text: tr('Carregando Sala de Reunião...') });
    this.scene = h('canvas', { class: 'ui-meetings__scene', attrs: { width: 384, height: 216, 'aria-hidden': 'true' } }) as HTMLCanvasElement;
    this.sceneCaption = h('p', { class: 'ui-meetings__caption', attrs: { 'aria-live': 'polite' } });
    this.toolbar = h('div', { class: 'ui-meetings__toolbar' });
    this.formSection = h('div', { class: 'ui-meetings__form', hidden: true });
    this.detailSection = h('div', { class: 'ui-meetings__detail' });
    this.historySection = h('div', { class: 'ui-meetings__history', hidden: true });
    this.tabsBar = h('div', { class: 'ui-meetings__tabs', role: 'tablist' });
    this.pane = h('div', { class: 'ui-meetings__pane', role: 'tabpanel' });
    this.formError = h('p', { class: 'ui-meetings__error', role: 'alert' });
    this.formError.hidden = true;

    const close = h('button', { class: 'ui-computers__close', type: 'button', text: '×', attrs: { 'aria-label': tr('Fechar Sala de Reunião') }, on: { click: () => this.close() } });
    this.titleInput = h('input', { class: 'ui-directors__input', type: 'text', attrs: { maxlength: 200, placeholder: tr('Título da reunião') } }) as HTMLInputElement;
    this.objectiveInput = h('textarea', { class: 'ui-directors__textarea', attrs: { rows: 3, placeholder: tr('Objetivo da reunião') } }) as HTMLTextAreaElement;
    this.topicsInput = h('textarea', { class: 'ui-directors__textarea', attrs: { rows: 3, placeholder: tr('Um tópico da pauta por linha') } }) as HTMLTextAreaElement;
    this.criteriaInput = h('textarea', { class: 'ui-directors__textarea', attrs: { rows: 2, placeholder: tr('Critérios de encerramento (um por linha)') } }) as HTMLTextAreaElement;
    this.catalogSelect = h('select', { class: 'ui-directors__input', attrs: { 'aria-label': tr('Projeto do catálogo (opcional)') }, on: { change: () => this.syncCatalogProject() } }) as HTMLSelectElement;
    this.catalogNote = h('p', { class: 'ui-meetings__note', text: tr('O contexto e o local autorizado serão resolvidos pelo catálogo; nada é executado automaticamente.') });
    this.catalogRow = h('div', { class: 'ui-meetings__field', hidden: true },
      h('span', { class: 'ui-directors__label', text: tr('Projeto do catálogo (opcional)') }), this.catalogSelect, this.catalogNote);
    this.contextProjectInput = h('input', { class: 'ui-directors__input', type: 'text', attrs: { placeholder: tr('Projeto para contexto Obsidian (opcional)') } }) as HTMLInputElement;
    this.contextComputerInput = h('input', { class: 'ui-directors__input', type: 'text', attrs: { placeholder: tr('Computador do contexto (ex.: NOTEBOOK, SRV)') } }) as HTMLInputElement;
    this.knowledgeHint = h('p', { class: 'ui-meetings__note' });
    this.roundsInput = h('input', { class: 'ui-directors__input ui-meetings__num', type: 'number', attrs: { min: 1, max: 6, value: 3 } }) as HTMLInputElement;
    this.minutesInput = h('input', { class: 'ui-directors__input ui-meetings__num', type: 'number', attrs: { min: 1, max: 30, value: 10 } }) as HTMLInputElement;
    this.policySelect = h('select', { class: 'ui-directors__input' }) as HTMLSelectElement;
    this.policySelect.append(
      new Option(tr('Somente gratuitos confirmados (padrão)'), 'free-only'),
      new Option(tr('Permitir pagos com aprovação por reunião'), 'paid-approval'),
      new Option(tr('Codex do plano com aprovação por reunião'), 'codex-plan'),
    );
    this.outputsWrap = h('div', { class: 'ui-meetings__checks' });
    this.participantsWrap = h('div', { class: 'ui-meetings__participants' });
    this.discussionSelect = h('select', { class: 'ui-directors__input' }) as HTMLSelectElement;
    this.discussionSelect.append(new Option(tr('Produto novo'), 'new-product'), new Option(tr('Projeto existente'), 'existing-project'));
    this.modeSelect = h('select', { class: 'ui-directors__input' }) as HTMLSelectElement;
    this.modeSelect.append(new Option(tr('Especialistas'), 'specialists'), new Option(tr('Diretores'), 'directors'), new Option(tr('Diretores e especialistas'), 'both'));
    this.discussionSelect.addEventListener('change', () => {
      this.discussionKind = this.discussionSelect.value as DiscussionKind;
      if (this.discussionKind === 'new-product') {
        this.convocationMode = 'specialists';
        this.catalogSelect.value = '';
        this.contextProjectInput.value = '';
        this.contextComputerInput.value = '';
      }
      this.modeSelect.value = this.convocationMode;
      this.syncConvocation();
    });
    this.modeSelect.addEventListener('change', () => {
      this.convocationMode = this.modeSelect.value as ConvocationMode;
      this.syncConvocation();
    });
    this.contextFields = h('div', { class: 'ui-meetings__grid2' });
    this.submitBtn = h('button', { class: 'ui-directors__primary', type: 'button', text: tr('Iniciar debate'), on: { click: () => void this.saveForm() } }) as HTMLButtonElement;
    this.cancelEditBtn = h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Cancelar edição'), hidden: true, on: { click: () => this.closeForm() } }) as HTMLButtonElement;
    this.newBtn = h('button', { class: 'ui-directors__primary', type: 'button', text: tr('Convocar reunião'), on: { click: () => this.openForm() } }) as HTMLButtonElement;
    this.refreshBtn = h('button', { class: 'ui-computers__refresh', type: 'button', text: tr('Atualizar'), on: { click: () => void this.refresh(true) } }) as HTMLButtonElement;
    this.toolbar.append(this.newBtn, this.refreshBtn, h('span', { class: 'ui-meetings__note', text: tr('Nenhum modelo é chamado até você clicar em Iniciar.') }));

    for (const [tab, label] of [
      ['agenda', tr('Pauta')], ['ata', tr('Ata')], ['debate', tr('Debate')], ['proposals', tr('Propostas')],
      ['decisions', tr('Decisões')], ['approvals', tr('Aprovações')], ['cost', tr('Consumo')], ['history', tr('Histórico')],
    ] as Array<[Tab, string]>) {
      this.tabsBar.append(h('button', {
        class: 'ui-meetings__tab', type: 'button', role: 'tab', text: label, attrs: { 'data-tab': tab, 'aria-selected': tab === this.activeTab ? 'true' : 'false' },
        on: { click: () => { this.activeTab = tab; this.renderDetail(); } },
      }));
    }
    this.buildForm();

    this.el = h('section', {
      class: 'ui-computers ui-share ui-meetings', role: 'dialog', hidden: true,
      attrs: { 'aria-label': 'SL REUNIÃO', 'aria-hidden': 'true' },
    },
      h('header', { class: 'ui-computers__head' },
        h('div', {}, h('span', { class: 'ui-computers__eyebrow', text: 'FX REUNIÕES' }), h('h2', { text: 'SL REUNIÃO' })),
        close,
      ),
      this.status,
      h('figure', { class: 'ui-meetings__figure' }, this.scene, this.sceneCaption),
      this.toolbar,
      this.formSection,
      this.detailSection,
    );

    window.setInterval(() => {
      if (this.el.hidden || document.hidden) return;
      if (this.selectedId && this.meeting && ACTIVE_STATUSES.includes(this.meeting.status)) void this.refreshDetail();
      else if (!this.loaded) void this.refresh(false);
    }, 1_000);
    window.setInterval(() => { this.checkEnabled(); }, 20_000);
    void this.checkEnabled();
  }

  render(): void {
    // Atualizado por polling e ações.
  }

  private buildForm(): void {
    const field = (label: string, control: HTMLElement) => h('label', { class: 'ui-meetings__field' }, h('span', { class: 'ui-directors__label', text: label }), control);
    const outputLabel = (key: string, label: string) => {
      const box = h('input', { type: 'checkbox', attrs: { value: key } }) as HTMLInputElement;
      box.checked = this.selectedOutputs.has(key);
      box.addEventListener('change', () => { if (box.checked) this.selectedOutputs.add(key); else this.selectedOutputs.delete(key); });
      return h('label', { class: 'ui-directors__check' }, box, h('span', { text: label }));
    };
    this.outputsWrap.append(
      outputLabel('propostas', tr('Propostas')),
      outputLabel('divergencias', tr('Divergências')),
      outputLabel('decisoes', tr('Decisões')),
      outputLabel('tarefas', tr('Tarefas')),
    );
    this.formSection.append(
      field(tr('Tipo de pauta'), this.discussionSelect),
      field(tr('Quem participar'), this.modeSelect),
      field(tr('Título'), this.titleInput),
      field(tr('Objetivo'), this.objectiveInput),
      field(tr('Pauta (tópicos)'), this.topicsInput),
      field(tr('Critérios de encerramento'), this.criteriaInput),
      h('div', { class: 'ui-meetings__grid2' },
        field(tr('Máximo de rodadas (1–6)'), this.roundsInput),
        field(tr('Duração máxima em minutos (1–30)'), this.minutesInput),
      ),
      field(tr('Política de custo'), this.policySelect),
      h('div', { class: 'ui-meetings__field' }, h('span', { class: 'ui-directors__label', text: tr('Critérios de saída (fecham a reunião quando atendidos)') }), this.outputsWrap),
      h('div', { class: 'ui-meetings__field' }, h('span', { class: 'ui-directors__label', text: tr('Participantes (diretores e especialistas habilitados)') }), this.participantsWrap),
      h('p', { class: 'ui-meetings__note', text: pilotRecommendationNotice() }),
      this.catalogRow,
      this.contextFields,
      this.formError,
      h('div', { class: 'ui-directors__actions' }, this.submitBtn, this.cancelEditBtn),
    );
    this.contextFields.append(field(tr('Projeto do contexto Obsidian (opcional)'), this.contextProjectInput), field(tr('Computador do contexto'), this.contextComputerInput), this.knowledgeHint);
  }

  private async checkEnabled(): Promise<void> {
    try {
      const res = await fetch('/api/meetings/status', { cache: 'no-store' });
      if (!res.ok) { this.enabled = false; this.button.hidden = true; return; }
      const body = await res.json().catch(() => ({})) as { enabled?: boolean };
      this.enabled = body.enabled === true;
      this.checkedEnabled = true;
      this.button.hidden = !this.enabled;
      if (!this.enabled) {
        if (!this.el.hidden) this.close();
        setText(this.status, tr('Sala de Reunião desligada (FX_MEETINGS_ENABLED=0).'));
      }
    } catch {
      this.enabled = false; this.checkedEnabled = true; this.button.hidden = true;
    }
  }

  private async toggle(): Promise<void> {
    if (!this.checkedEnabled) await this.checkEnabled();
    if (!this.enabled) return;
    if (!this.el.hidden) return this.close();
    this.el.hidden = false;
    this.el.setAttribute('aria-hidden', 'false');
    this.button.setAttribute('aria-expanded', 'true');
    await this.refresh(true);
  }

  private close(): void {
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
    this.button.setAttribute('aria-expanded', 'false');
  }

  private async refresh(open = false): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    if (open) setText(this.status, tr('Carregando Sala de Reunião...'));
    try {
      const [statusRes, listRes, catalogRes] = await Promise.all([
        fetch('/api/meetings/options', { cache: 'no-store' }),
        fetch('/api/meetings', { cache: 'no-store' }),
        fetch('/api/project-catalog?limit=200', { cache: 'no-store' }).catch(() => undefined),
      ]);
      if (statusRes.ok) {
        const body = await statusRes.json().catch(() => ({})) as MeetingOptionsResponse;
        this.options = body;
        this.enabled = body.enabled === true;
      }
      if (!this.enabled) {
        setText(this.status, tr('Sala de Reunião desligada (FX_MEETINGS_ENABLED=0).'));
        return;
      }
      if (listRes.ok) {
        const body = await listRes.json().catch(() => ({})) as { meetings?: MeetingListItem[] };
        this.meetings = Array.isArray(body.meetings) ? body.meetings : [];
      }
      this.integrationEnabled = this.options?.catalogEnabled === true;
      this.catalogProjects = [];
      if (this.integrationEnabled && catalogRes?.ok) {
        const body = await catalogRes.json().catch(() => ({})) as { enabled?: boolean; projects?: CatalogProjectOption[] };
        if (body.enabled === true && Array.isArray(body.projects)) {
          this.catalogProjects = body.projects.filter((project) => project.status === 'active'
            && Array.isArray(project.locations) && project.locations.some((location) => location.authorized === true && typeof location.lastConfirmedAt === 'number' && location.lastConfirmedAt > 0));
        }
      }
      this.loaded = true;
      this.renderCatalogProjects();
      this.renderParticipantsForm();
      setText(this.knowledgeHint, this.options?.knowledge.available
        ? tr('Conhecimento Obsidian disponível: notas autorizadas por projeto/computador serão anexadas se você preencher os campos de contexto.')
        : tr('Conhecimento Obsidian indisponível{0}; a reunião pode seguir sem notas autorizadas.', [this.options?.knowledge.reason ? ` (${this.options.knowledge.reason})` : '']));
      setText(this.status, tr('{0} reunião(ões) salva(s) · {1} diretor(es) e {2} especialista(s) disponível(is)', [
        this.meetings.length,
        this.options?.directors.length ?? 0,
        this.options?.specialists.length ?? 0,
      ]));
      if (!this.selectedId) {
        const active = this.meetings.find((m) => ACTIVE_STATUSES.includes(m.status));
        const first = active ?? this.meetings[0];
        if (first) { this.selectedId = first.id; await this.refreshDetail(); }
      } else {
        await this.refreshDetail();
      }
      this.renderDetail();
      this.drawScene();
    } catch {
      setText(this.status, tr('Não foi possível falar com a API local da Sala de Reunião.'));
    } finally {
      this.loading = false;
    }
  }

  private async refreshDetail(): Promise<void> {
    if (!this.selectedId) { this.meeting = undefined; return; }
    try {
      const res = await fetch(`/api/meetings/${encodeURIComponent(this.selectedId)}`, { cache: 'no-store' });
      if (!res.ok) return;
      const body = await res.json().catch(() => ({})) as { meeting?: MeetingRecord };
      if (body.meeting && body.meeting.id === this.selectedId) {
        this.meeting = body.meeting;
        this.renderDetail();
        this.drawScene();
      }
    } catch { /* próximo ciclo */ }
  }

  private renderCatalogProjects(): void {
    const value = this.catalogSelect.value;
    this.catalogRow.hidden = this.discussionKind === 'new-product' || !this.integrationEnabled || !this.catalogProjects.length;
    this.catalogSelect.replaceChildren(
      new Option(tr('Sem projeto do catálogo (manual)'), ''),
      ...this.catalogProjects.map((project) => new Option(project.name, project.id)),
    );
    if (value && [...this.catalogSelect.options].some((option) => option.value === value)) this.catalogSelect.value = value;
  }

  private syncCatalogProject(): void {
    const project = this.catalogProjects.find((item) => item.id === this.catalogSelect.value);
    if (!project) return;
    const locations = (project.locations ?? []).filter((location) => location.authorized === true && typeof location.lastConfirmedAt === 'number' && location.lastConfirmedAt > 0);
    const all = [...(this.options?.directors ?? []), ...(this.options?.specialists ?? [])];
    const participantPc = all.find((option) => this.selectedKeys.has(option.key))?.pc;
    const chosen = locations.find((location) => location.computerId === participantPc)
      ?? (locations.length === 1 ? locations[0] : undefined);
    if (!chosen) return;
    this.contextProjectInput.value = chosen.path;
    this.contextComputerInput.value = chosen.computerId;
  }

  private syncConvocation(): void {
    const allowed = (kind: 'director' | 'specialist') => this.convocationMode === 'both'
      || (this.convocationMode === 'directors' ? kind === 'director' : kind === 'specialist');
    for (const key of this.selectedKeys) {
      if ((key.startsWith('director:') && !allowed('director')) || (key.startsWith('specialist:') && !allowed('specialist'))) this.selectedKeys.delete(key);
    }
    this.catalogRow.hidden = this.discussionKind === 'new-product' || !this.integrationEnabled || !this.catalogProjects.length;
    this.contextFields.hidden = this.discussionKind === 'new-product';
    this.renderParticipantsForm();
  }

  private renderParticipantsForm(): void {
    if (!this.options) return;
    const current = new Set(this.selectedKeys);
    const rows: HTMLElement[] = [];
    const addOption = (option: OptionParticipant) => {
      const box = h('input', { type: 'checkbox' }) as HTMLInputElement;
      box.checked = current.has(option.key) || this.selectedKeys.has(option.key);
      box.addEventListener('change', () => {
        if (box.checked) {
          this.selectedKeys.add(option.key);
          // Facilita a escolha explícita: Codex/pago já sugere a política correspondente (a aprovação continua manual).
          if (option.costKind === 'codex-plan' && this.policySelect.value === 'free-only') this.policySelect.value = 'codex-plan';
          if (option.costKind === 'paid' && this.policySelect.value !== 'paid-approval') this.policySelect.value = 'paid-approval';
          this.syncCatalogProject();
        } else {
          this.selectedKeys.delete(option.key);
        }
      });
      const recommendation = option.costKind === 'free'
        ? modelPilotRecommendationText({ providerID: option.providerID, modelID: option.modelID })
        : '';
      const reason = option.costKind === 'free'
        ? modelPilotRecommendationReasonText({ providerID: option.providerID, modelID: option.modelID })
        : '';
      const role = option.kind === 'specialist' && option.roleHint
        ? ` · ${option.roleHint === 'investigacao' ? tr('investigação') : option.roleHint === 'implementacao' ? tr('implementação') : option.roleHint === 'revisao' ? tr('revisão') : option.roleHint}`
        : '';
      const cost = meetingOptionCostLabel({
        kind: option.kind, engine: option.engine, costKind: option.costKind, ...(option.costPolicy ? { costPolicy: option.costPolicy } : {}),
      });
      const pcs = option.allowedPcs && option.allowedPcs.length > 1 ? ` (+${option.allowedPcs.length - 1})` : '';
      const subtitle = `${option.pcName || option.pc}${pcs} · ${option.engine}/${option.modelID}${option.providerID ? ` (${option.providerID})` : ''}${role} · ${cost}${option.kind === 'director' ? ` (${tr('aprovação por reunião')})` : ''}${recommendation ? ` · ${recommendation}` : ''}${reason ? ` · ${tr('Justificativa')}: ${reason}` : ''}`;
      rows.push(h('label', { class: 'ui-directors__check ui-meetings__participant' }, box,
        h('span', {}, h('strong', { text: `${option.name} — ${option.kind === 'director' ? tr('diretor') : tr('especialista')}` }), h('small', { text: subtitle }))));
    };
    if (this.convocationMode !== 'specialists') for (const option of this.options.directors) addOption(option);
    if (this.convocationMode !== 'directors') for (const option of this.options.specialists) addOption(option);
    if (this.convocationMode !== 'specialists' && this.options.directors.length) {
      rows.unshift(h('div', { class: 'ui-directors__actions' },
        h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Selecionar todos os diretores'), on: { click: () => {
          for (const director of this.options?.directors ?? []) this.selectedKeys.add(director.key);
          this.renderParticipantsForm();
        } } }),
        ...(this.discussionKind === 'existing-project' ? [h('button', {
          class: 'ui-directors__ghost', type: 'button', text: tr('Diretores do projeto'), on: { click: () => {
            const project = this.catalogProjects.find((p) => p.id === this.catalogSelect.value);
            const pcs = new Set((project?.locations ?? []).filter((l) => l.authorized && l.lastConfirmedAt).map((l) => l.computerId));
            for (const director of this.options?.directors ?? []) {
              if (pcs.has(director.pc)) this.selectedKeys.add(director.key);
              else this.selectedKeys.delete(director.key);
            }
            this.renderParticipantsForm();
          } },
        })] : [])));
    }
    if (!rows.length) rows.push(h('p', { class: 'ui-share__empty', text: tr('Nenhum diretor ou especialista habilitado para convocar.') }));
    this.participantsWrap.replaceChildren(...rows);
  }

  private openForm(): void {
    this.editingId = null;
    this.selectedKeys.clear();
    this.selectedOutputs = new Set(['propostas']);
    this.titleInput.value = '';
    this.objectiveInput.value = '';
    this.topicsInput.value = '';
    this.criteriaInput.value = '';
    this.catalogSelect.value = '';
    this.contextProjectInput.value = '';
    this.contextComputerInput.value = '';
    this.roundsInput.value = '3';
    this.minutesInput.value = '10';
    this.policySelect.value = 'free-only';
    this.discussionKind = 'new-product';
    this.convocationMode = 'specialists';
    this.discussionSelect.value = this.discussionKind;
    this.modeSelect.value = this.convocationMode;
    this.renderFormOutputs();
    this.syncConvocation();
    this.setFormError('');
    this.submitBtn.textContent = tr('Iniciar debate');
    this.cancelEditBtn.hidden = true;
    this.formSection.hidden = false;
    this.titleInput.focus();
  }

  private openEditForm(meeting: MeetingRecord): void {
    this.editingId = meeting.id;
    this.titleInput.value = meeting.title;
    this.objectiveInput.value = meeting.agenda.objective;
    this.topicsInput.value = meeting.agenda.topics.join('\n');
    this.criteriaInput.value = meeting.agenda.successCriteria.join('\n');
    if (meeting.projectId && ![...this.catalogSelect.options].some((option) => option.value === meeting.projectId)) {
      this.catalogSelect.append(new Option(meeting.projectName || meeting.projectId, meeting.projectId));
    }
    this.catalogSelect.value = meeting.projectId ?? '';
    this.contextProjectInput.value = meeting.contextRequests[0]?.project ?? '';
    this.contextComputerInput.value = meeting.contextRequests[0]?.computer ?? '';
    this.roundsInput.value = String(meeting.limits.maxRounds);
    this.minutesInput.value = String(Math.max(1, Math.round(meeting.limits.maxDurationMs / 60_000)));
    this.policySelect.value = meeting.costPolicy;
    this.selectedOutputs = new Set(meeting.agenda.requiredOutputs);
    this.selectedKeys = new Set(meeting.participants.map((p) => `${p.kind}:${p.refId}`));
    this.discussionKind = meeting.discussionKind ?? 'existing-project';
    const kinds = new Set(meeting.participants.map((p) => p.kind));
    this.convocationMode = kinds.size > 1 ? 'both' : kinds.has('director') ? 'directors' : 'specialists';
    this.discussionSelect.value = this.discussionKind;
    this.modeSelect.value = this.convocationMode;
    this.renderFormOutputs();
    this.syncConvocation();
    this.setFormError('');
    this.submitBtn.textContent = tr('Salvar rascunho');
    this.cancelEditBtn.hidden = false;
    this.formSection.hidden = false;
    this.titleInput.focus();
  }

  private renderFormOutputs(): void {
    this.outputsWrap.querySelectorAll('input[type="checkbox"]').forEach((el) => {
      const box = el as HTMLInputElement;
      box.checked = this.selectedOutputs.has(box.value);
    });
  }

  private closeForm(): void {
    this.formSection.hidden = true;
    this.editingId = null;
    this.setFormError('');
  }

  private setFormError(text: string): void {
    this.formErrorText = text;
    this.formError.hidden = !text;
    setText(this.formError, text);
  }

  private buildFormPayload(): Record<string, unknown> {
    const options = this.options;
    const participants = [...this.selectedKeys].flatMap((key) => {
      const all = [...(options?.directors ?? []), ...(options?.specialists ?? [])];
      const found = all.find((o) => o.key === key);
      if (!found) return [];
      return [{
        kind: found.kind, refId: found.refId, pc: found.pc, project: found.project, role: 'participant',
      }];
    });
    const contextProject = this.contextProjectInput.value.trim();
    const contextComputer = this.contextComputerInput.value.trim();
    return {
      title: this.titleInput.value.trim(),
      discussionKind: this.discussionKind,
      agenda: {
        objective: this.objectiveInput.value.trim(),
        topics: this.topicsInput.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
        successCriteria: this.criteriaInput.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
        constraints: [],
        requiredOutputs: [...this.selectedOutputs],
      },
      limits: {
        maxRounds: Number(this.roundsInput.value) || 3,
        maxDurationMs: Math.max(1, Number(this.minutesInput.value) || 10) * 60_000,
        maxParticipants: Math.min(8, Math.max(6, participants.length)),
      },
      costPolicy: this.policySelect.value,
      ...(this.discussionKind === 'existing-project' && this.integrationEnabled && this.catalogSelect.value ? { projectId: this.catalogSelect.value }
        : this.editingId ? { projectId: '' } : {}),
      participants,
      contextRequests: this.discussionKind === 'existing-project' && contextProject && contextComputer ? [{ project: contextProject, computer: contextComputer }] : [],
    };
  }

  private async saveForm(): Promise<void> {
    if (this.busyAction) return;
    this.busyAction = true;
    this.submitBtn.disabled = true;
    this.setFormError('');
    let startId: string | undefined;
    try {
      const payload = this.buildFormPayload();
      if (this.selectedKeys.size > 8) throw new Error(tr('Selecione até 8 participantes por reunião.'));
      const editing = this.editingId;
      const res = await fetch(editing ? `/api/meetings/${encodeURIComponent(editing)}` : '/api/meetings', {
        method: editing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({})) as { ok?: boolean; meeting?: MeetingRecord; error?: string };
      if (!res.ok || !body.meeting) throw new Error(body.error || `HTTP ${res.status}`);
      this.selectedId = body.meeting.id;
      this.meeting = body.meeting;
      this.closeForm();
      if (!editing) {
        const pending = body.meeting.approvals.some((a) => a.status === 'pending');
        this.activeTab = pending ? 'approvals' : 'debate';
        if (pending) this.ctx.announce(tr('Rascunho da reunião criado. Revise as aprovações antes de iniciar.'));
        else startId = body.meeting.id;
      } else this.ctx.announce(tr('Rascunho da reunião atualizado.'));
      await this.refresh(false);
      this.renderDetail();
      this.drawScene();
    } catch (error) {
      this.setFormError(error instanceof Error ? error.message : tr('Não foi possível salvar o rascunho da reunião.'));
    } finally {
      this.busyAction = false;
      this.submitBtn.disabled = false;
      this.detailSig = '';
      this.renderDetail();
    }
    if (startId) await this.callAction(startId, 'start', tr('Reunião iniciada.'));
  }

  private async callAction(id: string, action: string, label: string): Promise<void> {
    if (this.busyAction) return;
    this.busyAction = true;
    try {
      const res = await fetch(`/api/meetings/${encodeURIComponent(id)}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const body = await res.json().catch(() => ({})) as { meeting?: MeetingRecord; error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      if (body.meeting) this.meeting = body.meeting;
      if (action === 'start' || action === 'resume') this.activeTab = 'debate';
      this.ctx.announce(label);
      await this.refresh(false);
    } catch (error) {
      setText(this.status, error instanceof Error ? error.message : tr('Não foi possível concluir a ação.'));
    } finally {
      this.busyAction = false;
      this.detailSig = '';
      this.renderDetail();
    }
  }

  private async approve(approvalId: string, decision: 'approve' | 'deny'): Promise<void> {
    if (!this.meeting || this.busyAction) return;
    this.busyAction = true;
    try {
      const res = await fetch(`/api/meetings/${encodeURIComponent(this.meeting.id)}/approvals/${encodeURIComponent(approvalId)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }),
      });
      const body = await res.json().catch(() => ({})) as { meeting?: MeetingRecord; error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      if (body.meeting) this.meeting = body.meeting;
      this.ctx.announce(decision === 'approve' ? tr('Aprovação registrada.') : tr('Aprovação recusada.'));
      await this.refresh(false);
    } catch (error) {
      setText(this.status, error instanceof Error ? error.message : tr('Não foi possível registrar a aprovação.'));
    } finally {
      this.busyAction = false;
      this.detailSig = '';
      this.renderDetail();
    }
  }

  private async decide(decisionId: string, decision: 'approve' | 'reject'): Promise<void> {
    if (!this.meeting || this.busyAction) return;
    this.busyAction = true;
    try {
      const res = await fetch(`/api/meetings/${encodeURIComponent(this.meeting.id)}/decisions/${encodeURIComponent(decisionId)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }),
      });
      const body = await res.json().catch(() => ({})) as { meeting?: MeetingRecord; error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      if (body.meeting) this.meeting = body.meeting;
      this.ctx.announce(decision === 'approve' ? tr('Decisão aprovada.') : tr('Decisão rejeitada.'));
      await this.refresh(false);
    } catch (error) {
      setText(this.status, error instanceof Error ? error.message : tr('Não foi possível registrar a decisão.'));
    } finally {
      this.busyAction = false;
      this.detailSig = '';
      this.renderDetail();
    }
  }

  private async handOff(actionId: string): Promise<void> {
    if (!this.meeting || this.busyAction) return;
    this.busyAction = true;
    try {
      const res = await fetch(`/api/meetings/${encodeURIComponent(this.meeting.id)}/actions/${encodeURIComponent(actionId)}/hand-off`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      const body = await res.json().catch(() => ({})) as { meeting?: MeetingRecord; error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      if (body.meeting) this.meeting = body.meeting;
      this.ctx.announce(tr('Tarefa encaminhada ao diretor responsável.'));
      await this.refresh(false);
    } catch (error) {
      setText(this.status, error instanceof Error ? error.message : tr('Não foi possível encaminhar a tarefa.'));
    } finally {
      this.busyAction = false;
      this.detailSig = '';
      this.renderDetail();
    }
  }

  private async sendHuman(): Promise<void> {
    const draft = this.humanDraft;
    const text = draft.trim();
    if (!text || !this.meeting || this.busyAction) return;
    this.busyAction = true;
    try {
      const res = await fetch(`/api/meetings/${encodeURIComponent(this.meeting.id)}/messages`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
      });
      const body = await res.json().catch(() => ({})) as { meeting?: MeetingRecord; error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      if (body.meeting) this.meeting = body.meeting;
      if (this.humanDraft === draft) this.humanDraft = '';
      await this.refresh(false);
    } catch (error) {
      setText(this.status, error instanceof Error ? error.message : tr('Não foi possível enviar a mensagem.'));
    } finally {
      this.busyAction = false;
      this.detailSig = '';
      this.renderDetail();
    }
  }

  private selectMeeting(id: string): void {
    this.selectedId = id;
    this.activeTab = this.activeTab === 'history' ? 'agenda' : this.activeTab;
    void this.refreshDetail().then(() => this.renderDetail());
  }

  private drawScene(): void {
    drawScene(this.scene, this.meeting);
    if (!this.meeting) {
      setText(this.sceneCaption, tr('Sala vazia: crie uma reunião para convocar participantes.'));
      return;
    }
    const speaking = this.meeting.participants.find((p) => p.status === 'speaking');
    const spoke = this.meeting.participants.filter((p) => p.status === 'spoke').length;
    const total = this.meeting.participants.filter((p) => p.role !== 'observer').length;
    setText(this.sceneCaption, speaking
      ? tr('{0} está falando · rodada {1}/{2} · {3}/{4} participantes falaram', [speaking.name, Math.max(1, this.meeting.currentRound), this.meeting.limits.maxRounds, spoke, total])
      : tr('{0} · rodada {1}/{2} · {3}/{4} participantes falaram', [statusLabel(this.meeting.status), Math.max(0, this.meeting.currentRound), this.meeting.limits.maxRounds, spoke, total]));
  }

  private renderDetail(): void {
    const meeting = this.meeting;
    const selId = this.selectedId;
    const sig = meeting ? `${meeting.id}:${meeting.updatedAt}:${meeting.status}:${meeting.messages.length}:${meeting.proposals.length}:${meeting.divergences.length}:${meeting.decisions.length}:${meeting.actions.length}:${meeting.approvals.map((a) => `${a.id}:${a.status}`).join(',')}:${this.activeTab}` : `${selId ?? 'none'}:${this.activeTab}:${this.meetings.length}`;
    if (sig === this.detailSig && this.formSection.hidden) return;
    const focused = document.activeElement;
    const composerFocus = focused instanceof HTMLTextAreaElement && this.pane.contains(focused)
      && focused.closest('.ui-meetings__composer') ? [focused.selectionStart, focused.selectionEnd] : null;
    this.detailSig = sig;
    this.tabsBar.querySelectorAll('button').forEach((b) => {
      const tab = b.getAttribute('data-tab');
      b.setAttribute('aria-selected', tab === this.activeTab ? 'true' : 'false');
      b.classList.toggle('is-active', tab === this.activeTab);
    });
    if (this.activeTab === 'history') {
      this.detailSection.replaceChildren(this.tabsBar, this.historyView());
      return;
    }
    if (!meeting) {
      this.detailSection.replaceChildren(
        this.tabsBar,
        h('p', { class: 'ui-share__empty', text: tr('Nenhuma reunião selecionada. Crie uma nova reunião ou escolha no histórico.') }),
      );
      return;
    }
    const overview = meetingOverview(meeting);
    const header = h('div', { class: 'ui-meetings__detail-head' },
      h('div', {},
        h('h3', { text: meeting.title }),
        h('small', { text: `${overview.status} · ${tr('rodada')} ${Math.max(0, meeting.currentRound)}/${meeting.limits.maxRounds} · ${tr('limite')} ${Math.round(meeting.limits.maxDurationMs / 60_000)} min · ${tr('consumo')}: ${meeting.cost.source}${meeting.cost.totalCost !== undefined ? ` (US$ ${meeting.cost.totalCost.toFixed(4)})` : ''}` }),
        h('small', { class: 'ui-share__project', text: meeting.projectId
          ? `${tr('Fluxo')}: ${tr('Catálogo')} · ${tr('Catálogo')}: ${meeting.projectName || meeting.projectPath || meeting.projectId} (${meeting.projectId})${meeting.projectPath ? ` · ${tr('Local autorizado')}: ${meeting.projectPath}` : ''}${meeting.computerId ? ` @ ${meeting.computerId}` : ''}`
          : `${tr('Fluxo')}: ${tr('Fluxo legado')}` }),
      ),
      this.detailActions(meeting),
    );
    const metric = (key: string, label: string, value: string, title?: string) => h('div', {
      class: 'ui-meetings__metric', attrs: { 'data-metric': key }, ...(title ? { title } : {}),
    }, h('small', { text: label }), h('strong', { text: value }));
    const quick = h('div', { class: 'ui-meetings__quick' },
      overview.ataReady ? h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Ver ata'), attrs: { 'data-action': 'open-ata' }, on: { click: () => { this.activeTab = 'ata'; this.renderDetail(); } } }) : null,
      meeting.decisions.length ? h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Ver decisões'), attrs: { 'data-action': 'open-decisions' }, on: { click: () => { this.activeTab = 'decisions'; this.renderDetail(); } } }) : null,
    );
    const metrics = h('div', { class: 'ui-meetings__metrics', attrs: { 'data-role': 'meeting-overview' } },
      metric('status', tr('Estado'), `${overview.status}${overview.closingReason ? ` · ${overview.closingReason}` : ''}`),
      metric('round', tr('Rodada atual'), overview.roundText),
      metric('participants', tr('Participantes'), overview.participantsText),
      metric('cost', tr('Consumo'), overview.costText, `${tr('Tokens')}: ${overview.tokensText}`),
      metric('decisions', tr('Decisões'), `${overview.decisionsCount}${overview.pendingDecisions ? ` · ${overview.pendingDecisions} ${tr('pendente(s)')}` : ''}`),
      quick.childElementCount ? quick : null,
    );
    const pausedBanner = overview.paused
      ? h('div', { class: 'ui-meetings__alert ui-meetings__alert--paused' }, h('strong', { text: tr('Reunião pausada') }), h('span', { text: ` ${tr('Retome para continuar ou encerre para gerar a ata.')}` }))
      : null;
    const executionBanner = overview.executionPending
      ? h('div', { class: 'ui-meetings__alert' }, h('strong', { text: tr('Encerramento pendente') }), h('span', { text: ` ${tr('Aguardando confirmação de encerramento da execução pendente; o alvo continua bloqueado.')}` }))
      : null;
    const pending = meeting.approvals.filter((a) => a.status === 'pending');
    const banner = pending.length
      ? h('div', { class: 'ui-meetings__alert' }, h('strong', { text: tr('Aprovação humana necessária') }),
        h('span', { text: ` ${pending.map((a) => a.details.slice(0, 120)).join(' · ')}` }),
        h('button', { class: 'ui-directors__primary', type: 'button', text: tr('Ver aprovações'), on: { click: () => { this.activeTab = 'approvals'; this.renderDetail(); } } }))
      : null;
    this.detailSection.replaceChildren(
      this.tabsBar, header, metrics,
      ...(pausedBanner ? [pausedBanner] : []),
      ...(executionBanner ? [executionBanner] : []),
      ...(banner ? [banner] : []),
      this.pane,
    );
    const paneContent = (() => {
      switch (this.activeTab) {
        case 'agenda': return this.agendaPane(meeting);
        case 'ata': return this.ataPane(meeting);
        case 'debate': return this.debatePane(meeting);
        case 'proposals': return this.proposalsPane(meeting);
        case 'decisions': return this.decisionsPane(meeting);
        case 'approvals': return this.approvalsPane(meeting);
        default: return this.costPane(meeting);
      }
    })();
    this.pane.replaceChildren(paneContent);
    if (composerFocus) {
      const input = this.pane.querySelector<HTMLTextAreaElement>('.ui-meetings__composer textarea');
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(composerFocus[0], composerFocus[1]);
    }
  }

  private detailActions(meeting: MeetingRecord): HTMLElement {
    const actions: HTMLElement[] = [];
    const btn = (label: string, action: string, cls = 'ui-directors__ghost') => h('button', {
      class: cls, type: 'button', text: label, attrs: { disabled: this.busyAction },
      on: { click: () => void this.callAction(meeting.id, action, label) },
    });
    for (const kind of meetingUiActions(meeting)) {
      if (kind === 'start') {
        actions.push(h('button', { class: 'ui-directors__primary', type: 'button', text: tr('Iniciar reunião'), attrs: { disabled: this.busyAction, 'data-action': 'start-meeting' }, on: { click: () => void this.callAction(meeting.id, 'start', tr('Reunião iniciada.')) } }));
      } else if (kind === 'edit') {
        actions.push(h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Editar rascunho'), attrs: { 'data-action': 'edit-meeting' }, on: { click: () => this.openEditForm(meeting) } }));
      } else if (kind === 'cancel') {
        actions.push(h('button', { class: 'ui-directors__danger', type: 'button', text: tr('Cancelar reunião'), attrs: { disabled: this.busyAction, 'data-action': 'cancel-meeting' }, on: { click: () => void this.callAction(meeting.id, 'stop', tr('Reunião cancelada.')) } }));
      } else if (kind === 'pause') {
        actions.push(h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Pausar'), attrs: { disabled: this.busyAction, 'data-action': 'pause-meeting' }, on: { click: () => void this.callAction(meeting.id, 'pause', tr('Reunião pausada.')) } }));
      } else if (kind === 'resume') {
        actions.push(h('button', { class: 'ui-directors__primary', type: 'button', text: tr('Retomar'), attrs: { disabled: this.busyAction, 'data-action': 'resume-meeting' }, on: { click: () => void this.callAction(meeting.id, 'resume', tr('Reunião retomada.')) } }));
      } else if (kind === 'stop') {
        actions.push(h('button', { class: 'ui-directors__danger', type: 'button', text: tr('Encerrar e gerar ata'), attrs: { disabled: this.busyAction, 'data-action': 'stop-meeting' }, on: { click: () => void this.callAction(meeting.id, 'stop', tr('Encerramento solicitado; a ata será gerada ao concluir.')) } }));
      } else if (kind === 'archive') {
        actions.push(btn(tr('Arquivar'), 'archive'));
      }
    }
    return h('div', { class: 'ui-directors__actions' }, ...actions);
  }

  private agendaPane(meeting: MeetingRecord): HTMLElement {
    const list = (items: string[]) => items.length
      ? h('ul', { class: 'ui-meetings__list' }, ...items.map((item) => h('li', { text: item })))
      : h('p', { class: 'ui-share__empty', text: tr('nenhum') });
    return h('div', { class: 'ui-meetings__pane-body' },
      h('h4', { text: tr('Objetivo') }), h('p', { text: meeting.agenda.objective }),
      h('h4', { text: tr('Pauta') }), list(meeting.agenda.topics),
      h('h4', { text: tr('Critérios de encerramento') }), list(meeting.agenda.successCriteria),
      h('h4', { text: tr('Participantes') }),
      h('div', { class: 'ui-meetings__participant-list' }, ...meeting.participants.map((p) => h('article', { class: 'ui-share__item' },
        h('div', { class: 'ui-share__route' }, h('strong', { text: p.name }), h('span', { text: ` · ${p.kind === 'director' ? tr('diretor') : tr('especialista')} · ${participantStatusLabel(p.status)}` })),
        h('small', { class: 'ui-share__project', text: `${p.pcName} (${p.pc}) · ${p.engine}/${p.modelID} · ${costKindLabel(p.costKind)} · ${p.costPolicy}${p.paidApproved ? ` · ${tr('pago aprovado')}` : ''}${p.codexPlanApproved ? ` · ${tr('Codex aprovado')}` : ''}${p.costKind === 'free' && modelPilotRecommendationText({ providerID: p.providerID, modelID: p.modelID }) ? ` · ${modelPilotRecommendationText({ providerID: p.providerID, modelID: p.modelID })}` : ''}` }),
        h('small', { class: 'ui-share__project', text: `${tr('projeto')}: ${p.project}` }),
        (p.executionPending || p.cancelError || p.lateResultIgnored || p.cancelFailed) ? h('small', { class: 'ui-meetings__note' }, `${[
          p.executionPending ? tr('execução pendente') : '',
          p.cancelFailed ? tr('interrupção não confirmada: {0}', [p.cancelError || tr('sem confirmação')]) : '',
          p.lateResultIgnored ? tr('resposta tardia ignorada') : '',
        ].filter(Boolean).join(' · ')}`) : null,
      ))),
      meeting.contextSnapshot ? h('p', { class: 'ui-meetings__note', text: meeting.contextSnapshot.available
        ? tr('Contexto Obsidian autorizado incluído ({0} citação(ões)).', [meeting.contextSnapshot.citations.length])
        : tr('Contexto Obsidian indisponível{0}; a reunião segue sem notas.', [meeting.contextSnapshot.reason ? ` (${meeting.contextSnapshot.reason})` : '']) }) : null,
      meeting.summary?.text ? h('div', { class: 'ui-directors__actions' }, h('button', {
        class: 'ui-directors__ghost', type: 'button', text: tr('Abrir ata'), attrs: { 'data-action': 'open-ata' },
        on: { click: () => { this.activeTab = 'ata'; this.renderDetail(); } },
      })) : null,
    );
  }

  private ataPane(meeting: MeetingRecord): HTMLElement {
    const ata = meetingAtaText(meeting);
    const overview = meetingOverview(meeting);
    const decisions = meeting.decisions.length
      ? meeting.decisions.map((d: MeetingDecision) => h('article', { class: 'ui-share__item' },
        h('div', { class: 'ui-share__route' }, h('strong', { text: d.title }), h('span', { text: ` · ${d.status}${d.approvedBy ? ` (${d.approvedBy})` : ''}` })),
        h('p', { class: 'ui-share__message', text: d.text }),
        d.status === 'proposed' ? h('div', { class: 'ui-directors__actions' },
          h('button', { class: 'ui-directors__primary', type: 'button', text: tr('Aprovar decisão'), on: { click: () => void this.decide(d.id, 'approve') } }),
          h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Rejeitar'), on: { click: () => void this.decide(d.id, 'reject') } }),
        ) : null,
      ))
      : [h('p', { class: 'ui-share__empty', text: tr('Nenhuma decisão registrada.') })];
    const copyBtn = ata
      ? h('button', {
        class: 'ui-directors__ghost', type: 'button', text: tr('Copiar ata'), attrs: { 'data-action': 'copy-ata' },
        on: { click: () => { void copyText(ata).then((ok) => { if (ok) this.ctx.announce(tr('Ata copiada.')); }); } },
      })
      : null;
    return h('div', { class: 'ui-meetings__pane-body' },
      h('div', { class: 'ui-meetings__pane-head' }, h('h4', { text: tr('Ata') }), copyBtn),
      ata
        ? h('pre', { class: 'ui-meetings__ata', attrs: { 'data-role': 'meeting-ata' }, text: ata })
        : h('p', { class: 'ui-share__empty', text: tr('A ata é gerada automaticamente ao encerrar a reunião.') }),
      h('p', { class: 'ui-meetings__note', text: `${tr('Encerramento')}: ${overview.closingReason || '—'} · ${tr('Propostas')}: ${overview.proposalsCount} · ${tr('Divergências')}: ${overview.divergencesCount} · ${tr('Decisões')}: ${overview.decisionsCount} · ${tr('Tarefas')}: ${overview.actionsCount}` }),
      h('div', { class: 'ui-directors__actions' },
        h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Abrir decisões e tarefas'), attrs: { 'data-action': 'open-decisions' }, on: { click: () => { this.activeTab = 'decisions'; this.renderDetail(); } } }),
      ),
      h('h4', { text: tr('Decisões') }),
      ...decisions,
    );
  }

  private debatePane(meeting: MeetingRecord): HTMLElement {
    const nameOf = (id?: string) => meeting.participants.find((p) => p.id === id)?.name ?? (id ? tr('Sistema') : tr('Moderador'));
    const messages = meeting.messages.map((m) => h('article', { class: `ui-meetings__message ui-meetings__message--${m.role}` },
      h('small', { text: `${m.round > 0 ? `${tr('rodada')} ${m.round} · ` : ''}${m.role === 'chair' ? tr('Presidência') : m.role === 'participant' ? nameOf(m.participantId) : m.role === 'moderator' ? tr('Moderador') : tr('Sistema')} · ${timeText(m.at)}${m.costKind ? ` · ${costKindLabel(m.costKind)}` : ''}${m.parse === 'fallback' ? ` · ${tr('saída não estruturada')}` : ''}` }),
      h('p', { text: m.text }),
      m.citations?.length ? h('small', { text: `${tr('Evidências')}: ${m.citations.join(', ')}` }) : null,
    ));
    const canWrite = ['running', 'paused', 'awaiting-approval'].includes(meeting.status);
    const composer = canWrite ? (() => {
      const input = h('textarea', { class: 'ui-directors__textarea', attrs: { rows: 2, maxlength: 4000, placeholder: tr('Mensagem da presidência para o debate') } }) as HTMLTextAreaElement;
      input.value = this.humanDraft;
      input.addEventListener('input', () => { this.humanDraft = input.value; });
      return h('div', { class: 'ui-meetings__composer' }, input,
        h('button', { class: 'ui-directors__primary', type: 'button', text: tr('Enviar mensagem'), on: { click: () => void this.sendHuman() } }));
    })() : null;
    return h('div', { class: 'ui-meetings__pane-body' },
      h('div', { class: 'ui-meetings__messages' }, ...(messages.length ? messages : [h('p', { class: 'ui-share__empty', text: tr('Nenhuma fala ainda.') })])),
      composer,
    );
  }

  private proposalsPane(meeting: MeetingRecord): HTMLElement {
    const nameOf = (id: string) => meeting.participants.find((p) => p.id === id)?.name ?? id;
    return h('div', { class: 'ui-meetings__pane-body' },
      h('h4', { text: tr('Propostas') }),
      ...(meeting.proposals.length ? meeting.proposals.map((p) => h('article', { class: 'ui-share__item' },
        h('div', { class: 'ui-share__route' }, h('strong', { text: p.title }), h('span', { text: ` · ${p.status} · ${tr('rodada')} ${p.round}` })),
        h('small', { class: 'ui-share__project', text: `${nameOf(p.authorParticipantId)}${p.advisoryVotes?.length ? ` · ${tr('votos consultivos')}: ${p.advisoryVotes.map((v) => `${nameOf(v.participantId)}=${v.vote}`).join(', ')}` : ''}` }),
        h('p', { class: 'ui-share__message', text: p.text }),
        p.rationale ? h('small', { text: `${tr('Justificativa')}: ${p.rationale}` }) : null,
      )) : [h('p', { class: 'ui-share__empty', text: tr('Nenhuma proposta registrada.') })]),
      h('h4', { text: tr('Divergências') }),
      ...(meeting.divergences.length ? meeting.divergences.map((d) => h('article', { class: 'ui-share__item' },
        h('div', { class: 'ui-share__route' }, h('strong', { text: d.topic }), h('span', { text: ` · ${tr('severidade')} ${d.severity}` })),
        ...d.positions.map((pos) => h('p', { class: 'ui-share__message', text: `${nameOf(pos.participantId)}: ${pos.text}` })),
      )) : [h('p', { class: 'ui-share__empty', text: tr('Nenhuma divergência registrada.') })]),
    );
  }

  private decisionsPane(meeting: MeetingRecord): HTMLElement {
    const approvalOf = (action: MeetingAction): MeetingApproval | undefined => meeting.approvals.find((a) => a.kind === 'action' && a.subject === action.id);
    const decisionTitle = (id?: string) => meeting.decisions.find((d) => d.id === id)?.title;
    return h('div', { class: 'ui-meetings__pane-body' },
      h('h4', { text: tr('Decisões') }),
      ...(meeting.decisions.length ? meeting.decisions.map((d: MeetingDecision) => h('article', { class: 'ui-share__item' },
        h('div', { class: 'ui-share__route' }, h('strong', { text: d.title }), h('span', { text: ` · ${d.status}${d.approvedBy ? ` (${d.approvedBy})` : ''}` })),
        h('p', { class: 'ui-share__message', text: d.text }),
        d.status === 'proposed' ? h('div', { class: 'ui-directors__actions' },
          h('button', { class: 'ui-directors__primary', type: 'button', text: tr('Aprovar decisão'), on: { click: () => void this.decide(d.id, 'approve') } }),
          h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Rejeitar'), on: { click: () => void this.decide(d.id, 'reject') } }),
        ) : null,
      )) : [h('p', { class: 'ui-share__empty', text: tr('Nenhuma decisão registrada.') })]),
      h('h4', { text: tr('Tarefas e encaminhamento') }),
      ...(meeting.actions.length ? meeting.actions.map((action) => {
        const approval = approvalOf(action);
        const decision = decisionTitle(action.decisionId);
        const blockReason = meetingActionBlockReason(meeting, action);
        return h('article', { class: 'ui-share__item' },
          h('div', { class: 'ui-share__route' }, h('strong', { text: action.title }), h('span', { text: ` · ${action.status}` })),
          h('small', { class: 'ui-share__project', text: `${tr('responsável')}: ${action.ownerDirectorId || tr('sem responsável')} · ${tr('PC')}: ${action.pc || '—'} · ${tr('modo')}: ${action.mode} · ${tr('prioridade')}: ${action.priority} · ${action.requiresAuthorization ? tr('exige aprovação humana') : tr('baixo risco')}` }),
          h('p', { class: 'ui-share__message', text: action.description }),
          decision ? h('small', { text: `${tr('Decisão vinculada')}: ${decision}` }) : null,
          approval ? h('small', { text: `${tr('Aprovação da ação')}: ${approval.status} — ${approval.details}` }) : null,
          blockReason && action.status !== 'handed-off' ? h('small', { class: 'ui-meetings__note', text: blockReason }) : null,
          meeting.status === 'closed' && action.status !== 'handed-off' && action.ownerDirectorId
            ? h('div', { class: 'ui-directors__actions' }, h('button', {
              class: 'ui-directors__primary', type: 'button', text: tr('Enviar ao diretor responsável'),
              attrs: { disabled: this.busyAction || Boolean(blockReason), 'data-action': 'hand-off', ...(blockReason ? { title: blockReason } : {}) },
              on: { click: () => void this.handOff(action.id) },
            })) : null,
          action.status === 'handed-off' ? h('small', { class: 'ui-meetings__ok', text: tr('Encaminhada ao diretor em {0}', [timeText(action.handedOffAt)]) }) : null,
        );
      }) : [h('p', { class: 'ui-share__empty', text: tr('Nenhuma tarefa registrada.') })]),
    );
  }

  private approvalsPane(meeting: MeetingRecord): HTMLElement {
    if (!meeting.approvals.length) return h('div', { class: 'ui-meetings__pane-body' }, h('p', { class: 'ui-share__empty', text: tr('Nenhuma aprovação necessária nesta reunião.') }));
    return h('div', { class: 'ui-meetings__pane-body' }, ...meeting.approvals.map((a) => h('article', { class: 'ui-share__item' },
      h('div', { class: 'ui-share__route' }, h('strong', { text: `${a.kind === 'paid-model' ? tr('Modelo pago') : a.kind === 'codex-plan' ? tr('Codex do plano') : tr('Ação')} · ${a.status}` })),
      h('p', { class: 'ui-share__message', text: a.details }),
      h('small', { text: `${tr('Solicitada em')} ${timeText(a.requestedAt)}${a.decidedAt ? ` · ${tr('decidida em')} ${timeText(a.decidedAt)}${a.decidedBy ? ` ${tr('por')} ${a.decidedBy}` : ''}` : ''}` }),
      a.status === 'pending' ? h('div', { class: 'ui-directors__actions' },
        h('button', { class: 'ui-directors__primary', type: 'button', text: tr('Aprovar'), on: { click: () => void this.approve(a.id, 'approve') } }),
        h('button', { class: 'ui-directors__danger', type: 'button', text: tr('Recusar'), on: { click: () => void this.approve(a.id, 'deny') } }),
      ) : null,
    )));
  }

  private costPane(meeting: MeetingRecord): HTMLElement {
    const nameOf = (id: string) => meeting.participants.find((p) => p.id === id)?.name ?? id;
    return h('div', { class: 'ui-meetings__pane-body' },
      h('p', { text: tr('Fonte do consumo: {0}', [meeting.cost.source]) }),
      h('p', { text: `${tr('Custo total')}: ${meeting.cost.totalCost !== undefined ? `US$ ${meeting.cost.totalCost.toFixed(4)}` : tr('não informado')} · ${tr('Tokens')}: ${meeting.cost.tokensIn ?? '—'}/${meeting.cost.tokensOut ?? '—'}` }),
      ...(meeting.cost.byParticipant.length ? meeting.cost.byParticipant.map((entry) => h('p', { class: 'ui-share__message', text: `${nameOf(entry.participantId)}: ${entry.cost !== undefined ? `US$ ${entry.cost.toFixed(4)}` : tr('custo não informado')}${entry.tokensIn !== undefined || entry.tokensOut !== undefined ? ` · tokens ${entry.tokensIn ?? '?'}/${entry.tokensOut ?? '?'}` : ''}` })) : [h('p', { class: 'ui-share__empty', text: tr('Nenhum custo reportado pelos participantes.') })]),
    );
  }

  private historyView(): HTMLElement {
    const list = this.meetings.length ? this.meetings.map((m) => h('button', {
      class: `ui-meetings__history-row${m.id === this.selectedId ? ' is-active' : ''}`, type: 'button',
      on: { click: () => { this.activeTab = 'agenda'; this.selectMeeting(m.id); } },
    },
      h('strong', { text: m.title }),
      h('span', { text: `${statusLabel(m.status)} · ${timeText(m.updatedAt)}${m.pendingApprovals ? ` · ${m.pendingApprovals} ${tr('aprovação(ões) pendente(s)')}` : ''}` }),
      h('small', { text: `${m.participantCount} ${tr('participante(s)')} · ${m.proposalCount} ${tr('proposta(s)')} · ${m.decisionCount} ${tr('decisão(ões)')} · ${m.actionCount} ${tr('tarefa(s)')}` }),
    )) : [h('p', { class: 'ui-share__empty', text: tr('Nenhuma reunião registrada.') })];
    return h('div', { class: 'ui-meetings__pane-body' }, ...list);
  }
}

export function meetingStatusLabel(status: MeetingStatus): string {
  return statusLabel(status);
}
