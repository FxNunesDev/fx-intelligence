// Tela Automações: inventário somente leitura do Agendador de Tarefas do Notebook e dos Workers.
// Não executa nem modifica tarefas; os dados vêm exclusivamente da API local do FX.
import type { UiComponent, UiContext } from './context';
import { h, setText } from './dom';
import { ICONS } from './icons';
import { intlLocale, tr } from '../../../shared/i18n';
import { diagnoseAutomation, type AutomationDiagnosticAction } from '../../../shared/automation-diagnostics';
import type {
  AutomationAttentionItem,
  AutomationBusinessStatus,
  AutomationComputer,
  AutomationCriterion,
  AutomationEvidenceCheck,
  AutomationHistoryEvent,
  AutomationSnapshot,
  AutomationTask,
  AutomationTaskEvidence,
  AutomationTechnicalStatus,
} from '../../../shared/automations';
import { describeAutomationTrigger, interpretAutomationResult } from '../../../shared/automations';
import { linkAutomationTasks, type AutomationProjectLink, type CatalogComputer, type ProjectRecord } from '../../../shared/project-catalog';

type StatusFilter = '' | 'running' | 'scheduled' | 'error' | 'disabled' | 'never-run' | 'unknown' | 'offline' | 'stale';
type BusinessFilter = '' | AutomationBusinessStatus;

const POLL_MS = 30_000;

function option(label: string, value: string): HTMLOptionElement {
  const el = h('option', { text: label, attrs: { value } });
  el.value = value;
  return el;
}

function resultHex(code: number | undefined): string {
  return interpretAutomationResult(code)?.hex ?? '—';
}

function dateText(ms: number | undefined, fallback = '—'): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return fallback;
  try {
    return new Date(ms).toLocaleString(intlLocale(), { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch {
    return new Date(ms).toISOString().replace('T', ' ').slice(0, 16);
  }
}

function technicalStatusLabel(status: AutomationTechnicalStatus | 'offline'): string {
  switch (status) {
    case 'running': return tr('Executando');
    case 'scheduled': return tr('Agendada');
    case 'disabled': return tr('Desabilitada');
    case 'never-run': return tr('Nunca executada');
    case 'error': return tr('Com erro');
    case 'ok': return tr('Sem erro técnico');
    case 'offline': return tr('Offline');
    default: return tr('Desconhecida');
  }
}

function technicalTone(status: AutomationTechnicalStatus | 'offline'): string {
  switch (status) {
    case 'running': return 'running';
    case 'scheduled': return 'scheduled';
    case 'disabled': return 'disabled';
    case 'never-run': return 'never';
    case 'error': return 'error';
    case 'ok': return 'ok';
    case 'offline': return 'offline';
    default: return 'unknown';
  }
}

function businessStatusLabel(status: AutomationBusinessStatus | undefined): string {
  switch (status) {
    case 'verified-ok': return tr('Resultado comprovado');
    case 'verified-failed': return tr('Resultado com falha');
    case 'evidence-expired': return tr('Evidência vencida');
    default: return tr('Resultado ainda não verificado');
  }
}

function businessTone(status: AutomationBusinessStatus | undefined): string {
  switch (status) {
    case 'verified-ok': return 'business-ok';
    case 'verified-failed': return 'business-failed';
    case 'evidence-expired': return 'business-expired';
    default: return 'business-unknown';
  }
}

function evidenceReasonLabel(reason: string | undefined): string {
  switch (reason) {
    case 'ok': return tr('evidência conferida');
    case 'missing': return tr('arquivo de saída ausente');
    case 'not-file': return tr('o caminho não é um arquivo');
    case 'too-small': return tr('arquivo menor que o tamanho mínimo');
    case 'too-large': return tr('arquivo maior que o tamanho máximo');
    case 'too-old': return tr('arquivo sem atualização dentro da validade');
    case 'access-denied': return tr('acesso negado');
    case 'path-not-authorized': return tr('caminho fora dos diretórios autorizados');
    case 'error': return tr('erro ao ler os metadados');
    case 'job-invalid-json': return tr('JSON operacional do ciclo da rotina inválido');
    case 'job-invalid-schema': return tr('esquema do marcador do ciclo da rotina inválido ou adulterado');
    case 'job-timestamp-invalid': return tr('timestamp do ciclo da rotina inválido');
    case 'job-timestamp-future': return tr('timestamp do ciclo da rotina está no futuro');
    case 'job-dry-run': return tr('execução dry-run/homologação não comprova conclusão');
    case 'job-failed': return tr('ciclo da rotina terminou com falha');
    case 'job-postponed': return tr('ciclo da rotina adiado');
    case 'job-blocked': return tr('ciclo da rotina bloqueado');
    case 'job-validation-unavailable': return tr('validação do marcador da rotina indisponível neste computador');
    case 'no-criteria': return tr('sem critério de evidência cadastrado');
    case 'not-checked': return tr('ainda não verificado');
    default: return tr('não verificado');
  }
}

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${Math.trunc(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function evidenceCheckLabel(check: AutomationEvidenceCheck): string {
  if (check.state === 'ok') return tr('Evidência conferida');
  if (check.state === 'expired') return tr('Evidência vencida');
  if (check.state === 'denied') return tr('Acesso negado');
  if (check.state === 'error') return tr('Erro na verificação');
  return evidenceReasonLabel(check.reason);
}

function evidenceCheckDescription(check: AutomationEvidenceCheck): string {
  const parts: string[] = [evidenceReasonLabel(check.reason)];
  if (check.jobCycle) {
    const marker = check.jobCycle;
    parts.push(tr('Ciclo da rotina: {0} · código {1} · execução {2} · {3}', [marker.status, String(marker.codigo), marker.execucao, marker.timestamp]));
    if (marker.dry_run) parts.push(tr('dry-run'));
    if (marker.etapa) parts.push(tr('etapa: {0}', [marker.etapa]));
  }
  if (check.exists === false) parts.push(tr('arquivo inexistente'));
  if (typeof check.sizeBytes === 'number') parts.push(tr('Tamanho: {0}', [formatBytes(check.sizeBytes)]));
  if (typeof check.modifiedAt === 'number') parts.push(tr('Atualizado em {0}', [dateText(check.modifiedAt)]));
  if (typeof check.minSizeBytes === 'number') parts.push(tr('Mínimo: {0}', [formatBytes(check.minSizeBytes)]));
  if (typeof check.maxAgeMinutes === 'number') parts.push(tr('Validade: {0} min', [String(check.maxAgeMinutes)]));
  if (check.error) parts.push(check.error);
  return parts.join(' · ');
}

function resultLabel(code: number | undefined): string {
  const info = interpretAutomationResult(code);
  if (!info) return tr('Sem resultado');
  switch (info.kind) {
    case 'ok': return tr('Sem erro técnico');
    case 'running': return tr('Executando');
    case 'disabled': return tr('Desabilitada');
    case 'not-run': return tr('Nunca executada');
    case 'ready': return tr('Pronta');
    case 'error': return tr('Com erro');
    default: return tr('Código do Agendador');
  }
}

function resultDescription(code: number | undefined): string {
  const info = interpretAutomationResult(code);
  if (!info) return tr('O Agendador não informou um código de resultado.');
  switch (info.code) {
    case 0x00000000: return tr('A execução terminou sem erro técnico informado. Isso não comprova o resultado de negócio.');
    case 0x00041300: return tr('A tarefa está pronta para rodar no próximo horário agendado.');
    case 0x00041301: return tr('A tarefa está executando agora.');
    case 0x00041302: return tr('A tarefa está desabilitada e não roda nos horários agendados.');
    case 0x00041303: return tr('A tarefa ainda não foi executada.');
    case 0x00041304: return tr('Não há mais execuções agendadas para esta tarefa.');
    case 0x00041305: return tr('Propriedades necessárias para agendar a tarefa não estão definidas.');
    case 0x00041306: return tr('A última execução foi encerrada pelo usuário ou pelo limite de tempo.');
    case 0x00041307: return tr('A tarefa não tem gatilhos válidos ou os gatilhos estão desabilitados.');
    case 0x00041308: return tr('Gatilhos de evento não têm horário fixo de execução.');
    case 0x8004131f: return tr('Uma instância desta tarefa já estava em execução.');
    default: return tr('Código de retorno técnico da última execução.');
  }
}

function historyText(event: AutomationHistoryEvent): string {
  const data = event.data ?? {};
  const prev = typeof data.previous === 'number' ? resultHex(data.previous) : tr('desconhecido');
  const next = typeof data.next === 'number' ? resultHex(data.next) : tr('desconhecido');
  switch (event.kind) {
    case 'task-discovered': return tr('Nova automação observada pelo FX');
    case 'task-removed': return tr('Automação removida do Agendador (confirmado por coleta completa)');
    case 'last-run': return tr('Nova execução detectada');
    case 'result-changed': return tr('Resultado mudou de {0} para {1}', [prev, next]);
    case 'status-changed': return tr('Estado técnico mudou de {0} para {1}', [String(data.previous ?? '—'), String(data.next ?? '—')]);
    case 'enabled': return tr('Automação habilitada');
    case 'disabled': return tr('Automação desabilitada');
    case 'computer-offline': return tr('Computador ficou indisponível; último inventário preservado');
    case 'computer-reconnected': return tr('Computador voltou a responder');
    case 'collection-failed': return tr('Falha na coleta: {0}', [String(data.error ?? '—')]);
    case 'collection-recovered': return tr('A coleta voltou a funcionar');
    case 'business-verified': return tr('Resultado de negócio comprovado por evidência');
    case 'business-failed': return tr('Resultado de negócio com falha: {0}', [evidenceReasonLabel(String(data.reason ?? ''))]);
    case 'business-expired': return tr('Evidência de resultado vencida');
    case 'business-unverified': return tr('Resultado de negócio voltou a não verificado');
    default: return event.message;
  }
}

function attentionText(item: AutomationAttentionItem): string {
  switch (item.kind) {
    case 'task-error': return tr('{0} · última execução com erro ({1})', [item.taskName ?? tr('rotina'), resultHex(item.resultCode)]);
    case 'missed-runs': return tr('{0} · {1} execução(ões) perdida(s)', [item.taskName ?? tr('rotina'), String(item.missedRuns ?? 0)]);
    case 'needs-verification': return tr('{0} · precisa de verificação', [item.taskName ?? tr('rotina')]);
    case 'stale-data': return item.taskId ? tr('{0} · informação desatualizada', [item.taskName ?? tr('rotina')]) : tr('{0} · informação desatualizada', [item.computerName]);
    case 'computer-offline': return tr('{0} · computador desconectado (último inventário preservado)', [item.computerName]);
    case 'collection-failed': return tr('{0} · falha de coleta: {1}', [item.computerName, item.error ?? tr('erro desconhecido')]);
    case 'business-failed': return tr('{0} · resultado com falha · {1} · evidência: {2} · verificado em {3}', [item.taskName ?? tr('rotina'), evidenceReasonLabel(item.evidenceReason), item.evidencePath ?? '—', dateText(item.verifiedAt)]);
    case 'business-expired': return tr('{0} · evidência vencida · {1} · evidência: {2} · verificado em {3}', [item.taskName ?? tr('rotina'), evidenceReasonLabel(item.evidenceReason), item.evidencePath ?? '—', dateText(item.verifiedAt)]);
    case 'business-unverified': return tr('{0} · resultado não verificado · {1} · evidência: {2} · verificado em {3}', [item.taskName ?? tr('rotina'), evidenceReasonLabel(item.evidenceReason), item.evidencePath ?? '—', dateText(item.verifiedAt)]);
    default: return item.computerName;
  }
}

export class AutomationsPanel implements UiComponent {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private readonly workspace: HTMLElement;
  private readonly subtitle: HTMLElement;
  private readonly lastUpdate: HTMLElement;
  private readonly refreshButton: HTMLButtonElement;
  private readonly errorBanner: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly attention: HTMLElement;
  private readonly tableWrap: HTMLElement;
  private readonly tableBody: HTMLTableSectionElement;
  private readonly empty: HTMLElement;
  private readonly computerFilter: HTMLSelectElement;
  private readonly projectFilter: HTMLSelectElement;
  private readonly statusFilter: HTMLSelectElement;
  private readonly businessFilter: HTMLSelectElement;
  private readonly searchInput: HTMLInputElement;
  private readonly discoveryWrap: HTMLElement;
  private readonly discoveryInput: HTMLInputElement;
  private readonly discoveryLabel: HTMLElement;
  private readonly detail: HTMLElement;
  private readonly detailContent: HTMLElement;
  private data: AutomationSnapshot | null = null;
  private catalogProjects: ProjectRecord[] = [];
  private projectLinks = new Map<string, AutomationProjectLink>();
  private loading = false;
  private refreshing = false;
  private requestError: string | null = null;
  private lastSuccessAt: number | undefined;
  private includeCandidates = false;
  private selectedId: string | null = null;
  private detailTask: AutomationTask | undefined;
  private detailComputer: AutomationComputer | undefined;
  private detailHistory: AutomationHistoryEvent[] = [];
  private detailCriteria: AutomationCriterion[] = [];
  private detailEvidence: AutomationTaskEvidence | undefined;
  private detailAllowedRoots: string[] = [];
  private detailLoading = false;
  private criteriaBusy = false;
  private criteriaError: string | null = null;
  private criterionDraft = { label: '', path: '', minSizeBytes: '', maxAgeMinutes: '' };

  constructor(private readonly ctx: UiContext) {
    this.button = h('button', {
      class: 'ui-btn-automations',
      type: 'button',
      title: tr('Automações dos computadores (Agendador de Tarefas)'),
      attrs: { 'aria-label': tr('Automações'), 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
      on: { click: () => this.toggle() },
    });
    const icon = h('span', { class: 'ui-btn-automations__icon', attrs: { 'aria-hidden': 'true' } });
    icon.innerHTML = ICONS.automations;
    this.button.append(icon, h('span', { class: 'ui-btn-automations__label', text: tr('Automações') }));

    this.subtitle = h('span', { class: 'ui-automations__subtitle', text: tr('Todos os computadores') });
    this.lastUpdate = h('span', { class: 'ui-automations__updated', text: tr('Ainda sem coleta') });
    this.refreshButton = h('button', { class: 'ui-automations__btn ui-automations__btn--primary', type: 'button', text: tr('Atualizar'), on: { click: () => void this.manualRefresh() } });
    const close = h('button', { class: 'ui-automations__close', type: 'button', text: '×', attrs: { 'aria-label': tr('Fechar Automações') }, on: { click: () => this.close() } });
    const header = h('header', { class: 'ui-automations__head' },
      h('div', { class: 'ui-automations__heading' },
        h('span', { class: 'ui-automations__eyebrow', text: 'FX INTELLIGENCE' }),
        h('div', { class: 'ui-automations__title-row' }, h('h2', { text: tr('Automações') }), this.subtitle),
        this.lastUpdate),
      h('div', { class: 'ui-automations__head-actions' }, this.refreshButton, close),
    );

    this.errorBanner = h('div', { class: 'ui-automations__banner is-error', role: 'status', hidden: true });
    this.stats = h('section', { class: 'ui-automations__stats', attrs: { 'aria-label': tr('Indicadores das automações') } });
    this.attention = h('section', { class: 'ui-automations__attention', attrs: { 'aria-label': tr('Precisam de atenção') } });

    this.computerFilter = h('select', { class: 'ui-automations__select', attrs: { 'aria-label': tr('Filtrar por computador') }, on: { change: () => this.renderFiltersAndList() } }) as HTMLSelectElement;
    this.projectFilter = h('select', { class: 'ui-automations__select', attrs: { 'aria-label': tr('Filtrar por projeto') }, on: { change: () => this.renderFiltersAndList() } }) as HTMLSelectElement;
    this.statusFilter = h('select', { class: 'ui-automations__select', attrs: { 'aria-label': tr('Filtrar por estado') }, on: { change: () => this.renderFiltersAndList() } }) as HTMLSelectElement;
    this.businessFilter = h('select', { class: 'ui-automations__select', attrs: { 'aria-label': tr('Filtrar por resultado de negócio') }, on: { change: () => { this.renderStats(); this.renderFiltersAndList(); } } }) as HTMLSelectElement;
    this.searchInput = h('input', { class: 'ui-automations__search', type: 'search', attrs: { placeholder: tr('Pesquisar por nome'), 'aria-label': tr('Pesquisar automação por nome') }, on: { input: () => this.renderFiltersAndList() } }) as HTMLInputElement;
    this.discoveryInput = h('input', { type: 'checkbox', attrs: { 'aria-label': tr('Mostrar tarefas candidatas') }, on: { change: () => void this.toggleCandidates() } }) as HTMLInputElement;
    this.discoveryLabel = h('span', { text: tr('Mostrar candidatas') });
    this.discoveryWrap = h('label', { class: 'ui-automations__discovery', hidden: true }, this.discoveryInput, this.discoveryLabel);
    const filters = h('div', { class: 'ui-automations__filters' },
      this.computerFilter, this.projectFilter, this.statusFilter, this.businessFilter, this.searchInput, this.discoveryWrap);

    this.tableBody = h('tbody');
    const table = h('table', { class: 'ui-automations__table' },
      h('thead', {}, h('tr', {},
        h('th', { text: tr('Estado') }), h('th', { text: tr('Automação') }), h('th', { text: tr('Computador') }), h('th', { text: tr('Projeto') }),
        h('th', { text: tr('Última execução') }), h('th', { text: tr('Próxima execução') }), h('th', { text: tr('Resultado técnico') }),
        h('th', { text: tr('Resultado de negócio') }), h('th', { text: tr('Ações') }),
      )),
      this.tableBody);
    this.empty = h('p', { class: 'ui-automations__empty', text: tr('Nenhuma automação encontrada com os filtros atuais.') });
    this.tableWrap = h('div', { class: 'ui-automations__table-wrap' }, table, this.empty);

    this.detailContent = h('div', { class: 'ui-automations__detail-content' });
    this.detail = h('aside', { class: 'ui-automations__detail', hidden: true, attrs: { 'aria-label': tr('Detalhes da automação') } }, this.detailContent);

    this.workspace = h('div', { class: 'ui-automations__workspace' },
      header,
      this.errorBanner,
      this.stats,
      this.attention,
      filters,
      h('div', { class: 'ui-automations__content' }, this.tableWrap, this.detail),
    );
    this.el = h('div', { class: 'ui-automations', hidden: true, attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': tr('Automações') } }, this.workspace);
    this.el.addEventListener('click', (event) => { if (event.target === this.el) this.close(); });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !this.el.hidden) { event.preventDefault(); this.close(); }
    });
    window.setInterval(() => {
      if (this.el.hidden || document.hidden) return;
      // Apenas lê o cache do servidor; o coletor PowerShell não roda a cada requisição do navegador.
      void this.load(false);
    }, POLL_MS);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !this.el.hidden) void this.load(false);
    });
    window.addEventListener('online', () => {
      if (!this.el.hidden) void this.load(false);
    });
    this.renderStaticFilters();
    this.renderAll();
  }

  render(): void {
    // Atualizações são aplicadas por load()/manualRefresh(); nada a fazer a cada quadro.
  }

  private toggle(): void {
    if (!this.el.hidden) return this.close();
    this.el.hidden = false;
    this.el.setAttribute('aria-hidden', 'false');
    this.button.setAttribute('aria-expanded', 'true');
    this.button.classList.add('is-active');
    void this.load(true);
  }

  private close(): void {
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.classList.remove('is-active');
    this.selectedId = null;
    this.detail.hidden = true;
  }

  private async load(initial = false): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    try {
      if (initial && !this.data) setText(this.lastUpdate, tr('Consultando automações…'));
      const response = await fetch(`/api/automations${this.includeCandidates ? '?includeCandidates=1' : ''}`, { cache: 'no-store' });
      const body = (await response.json().catch(() => ({}))) as AutomationSnapshot & { error?: string };
      if (!response.ok) throw new Error(body.error || tr('HTTP {0}', [response.status]));
      if (!body || !Array.isArray(body.tasks) || !Array.isArray(body.computers) || !body.summary) throw new Error(tr('Resposta inválida do servidor.'));
      this.data = body;
      await this.loadCatalogLinks(body.tasks);
      this.requestError = null;
      this.lastSuccessAt = Date.now();
      if (this.selectedId && !body.tasks.some((task) => task.id === this.selectedId)) {
        this.selectedId = null;
        this.detail.hidden = true;
      }
      this.renderAll();
    } catch (error) {
      this.requestError = error instanceof Error ? error.message : tr('Não foi possível carregar as automações.');
      this.renderError();
    } finally {
      this.loading = false;
    }
  }

  private async loadCatalogLinks(tasks: AutomationTask[]): Promise<void> {
    try {
      const [projectsResponse, computersResponse] = await Promise.all([
        fetch('/api/project-catalog?limit=200', { cache: 'no-store' }),
        fetch('/api/project-catalog/computers', { cache: 'no-store' }),
      ]);
      if (!projectsResponse.ok || !computersResponse.ok) throw new Error('catalog');
      const page = await projectsResponse.json() as { enabled?: boolean; projects?: ProjectRecord[]; total?: number };
      const machines = await computersResponse.json() as { enabled?: boolean; computers?: CatalogComputer[] };
      if (!page.enabled || !machines.enabled || !Array.isArray(page.projects) || !Array.isArray(machines.computers)) throw new Error('catalog');
      const projects = [...page.projects];
      for (let offset = 200; offset < (page.total ?? projects.length); offset += 200) {
        const response = await fetch(`/api/project-catalog?limit=200&offset=${offset}`, { cache: 'no-store' });
        if (!response.ok) throw new Error('catalog');
        const next = await response.json() as { projects?: ProjectRecord[] };
        if (!Array.isArray(next.projects)) throw new Error('catalog');
        projects.push(...next.projects);
      }
      this.catalogProjects = projects;
      this.projectLinks = linkAutomationTasks({ projects, computers: machines.computers }, tasks).links;
    } catch {
      this.catalogProjects = [];
      this.projectLinks.clear();
    }
  }

  private taskProject(task: AutomationTask): string | undefined {
    const link = this.projectLinks.get(task.id);
    return link?.status === 'resolved' ? link.projectId : undefined;
  }

  private taskProjectName(task: AutomationTask): string | undefined {
    const id = this.taskProject(task);
    return id ? this.catalogProjects.find((project) => project.id === id)?.name : task.projectName;
  }

  private taskProjectKey(task: AutomationTask): string {
    return this.taskProject(task) ?? (task.projectName ? `legacy:${task.projectName}` : '__none__');
  }

  private async manualRefresh(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    this.refreshButton.disabled = true;
    setText(this.refreshButton, tr('Atualizando…'));
    try {
      const url = `/api/automations/refresh${this.includeCandidates ? '?includeCandidates=1' : ''}`;
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const body = (await response.json().catch(() => ({}))) as AutomationSnapshot & { error?: string };
      if (!response.ok) throw new Error(body.error || tr('HTTP {0}', [response.status]));
      if (body && Array.isArray(body.tasks) && Array.isArray(body.computers) && body.summary) {
        this.data = body;
        await this.loadCatalogLinks(body.tasks);
        this.lastSuccessAt = Date.now();
        this.requestError = null;
        this.renderAll();
        if (this.selectedId) void this.loadDetail(this.selectedId);
      }
    } catch (error) {
      this.requestError = error instanceof Error ? error.message : tr('Não foi possível atualizar as automações.');
      this.renderError();
    } finally {
      this.refreshing = false;
      this.refreshButton.disabled = false;
      setText(this.refreshButton, tr('Atualizar'));
    }
  }

  private async toggleCandidates(): Promise<void> {
    this.includeCandidates = this.discoveryInput.checked;
    await this.load(false);
  }

  private renderError(): void {
    this.errorBanner.hidden = false;
    const last = this.lastSuccessAt ? tr('Último resultado válido: {0}.', [dateText(this.lastSuccessAt)]) : '';
    setText(this.errorBanner, `${this.requestError ?? tr('Falha ao consultar as automações.')} ${last}`.trim());
    this.renderUpdated();
  }

  private renderUpdated(): void {
    const data = this.data;
    if (!data) {
      setText(this.lastUpdate, this.requestError ? tr('Sem dados para mostrar') : tr('Consultando automações…'));
      return;
    }
    const at = data.refresh.lastFullAt ?? data.updatedAt ?? data.generatedAt;
    const parts = [tr('Última atualização: {0}', [dateText(at)])];
    if (data.refresh.running) parts.push(tr('coleta em andamento'));
    if (data.summary.stale > 0 || data.computers.some((c) => c.stale || !c.online)) parts.push(tr('há dados desatualizados'));
    setText(this.lastUpdate, parts.join(' · '));
  }

  private renderAll(): void {
    this.renderUpdated();
    if (this.requestError) {
      this.errorBanner.hidden = false;
      const last = this.lastSuccessAt ? tr('Último resultado válido: {0}.', [dateText(this.lastSuccessAt)]) : '';
      setText(this.errorBanner, `${this.requestError} ${last}`.trim());
    } else {
      this.errorBanner.hidden = true;
    }
    const data = this.data;
    setText(this.subtitle, data ? tr('{0} computador(es) · {1} rotina(s)', [String(data.computers.length), String(data.summary.total)]) : tr('Todos os computadores'));
    this.renderStats();
    this.renderAttention();
    this.renderFiltersAndList();
    if (this.selectedId) this.renderDetail();
  }

  private renderStats(): void {
    const s = this.data?.summary;
    if (!s) {
      this.stats.replaceChildren();
      return;
    }
    const card = (label: string, value: string, tone = '') => h('article', { class: `ui-automations__stat${tone ? ` is-${tone}` : ''}` },
      h('span', { class: 'ui-automations__stat-value', text: value }),
      h('span', { class: 'ui-automations__stat-label', text: label }));
    const businessCard = (label: string, value: number, status: AutomationBusinessStatus, tone = '') => h('button', {
      class: `ui-automations__stat ui-automations__stat--filter${tone ? ` is-${tone}` : ''}`,
      type: 'button', attrs: { 'aria-pressed': String(this.businessFilter.value === status) },
      on: { click: () => {
        this.businessFilter.value = this.businessFilter.value === status ? '' : status;
        this.computerFilter.value = '';
        this.projectFilter.value = '';
        this.statusFilter.value = '';
        this.searchInput.value = '';
        this.renderStats();
        this.renderFiltersAndList();
      } },
    }, h('span', { class: 'ui-automations__stat-value', text: String(value) }),
    h('span', { class: 'ui-automations__stat-label', text: label }));
    this.stats.replaceChildren(
      card(tr('Total de rotinas'), String(s.total)),
      card(tr('Executando'), String(s.running), s.running > 0 ? 'running' : ''),
      card(tr('Agendadas ou prontas'), String(s.scheduled), 'scheduled'),
      card(tr('Com erro'), String(s.error), s.error > 0 ? 'error' : ''),
      card(tr('Desabilitadas'), String(s.disabled)),
      card(tr('Computadores disponíveis'), `${s.computersOnline}/${s.computersTotal}`, s.computersOnline < s.computersTotal ? 'warning' : 'ok'),
      businessCard(tr('Resultado comprovado'), s.businessVerified, 'verified-ok', s.businessVerified > 0 ? 'ok' : ''),
      businessCard(tr('Resultado com falha'), s.businessFailed, 'verified-failed', s.businessFailed > 0 ? 'error' : ''),
      businessCard(tr('Resultado ainda não verificado'), s.businessUnknown, 'unknown'),
      businessCard(tr('Evidência vencida'), s.businessExpired, 'evidence-expired', s.businessExpired > 0 ? 'warning' : ''),
    );
  }

  private renderAttention(): void {
    const items = this.data?.attention ?? [];
    const head = h('div', { class: 'ui-automations__section-head' },
      h('h3', { text: tr('Precisam de atenção') }),
      items.length ? h('span', { class: 'ui-automations__attention-count', text: String(items.length) }) : null);
    const body = !items.length
      ? h('p', { class: 'ui-automations__empty-inline', text: this.data ? tr('Nenhum ponto de atenção agora.') : tr('Aguardando a primeira coleta.') })
      : h('div', { class: 'ui-automations__attention-list' }, ...items.slice(0, 12).map((item) => h('button', {
        class: `ui-automations__attention-item is-${item.severity}`,
        type: 'button',
        title: item.taskId ? tr('Abrir detalhes de {0}', [item.taskName ?? item.computerName]) : tr('Filtrar por {0}', [item.computerName]),
        on: {
          click: () => {
            if (item.taskId) this.openTask(item.taskId);
            else {
              this.computerFilter.value = item.computerId;
              this.renderFiltersAndList();
            }
          },
        },
      }, h('span', { class: 'ui-automations__attention-dot', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'ui-automations__attention-text', text: attentionText(item) }),
      h('small', { text: item.computerName }))));
    if (items.length > 12) (body as HTMLElement).append(h('p', { class: 'ui-automations__empty-inline', text: tr('… e mais {0} ponto(s) de atenção.', [String(items.length - 12)]) }));
    this.attention.replaceChildren(head, body);
  }

  private renderStaticFilters(): void {
    this.projectFilter.replaceChildren(option(tr('Todos os projetos'), ''));
    this.statusFilter.replaceChildren(
      option(tr('Todos os estados'), ''),
      option(tr('Executando'), 'running'),
      option(tr('Agendadas ou prontas'), 'scheduled'),
      option(tr('Com erro'), 'error'),
      option(tr('Desabilitadas'), 'disabled'),
      option(tr('Nunca executadas'), 'never-run'),
      option(tr('Desconhecidas'), 'unknown'),
      option(tr('Offline'), 'offline'),
      option(tr('Desatualizadas'), 'stale'),
    );
    this.businessFilter.replaceChildren(
      option(tr('Todos os resultados de negócio'), ''),
      option(tr('Resultado comprovado'), 'verified-ok'),
      option(tr('Resultado com falha'), 'verified-failed'),
      option(tr('Resultado ainda não verificado'), 'unknown'),
      option(tr('Evidência vencida'), 'evidence-expired'),
    );
  }

  private renderFiltersAndList(): void {
    const data = this.data;
    const tasks = data?.tasks ?? [];
    const computers = data?.computers ?? [];
    const selectedComputer = this.computerFilter.value;
    this.computerFilter.replaceChildren(option(tr('Todos os computadores'), ''), ...computers.map((computer) => option(`${computer.name}${computer.online ? '' : ` · ${tr('offline')}`}`, computer.id)));
    this.computerFilter.value = computers.some((c) => c.id === selectedComputer) ? selectedComputer : '';

    const selectedProject = this.projectFilter.value;
    const projects = [...new Set(tasks.map((task) => this.taskProjectKey(task)))];
    const catalogOptions = this.catalogProjects.filter((project) => project.status === 'active' || projects.includes(project.id))
      .sort((a, b) => a.name.localeCompare(b.name, intlLocale()));
    const hasNoProject = projects.includes('__none__');
    const legacyProjects = projects.filter((key) => key.startsWith('legacy:')).sort();
    this.projectFilter.replaceChildren(
      option(tr('Todos os projetos'), ''),
      ...catalogOptions.map((project) => option(project.name, project.id)),
      ...legacyProjects.map((key) => option(key.slice(7), key)),
      ...(hasNoProject ? [option(tr('Sem projeto'), '__none__')] : []),
    );
    const projectValues = new Set([...catalogOptions.map((project) => project.id), ...legacyProjects, ...(hasNoProject ? ['__none__'] : [])]);
    this.projectFilter.value = projectValues.has(selectedProject) ? selectedProject : '';

    const totalCandidates = data?.hiddenCandidates ?? 0;
    const showDiscovery = totalCandidates > 0 || this.includeCandidates;
    this.discoveryWrap.hidden = !showDiscovery;
    this.discoveryInput.checked = this.includeCandidates;
    setText(this.discoveryLabel, this.includeCandidates ? tr('Mostrar candidatas ({0})', [String(tasks.filter((t) => t.relevance === 'candidate').length)]) : tr('Mostrar candidatas ({0})', [String(totalCandidates)]));

    const filtered = this.filterTasks(tasks);
    this.tableBody.replaceChildren(...filtered.map((task) => this.row(task)));
    this.empty.hidden = filtered.length > 0 || !data;
    if (!data) setText(this.empty, this.requestError ? tr('Sem dados para mostrar.') : tr('Consultando o Agendador de Tarefas…'));
    else if (!filtered.length) setText(this.empty, tr('Nenhuma automação encontrada com os filtros atuais.'));
  }

  private filterTasks(tasks: AutomationTask[]): AutomationTask[] {
    const computer = this.computerFilter.value;
    const project = this.projectFilter.value;
    const status = this.statusFilter.value as StatusFilter;
    const business = this.businessFilter.value as BusinessFilter;
    const query = this.searchInput.value.trim().toLowerCase();
    return tasks.filter((task) => {
      if (computer && task.computerId !== computer) return false;
      if (project) {
        const key = this.taskProjectKey(task);
        if (key !== project) return false;
      }
      if (business && task.businessStatus !== business) return false;
      if (status) {
        if (status === 'scheduled') { if (task.technicalStatus !== 'scheduled' && task.technicalStatus !== 'ok') return false; }
        else if (status === 'offline') { if (task.online) return false; }
        else if (status === 'stale') { if (!(task.stale && task.online)) return false; }
        else if (task.technicalStatus !== status) return false;
      }
      if (query) {
        const haystack = `${task.taskName} ${this.taskProjectName(task) ?? ''} ${task.projectName ?? ''} ${task.description ?? ''}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }

  private row(task: AutomationTask): HTMLTableRowElement {
    const selected = task.id === this.selectedId;
    const badges = h('div', { class: 'ui-automations__badges' },
      h('span', { class: `ui-automations__badge is-${technicalTone(task.technicalStatus)}`, text: technicalStatusLabel(task.technicalStatus) }),
      !task.online ? h('span', { class: 'ui-automations__badge is-offline', text: tr('Offline') }) : null,
      task.online && task.stale ? h('span', { class: 'ui-automations__badge is-stale', text: tr('Desatualizada') }) : null,
    );
    const row = h('tr', {
      class: `ui-automations__row${selected ? ' is-selected' : ''}${task.stale ? ' is-stale' : ''}`,
      attrs: { 'data-task-id': task.id },
      on: { click: () => void this.openTask(task.id) },
    },
      h('td', { attrs: { 'data-label': tr('Estado') } }, badges),
      h('td', { attrs: { 'data-label': tr('Automação') } },
        h('div', { class: 'ui-automations__task-cell' },
          h('strong', { text: task.taskName }),
          task.relevance === 'candidate' ? h('span', { class: 'ui-automations__candidate', text: tr('candidata') }) : null,
          h('small', { text: task.taskPath }),
        )),
      h('td', { attrs: { 'data-label': tr('Computador') } }, task.computerName),
      h('td', { attrs: { 'data-label': tr('Projeto') } }, this.taskProjectName(task) ?? '—'),
      h('td', { attrs: { 'data-label': tr('Última execução') } }, dateText(task.lastRunAt, task.technicalStatus === 'never-run' ? tr('Nunca') : '—')),
      h('td', { attrs: { 'data-label': tr('Próxima execução') } }, dateText(task.nextRunAt)),
      h('td', { attrs: { 'data-label': tr('Resultado técnico') } }, h('div', { class: 'ui-automations__result' },
        h('span', { text: resultLabel(task.lastResultCode) }),
        task.lastResultCode !== undefined ? h('small', { text: resultHex(task.lastResultCode) }) : null,
      )),
      h('td', { attrs: { 'data-label': tr('Resultado de negócio') } }, h('div', { class: 'ui-automations__business' },
        h('span', { class: `ui-automations__badge is-${businessTone(task.businessStatus)}`, text: businessStatusLabel(task.businessStatus) }),
        task.criteriaCount ? h('small', { text: evidenceReasonLabel(task.businessReason) }) : null,
        task.evidence?.stale ? h('small', { text: task.evidence.offline ? tr('offline — último resultado preservado') : tr('desatualizado') }) : null,
      )),
      h('td', { attrs: { 'data-label': tr('Ações') } },
        h('button', { class: 'ui-automations__link', type: 'button', text: tr('Detalhes'), on: { click: (event: MouseEvent) => { event.stopPropagation(); void this.openTask(task.id); } } })),
    ) as HTMLTableRowElement;
    return row;
  }

  private async openTask(id: string): Promise<void> {
    this.selectedId = id;
    this.detail.hidden = false;
    this.detailLoading = true;
    const local = this.data?.tasks.find((task) => task.id === id);
    this.detailTask = local;
    this.detailComputer = this.data?.computers.find((computer) => computer.id === local?.computerId);
    this.detailHistory = [];
    this.detailCriteria = [];
    this.detailEvidence = local?.evidence;
    this.detailAllowedRoots = [];
    this.criteriaError = null;
    this.criterionDraft = { label: '', path: '', minSizeBytes: '', maxAgeMinutes: '' };
    this.renderDetail();
    this.renderFiltersAndList();
    await this.loadDetail(id);
  }

  private async loadDetail(id: string): Promise<void> {
    this.detailLoading = true;
    try {
      const [detailRes, historyRes] = await Promise.all([
        fetch(`/api/automations/${encodeURIComponent(id)}`, { cache: 'no-store' }),
        fetch(`/api/automations/${encodeURIComponent(id)}/history`, { cache: 'no-store' }),
      ]);
      if (detailRes.ok) {
        const detail = (await detailRes.json()) as {
          task?: AutomationTask;
          computer?: AutomationComputer;
          criteria?: AutomationCriterion[];
          evidence?: AutomationTaskEvidence;
          allowedRoots?: string[];
          error?: string;
        };
        if (this.selectedId !== id) return;
        if (detail.task) this.detailTask = detail.task;
        if (detail.computer) this.detailComputer = detail.computer;
        if (Array.isArray(detail.criteria)) this.detailCriteria = detail.criteria;
        this.detailEvidence = detail.evidence ?? detail.task?.evidence;
        if (Array.isArray(detail.allowedRoots)) this.detailAllowedRoots = detail.allowedRoots;
      }
      if (historyRes.ok) {
        const body = (await historyRes.json()) as { events?: AutomationHistoryEvent[] };
        if (this.selectedId !== id) return;
        if (Array.isArray(body.events)) this.detailHistory = body.events;
      }
    } catch {
      /* mantém o que já veio no snapshot */
    } finally {
      if (this.selectedId === id) {
        this.detailLoading = false;
        this.renderDetail();
      }
    }
  }

  private renderDetail(): void {
    const task = this.detailTask;
    if (!task || this.selectedId !== task.id) {
      this.detailContent.replaceChildren(h('p', { class: 'ui-automations__empty-inline', text: tr('Selecione uma automação para ver os detalhes.') }));
      return;
    }
    const computer = this.detailComputer ?? this.data?.computers.find((c) => c.id === task.computerId);
    const close = h('button', { class: 'ui-automations__close', type: 'button', text: '×', attrs: { 'aria-label': tr('Fechar detalhes') }, on: { click: () => this.closeDetail() } });
    const field = (label: string, value: Node | string | null, cls = '') => h('div', { class: `ui-automations__field${cls ? ` ${cls}` : ''}` }, h('dt', { text: label }), h('dd', {}, value));
    const code = (value: string | undefined, fallback = '—') => value ? h('code', { class: 'ui-automations__code', text: value }) : h('span', { class: 'ui-automations__muted', text: fallback });
    const result = interpretAutomationResult(task.lastResultCode);
    const triggers = task.triggers?.length ? task.triggers.map((trigger) => describeAutomationTrigger(trigger)).join(' · ') : task.triggerSummary;
    const classificationText = task.classification === 'visible' ? tr('Visível (classificação manual)')
      : task.classification === 'hidden' ? tr('Oculta (classificação manual)')
        : task.relevance === 'candidate' ? tr('Candidata (oculta por padrão)') : tr('Relevante (automática)');
    const evidence = this.detailEvidence ?? task.evidence;
    const criteria = this.detailCriteria;
    const businessBadge = h('div', { class: 'ui-automations__business-detail' },
      h('span', { class: `ui-automations__badge is-${businessTone(task.businessStatus)}`, text: businessStatusLabel(task.businessStatus) }),
      evidence?.offline ? h('span', { class: 'ui-automations__badge is-offline', text: tr('offline — último resultado preservado') }) : null,
      evidence?.stale && !evidence.offline ? h('span', { class: 'ui-automations__badge is-stale', text: tr('evidência desatualizada') }) : null,
      h('small', { text: task.criteriaCount ? evidenceReasonLabel(task.businessReason) : tr('Cadastre um critério de evidência para verificar o resultado.') }),
      evidence?.checkedAt ? h('small', { text: tr('Última verificação: {0}', [dateText(evidence.checkedAt)]) }) : null,
    );
    const rootsNode = this.detailAllowedRoots.length
      ? h('div', { class: 'ui-automations__roots' },
        h('small', { text: tr('Diretórios autorizados para leitura de evidências:') }),
        ...this.detailAllowedRoots.map((root) => h('code', { class: 'ui-automations__code', text: root })))
      : h('p', { class: 'ui-automations__empty-inline', text: tr('Sem diretório autorizado para evidências nesta automação.') });
    const criteriaList = criteria.length
      ? h('ul', { class: 'ui-automations__criteria' }, ...criteria.map((criterion) => h('li', { class: `ui-automations__criterion${criterion.enabled ? '' : ' is-disabled'}` },
        h('div', { class: 'ui-automations__criterion-main' },
          h('strong', { text: criterion.label || criterion.path }),
          criterion.label ? h('code', { class: 'ui-automations__code', text: criterion.path }) : null,
          h('small', {
            text: [
              criterion.minSizeBytes !== undefined ? tr('Tamanho mínimo: {0}', [formatBytes(criterion.minSizeBytes)]) : null,
              criterion.maxAgeMinutes !== undefined ? tr('Validade: {0} min', [String(criterion.maxAgeMinutes)]) : null,
              criterion.enabled ? null : tr('desativado'),
            ].filter((part): part is string => !!part).join(' · ') || tr('Existência do arquivo'),
          }),
        ),
        h('div', { class: 'ui-automations__criterion-actions' },
          h('button', { class: 'ui-automations__link', type: 'button', text: criterion.enabled ? tr('Desativar') : tr('Ativar'), attrs: { disabled: this.criteriaBusy }, on: { click: () => void this.toggleCriterion(task.id, criterion) } }),
          h('button', { class: 'ui-automations__link', type: 'button', text: tr('Remover'), attrs: { disabled: this.criteriaBusy }, on: { click: () => void this.removeCriterion(task.id, criterion.id) } }),
        ),
      )))
      : h('p', { class: 'ui-automations__empty-inline', text: tr('Nenhum critério de evidência cadastrado.') });
    const draftInput = (key: keyof typeof this.criterionDraft, placeholder: string, type = 'text') => h('input', {
      class: 'ui-automations__input',
      attrs: { type, placeholder, value: this.criterionDraft[key] },
      on: { input: (event: Event) => { this.criterionDraft[key] = (event.target as HTMLInputElement).value; } },
    }) as HTMLInputElement;
    const criteriaForm = h('form', {
      class: 'ui-automations__criterion-form',
      on: { submit: (event: Event) => { event.preventDefault(); void this.addCriterion(task.id); } },
    },
      draftInput('label', tr('Rótulo (opcional)')),
      draftInput('path', tr('Arquivo de saída (relativo ou dentro dos diretórios autorizados)')),
      draftInput('minSizeBytes', tr('Tamanho mínimo em bytes (opcional)'), 'number'),
      draftInput('maxAgeMinutes', tr('Validade em minutos (opcional)'), 'number'),
      h('small', { text: tr('Para arquivos locais datados, use {YYYY-MM-DD} ou {DD-MM-YYYY} no nome e informe a validade.') }),
      h('button', { class: 'ui-automations__btn', type: 'submit', text: tr('Salvar critério'), attrs: { disabled: this.criteriaBusy } }),
    );
    const checks = evidence?.checks ?? [];
    const checksList = checks.length
      ? h('ul', { class: 'ui-automations__evidence' }, ...checks.map((check) => h('li', { class: `ui-automations__evidence-item is-${check.state}` },
        h('div', { class: 'ui-automations__criterion-main' },
          h('strong', { text: check.label || check.path }),
          check.label ? h('code', { class: 'ui-automations__code', text: check.path }) : null,
          h('small', { text: evidenceCheckDescription(check) }),
        ),
        h('span', {
          class: `ui-automations__badge is-${businessTone(check.state === 'ok' ? 'verified-ok' : check.state === 'failed' ? 'verified-failed' : check.state === 'expired' ? 'evidence-expired' : 'unknown')}`,
          text: evidenceCheckLabel(check),
        }),
      )))
      : h('p', { class: 'ui-automations__empty-inline', text: evidence ? tr('Nenhuma verificação registrada.') : tr('Resultado ainda não verificado.') });

    const history = this.detailHistory.length
      ? h('ul', { class: 'ui-automations__history' }, ...this.detailHistory.map((event) => h('li', {},
        h('time', { text: dateText(event.at) }),
        h('span', { text: historyText(event) }))))
      : h('p', { class: 'ui-automations__empty-inline', text: this.detailLoading ? tr('Carregando histórico…') : tr('Nenhuma alteração observada pelo FX desde a primeira coleta.') });

    const diagnosis = diagnoseAutomation(task, this.detailHistory);
    const diagnosticLabels: Record<AutomationDiagnosticAction, string> = {
      'restore-connection': tr('Confira a conexão do computador antes de confiar no resultado atual.'),
      'refresh-inventory': tr('Atualize o inventário para obter dados recentes.'),
      'inspect-scheduler': tr('Consulte o código de retorno e os registros do Agendador.'),
      'review-evidence': tr('Confira o motivo e o arquivo do critério de evidência.'),
      'renew-evidence': tr('Confira se a saída foi atualizada dentro da validade.'),
      'configure-criteria': tr('Cadastre um critério que comprove o resultado de negócio.'),
      'verify-access': tr('Confira a raiz autorizada e o acesso à evidência.'),
      'inspect-rotina': tr('Confira o estado e o horário do marcador operacional da rotina.'),
    };
    const diagnosisSection = h('section', { class: 'ui-automations__business-section' },
      h('h4', { text: tr('Diagnóstico e próximos passos') }),
      diagnosis.actions.length
        ? h('ul', { class: 'ui-automations__history' }, ...diagnosis.actions.map((action) => h('li', { text: diagnosticLabels[action] })))
        : h('p', { class: 'ui-automations__empty-inline', text: tr('Nenhuma orientação adicional com os dados atuais.') }),
      h('p', { class: 'ui-automations__hint', text: tr('{0} mudança(s) para falha de negócio no histórico observado pelo FX.', [String(diagnosis.observedFailures)]) }),
    );

    const classifyActions = h('div', { class: 'ui-automations__actions' },
      task.relevance === 'candidate' && task.classification !== 'visible'
        ? h('button', { class: 'ui-automations__btn', type: 'button', text: tr('Manter no painel'), on: { click: () => void this.classify(task.id, 'visible') } })
        : null,
      task.classification !== 'hidden'
        ? h('button', { class: 'ui-automations__btn', type: 'button', text: tr('Ocultar do painel'), on: { click: () => void this.classify(task.id, 'hidden') } })
        : null,
      task.classification !== 'auto'
        ? h('button', { class: 'ui-automations__btn', type: 'button', text: tr('Voltar à classificação automática'), on: { click: () => void this.classify(task.id, 'auto') } })
        : null,
    );

    this.detailContent.replaceChildren(
      h('div', { class: 'ui-automations__detail-head' },
        h('div', {},
          h('span', { class: 'ui-automations__eyebrow', text: tr('DETALHES DA AUTOMAÇÃO') }),
          h('h3', { text: task.taskName })),
        close),
      h('div', { class: 'ui-automations__badges ui-automations__badges--detail' },
        h('span', { class: `ui-automations__badge is-${technicalTone(task.technicalStatus)}`, text: technicalStatusLabel(task.technicalStatus) }),
        !task.online ? h('span', { class: 'ui-automations__badge is-offline', text: tr('Offline') }) : null,
        task.stale ? h('span', { class: 'ui-automations__badge is-stale', text: task.stale && task.online ? tr('Desatualizada') : tr('Dados do último inventário') }) : null,
        task.enabled ? h('span', { class: 'ui-automations__badge is-ok', text: tr('Habilitada') }) : h('span', { class: 'ui-automations__badge is-disabled', text: tr('Desabilitada') }),
      ),
      h('dl', { class: 'ui-automations__fields' },
        field(tr('Computador'), h('span', {}, `${task.computerName}${computer ? ` · ${computer.online ? tr('disponível') : tr('offline')}` : ''}`)),
        field(tr('Caminho no Agendador'), code(`${task.taskPath}${task.taskName}`)),
      field(tr('Projeto'), this.taskProjectName(task) ?? tr('Sem projeto')),
        field(tr('Descrição'), task.description ?? tr('Não informada')),
        field(tr('Estado técnico'), technicalStatusLabel(task.technicalStatus)),
        field(tr('Estado informado'), `${task.state} · ${task.enabled ? tr('habilitada') : tr('desabilitada')}`),
        field(tr('Resultado de negócio'), businessBadge),
        field(tr('Última execução'), dateText(task.lastRunAt, task.technicalStatus === 'never-run' ? tr('Nunca executada') : tr('Não informada'))),
        field(tr('Próxima execução'), dateText(task.nextRunAt, tr('Não informada'))),
        field(tr('Último código de retorno'), h('div', { class: 'ui-automations__result-detail' },
          h('strong', { text: result ? `${result.hex}${result.name ? ` · ${result.name}` : ''}` : tr('Não informado') }),
          h('small', { text: resultDescription(task.lastResultCode) }),
        )),
        field(tr('Tipo de agendamento'), task.scheduleType ? trTriggerName(task.scheduleType) : tr('Não informado')),
        field(tr('Frequência'), task.frequency ?? tr('Não informada')),
        field(tr('Gatilhos'), triggers ?? tr('Não informados')),
        field(tr('Execuções perdidas'), task.missedRuns !== undefined ? String(task.missedRuns) : tr('Não informado')),
        field(tr('Duração'), task.durationMs !== undefined ? tr('{0} ms', [String(task.durationMs)]) : tr('Não comprovada pelo Agendador')),
        field(tr('Programa executado'), code(task.executable, tr('Não informado'))),
        field(tr('Diretório de trabalho'), code(task.workingDirectory, tr('Não informado'))),
        field(tr('Arquivo principal'), code(task.scriptPath, tr('Não informado'))),
        field(tr('Coleta'), `${dateText(task.collectedAt)} · ${computer?.lastError ? tr('última coleta com falha') : tr('fonte: Agendador de Tarefas do Windows')}`),
        field(tr('Classificação'), classificationText),
      ),
      classifyActions,
      diagnosisSection,
      h('section', { class: 'ui-automations__business-section' },
        h('div', { class: 'ui-automations__evidence-head' },
          h('h4', { text: tr('Resultado de negócio e evidências') }),
          h('button', { class: 'ui-automations__btn', type: 'button', text: tr('Verificar evidência agora'), attrs: { disabled: this.criteriaBusy }, on: { click: () => void this.checkEvidence(task.id) } }),
        ),
        h('p', { class: 'ui-automations__hint', text: tr('O FX lê apenas existência, tamanho e data dos arquivos; para ULTIMO_CICLO.json valida somente metadados operacionais do ciclo (status, código, execução, timestamp e dry_run), sem dados financeiros e sem executar tarefas.') }),
        rootsNode,
        this.criteriaError ? h('p', { class: 'ui-automations__banner is-error', role: 'status', text: this.criteriaError }) : null,
        criteriaList,
        criteriaForm,
        h('h5', { text: tr('Evidências verificadas') }),
        checksList,
      ),
      h('section', { class: 'ui-automations__history-section' },
        h('h4', { text: tr('Histórico observado pelo FX') }),
        h('p', { class: 'ui-automations__hint', text: tr('Registra apenas mudanças observadas desde a primeira coleta do FX; não é o histórico completo do Agendador de Tarefas.') }),
        history,
      ),
    );
  }

  private applyDetailBody(body: {
    task?: AutomationTask;
    computer?: AutomationComputer;
    criteria?: AutomationCriterion[];
    evidence?: AutomationTaskEvidence;
    allowedRoots?: string[];
  }): void {
    if (body.task) this.detailTask = body.task;
    if (body.computer) this.detailComputer = body.computer;
    if (Array.isArray(body.criteria)) this.detailCriteria = body.criteria;
    if (body.evidence) this.detailEvidence = body.evidence;
    else if (body.task?.evidence) this.detailEvidence = body.task.evidence;
    if (Array.isArray(body.allowedRoots)) this.detailAllowedRoots = body.allowedRoots;
  }

  private async addCriterion(id: string): Promise<void> {
    if (this.criteriaBusy) return;
    const path = this.criterionDraft.path.trim();
    if (!path) {
      this.criteriaError = tr('Informe o arquivo de saída.');
      this.renderDetail();
      return;
    }
    this.criteriaBusy = true;
    this.criteriaError = null;
    this.renderDetail();
    try {
      const payload: Record<string, unknown> = { path };
      const label = this.criterionDraft.label.trim();
      if (label) payload.label = label;
      if (this.criterionDraft.minSizeBytes.trim()) payload.minSizeBytes = this.criterionDraft.minSizeBytes.trim();
      if (this.criterionDraft.maxAgeMinutes.trim()) payload.maxAgeMinutes = this.criterionDraft.maxAgeMinutes.trim();
      const response = await fetch(`/api/automations/${encodeURIComponent(id)}/criteria`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => ({}))) as {
        task?: AutomationTask; computer?: AutomationComputer; criteria?: AutomationCriterion[]; evidence?: AutomationTaskEvidence;
        allowedRoots?: string[]; error?: string;
      };
      if (!response.ok) throw new Error(body.error || tr('HTTP {0}', [response.status]));
      this.applyDetailBody(body);
      this.criterionDraft = { label: '', path: '', minSizeBytes: '', maxAgeMinutes: '' };
      await this.load(false);
      if (this.selectedId === id) await this.loadDetail(id);
      this.ctx.announce(tr('Critério de evidência salvo.'));
    } catch (error) {
      this.criteriaError = error instanceof Error ? error.message : tr('Não foi possível salvar o critério.');
    } finally {
      this.criteriaBusy = false;
      if (this.selectedId === id) this.renderDetail();
    }
  }

  private async toggleCriterion(id: string, criterion: AutomationCriterion): Promise<void> {
    if (this.criteriaBusy) return;
    this.criteriaBusy = true;
    this.criteriaError = null;
    this.renderDetail();
    try {
      const response = await fetch(`/api/automations/${encodeURIComponent(id)}/criteria/${encodeURIComponent(criterion.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !criterion.enabled }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        task?: AutomationTask; computer?: AutomationComputer; criteria?: AutomationCriterion[]; evidence?: AutomationTaskEvidence;
        allowedRoots?: string[]; error?: string;
      };
      if (!response.ok) throw new Error(body.error || tr('HTTP {0}', [response.status]));
      this.applyDetailBody(body);
      await this.load(false);
      if (this.selectedId === id) await this.loadDetail(id);
      this.ctx.announce(criterion.enabled ? tr('Critério desativado.') : tr('Critério ativado.'));
    } catch (error) {
      this.criteriaError = error instanceof Error ? error.message : tr('Não foi possível atualizar o critério.');
    } finally {
      this.criteriaBusy = false;
      if (this.selectedId === id) this.renderDetail();
    }
  }

  private async removeCriterion(id: string, criterionId: string): Promise<void> {
    if (this.criteriaBusy) return;
    this.criteriaBusy = true;
    this.criteriaError = null;
    this.renderDetail();
    try {
      const response = await fetch(`/api/automations/${encodeURIComponent(id)}/criteria/${encodeURIComponent(criterionId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const body = (await response.json().catch(() => ({}))) as {
        task?: AutomationTask; computer?: AutomationComputer; criteria?: AutomationCriterion[]; evidence?: AutomationTaskEvidence;
        allowedRoots?: string[]; error?: string;
      };
      if (!response.ok) throw new Error(body.error || tr('HTTP {0}', [response.status]));
      this.applyDetailBody(body);
      await this.load(false);
      if (this.selectedId === id) await this.loadDetail(id);
      this.ctx.announce(tr('Critério de evidência removido.'));
    } catch (error) {
      this.criteriaError = error instanceof Error ? error.message : tr('Não foi possível remover o critério.');
    } finally {
      this.criteriaBusy = false;
      if (this.selectedId === id) this.renderDetail();
    }
  }

  private async checkEvidence(id: string): Promise<void> {
    if (this.criteriaBusy) return;
    this.criteriaBusy = true;
    this.criteriaError = null;
    this.renderDetail();
    try {
      const response = await fetch(`/api/automations/${encodeURIComponent(id)}/evidence/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const body = (await response.json().catch(() => ({}))) as {
        task?: AutomationTask; computer?: AutomationComputer; criteria?: AutomationCriterion[]; evidence?: AutomationTaskEvidence;
        allowedRoots?: string[]; error?: string;
      };
      if (!response.ok) throw new Error(body.error || tr('HTTP {0}', [response.status]));
      this.applyDetailBody(body);
      await this.load(false);
      if (this.selectedId === id) await this.loadDetail(id);
      this.ctx.announce(tr('Evidência verificada.'));
    } catch (error) {
      this.criteriaError = error instanceof Error ? error.message : tr('Não foi possível verificar a evidência.');
    } finally {
      this.criteriaBusy = false;
      if (this.selectedId === id) this.renderDetail();
    }
  }

  private closeDetail(): void {
    this.selectedId = null;
    this.detail.hidden = true;
    this.detailTask = undefined;
    this.detailComputer = undefined;
    this.detailCriteria = [];
    this.detailEvidence = undefined;
    this.detailAllowedRoots = [];
    this.criteriaError = null;
    this.renderFiltersAndList();
  }

  private async classify(id: string, decision: 'visible' | 'hidden' | 'auto'): Promise<void> {
    try {
      const response = await fetch(`/api/automations/${encodeURIComponent(id)}/classify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      const body = (await response.json().catch(() => ({}))) as { task?: AutomationTask; computer?: AutomationComputer; error?: string };
      if (!response.ok) throw new Error(body.error || tr('HTTP {0}', [response.status]));
      if (body.task) this.detailTask = body.task;
      if (body.computer) this.detailComputer = body.computer;
      await this.load(false);
      if (this.selectedId === id) await this.loadDetail(id);
      this.ctx.announce(decision === 'visible' ? tr('Automação mantida no painel.') : decision === 'hidden' ? tr('Automação ocultada do painel.') : tr('Classificação automática restaurada.'));
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível classificar a automação.'));
    }
  }
}

function trTriggerName(kind: string): string {
  switch (kind) {
    case 'time': return tr('Horário definido');
    case 'daily': return tr('Diária');
    case 'weekly': return tr('Semanal');
    case 'monthly': return tr('Mensal');
    case 'logon': return tr('No logon');
    case 'boot': return tr('No boot');
    case 'idle': return tr('Quando ocioso');
    case 'event': return tr('Por evento');
    case 'session-state': return tr('Mudança de sessão');
    case 'registration': return tr('Ao registrar a tarefa');
    default: return tr('Desconhecido');
  }
}
