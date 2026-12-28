import { PANEL_ICONS } from './panel-icons';
// Seletor de sessões reais e modelos: OpenCode (gratuitos confirmados) e Codex (modelo + nível).
import type { AgentInfo } from '../../../shared/types';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setText } from './dom';
import { getCodexPrefs, setCodexPrefs } from './codex-prefs';
import { friendlyModelLabel, normalizeCodexModels, realCodexModelId, resolveCodexSelection, resolveModelEffort, type NormalizedCodexModel } from '../../../shared/model-normalize';
import { modelPilotRecommendationText } from '../../../shared/model-recommendations';

type ProviderFilter = 'all' | 'claude' | 'codex' | 'opencode';
interface ModelChoice { id: string; providerID: string; name: string; cost?: { input?: number; output?: number }; free: boolean }

const providerName: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', external: 'Agente externo' };

export class AgentControlsPanel implements UiComponent {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private provider: HTMLSelectElement;
  private agent: HTMLSelectElement;
  private model: HTMLSelectElement;
  private effort: HTMLSelectElement;
  private status: HTMLElement;
  private composer: HTMLTextAreaElement;
  private send: HTMLButtonElement;
  private current: AgentInfo | undefined;
  private models: ModelChoice[] = [];
  private codexModels: NormalizedCodexModel[] = [];
  private loading = false;

  constructor(private readonly ctx: UiContext) {
    this.button = iconButton(PANEL_ICONS.agentControls, 'Selecionar agente e modelo', () => void this.toggle(), 'ui-btn-agent-controls');
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.setAttribute('aria-expanded', 'false');
    const close = h('button', { class: 'ui-computers__close', type: 'button', text: '×', title: 'Fechar', attrs: { 'aria-label': 'Fechar seleção de agentes' }, on: { click: () => this.close() } });
    this.provider = h('select', { class: 'ui-agent-controls__select', attrs: { 'aria-label': 'Filtrar provedor' }, on: { change: () => this.syncAgents() } });
    for (const [value, label] of [['all', 'Todos os provedores'], ['claude', 'Claude Code'], ['codex', 'Codex'], ['opencode', 'OpenCode']] as const) this.provider.add(new Option(label, value));
    this.agent = h('select', { class: 'ui-agent-controls__select', attrs: { 'aria-label': 'Selecionar sessão' }, on: { change: () => void this.selectAgent() } });
    this.model = h('select', { class: 'ui-agent-controls__select', attrs: { 'aria-label': 'Selecionar modelo' }, on: { change: () => void this.chooseModel() } });
    this.model.disabled = true;
    this.effort = h('select', { class: 'ui-agent-controls__select', attrs: { 'aria-label': 'Selecionar nível de inteligência' }, on: { change: () => this.saveVariant() } });
    this.effort.disabled = true;
    this.status = h('p', { class: 'ui-agent-controls__status', role: 'status', attrs: { 'aria-live': 'polite' }, text: 'Selecione uma sessão ativa.' });
    this.composer = h('textarea', { class: 'ui-agent-controls__message', attrs: { 'aria-label': 'Mensagem para OpenCode', placeholder: 'Escreva uma mensagem para o agente…', rows: 3 } });
    this.composer.disabled = true;
    this.send = h('button', { class: 'ui-agent-controls__send', type: 'button', text: 'Enviar para OpenCode', on: { click: () => void this.sendMessage() } });
    this.send.disabled = true;
    this.el = h('section', { class: 'ui-agent-controls', role: 'dialog', attrs: { 'aria-label': 'Selecionar agente e modelo', 'aria-hidden': 'true' }, hidden: true },
      h('header', { class: 'ui-computers__head' }, h('div', {}, h('span', { class: 'ui-computers__eyebrow', text: 'FX INTELLIGENCE' }), h('h2', { text: 'Agentes e modelos' })), close),
      h('label', { class: 'ui-agent-controls__label', text: 'PROVEDOR' }, this.provider),
      h('label', { class: 'ui-agent-controls__label', text: 'SESSÃO ATIVA' }, this.agent),
      h('div', { class: 'ui-agent-controls__model-wrap' }, h('label', { class: 'ui-agent-controls__label', text: 'MODELO' }), this.model, h('label', { class: 'ui-agent-controls__label', text: 'NÍVEL DE INTELIGÊNCIA' }), this.effort),
      this.status,
      h('div', { class: 'ui-agent-controls__chat' }, h('label', { class: 'ui-agent-controls__label', text: 'MENSAGEM PARA OPENCODE' }), this.composer, this.send),
      h('p', { class: 'ui-computers__note', text: 'OpenCode mostra apenas modelos gratuitos confirmados. Codex mostra o catálogo real do CLI e o nível escolhido vale na próxima mensagem.' }),
    );
  }

  render(): void {
    if (!this.el.hidden && !this.loading) this.syncAgents(false);
  }

  private async toggle(): Promise<void> {
    if (!this.el.hidden) return this.close();
    this.open();
  }

  open(): void {
    this.el.hidden = false;
    this.el.setAttribute('aria-hidden', 'false');
    this.button.setAttribute('aria-expanded', 'true');
    this.syncAgents();
  }

  openOpenCode(): void {
    this.provider.value = 'opencode';
    this.open();
  }

  private close(): void {
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
    this.button.setAttribute('aria-expanded', 'false');
  }

  private liveMainAgents(): AgentInfo[] {
    return (this.ctx.store.snapshot?.agents ?? []).filter((item) => item.kind === 'main' && item.status !== 'offline');
  }

  private syncAgents(reload = true): void {
    const filter = this.provider.value as ProviderFilter;
    const list = this.liveMainAgents().filter((item) => filter === 'all' || item.provider === filter);
    const previous = this.agent.value;
    this.agent.replaceChildren(new Option(list.length ? 'Escolha uma sessão…' : 'Nenhuma sessão ativa', ''));
    for (const item of list) this.agent.add(new Option(`${item.name} · ${providerName[item.provider ?? 'claude'] ?? item.provider ?? 'Claude Code'} · ${item.title ?? item.model ?? item.roomId}`, item.id));
    this.agent.value = list.some((item) => item.id === previous) ? previous : (list[0]?.id ?? '');
    this.current = list.find((item) => item.id === this.agent.value);
    this.updateModelUI();
    if (reload) void this.selectAgent();
  }

  private fillCodexEfforts(preferred?: string): void {
    const chosen = this.codexModels.find((item) => item.id === realCodexModelId(this.model.value)) ?? this.codexModels[0];
    const hints: Record<string, string> = { minimal: 'mínimo', low: 'mais econômico', medium: 'equilibrado', high: 'mais raciocínio', xhigh: 'extra alto', max: 'máximo', ultra: 'ultra' };
    this.effort.replaceChildren(new Option('Nível padrão', ''));
    for (const level of chosen?.efforts ?? []) this.effort.add(new Option(`${level} · ${hints[level] ?? level}`, level));
    this.effort.value = resolveModelEffort(chosen, preferred);
    this.effort.disabled = !(chosen?.efforts?.length);
  }

  private async selectAgent(): Promise<void> {
    this.current = this.liveMainAgents().find((item) => item.id === this.agent.value);
    this.models = [];
    this.codexModels = [];
    this.model.replaceChildren(new Option(this.current?.provider === 'opencode' ? 'Carregando modelos…' : 'Seleção de modelo nesta sessão', ''));
    this.effort.replaceChildren(new Option('Nível padrão', ''));
    this.effort.disabled = true;
    this.updateModelUI();
    if (!this.current) {
      setText(this.status, this.provider.value === 'opencode'
        ? 'Para conectar a DeepSeek API, abra o OpenCode no computador do serviço, use /connect e informe a chave lá. Depois /models. Modelos gratuitos confirmados aparecem aqui quando uma sessão OpenCode estiver ativa.'
        : 'Nenhuma sessão ativa deste provedor.');
      return;
    }
    this.ctx.select({ type: 'agent', id: this.current.id }, { focus: true });
    if (this.current.provider === 'codex') {
      await this.loadCodexForAgent(this.current);
      return;
    }
    if (this.current.provider !== 'opencode') {
      const provider = this.current.provider ?? 'claude';
      setText(this.status, `${providerName[provider] ?? provider} · ${this.current.model ?? 'modelo não informado'} · use a conversa da sessão no escritório.`);
      return;
    }
    setText(this.status, 'Buscando modelos disponíveis na conexão OpenCode…');
    this.loading = true;
    try {
      const res = await fetch(`/api/opencode/models?agentId=${encodeURIComponent(this.current.id)}`);
      const data = (await res.json()) as { models?: ModelChoice[]; error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      this.models = data.models ?? [];
      const free = this.models.filter((model) => model.free);
      this.model.replaceChildren(new Option(free.length ? 'Escolha um modelo gratuito…' : 'Nenhum modelo com custo zero confirmado', ''));
      for (const item of free) {
        const recommendation = modelPilotRecommendationText({ providerID: item.providerID, id: item.id });
        this.model.add(new Option(`${item.name} · ${item.providerID}${recommendation ? ` · ${recommendation}` : ''}`, `${item.providerID}/${item.id}`));
      }
      this.model.disabled = free.length === 0;
      this.effort.replaceChildren(new Option('Nível gerenciado pelo OpenCode', ''));
      this.effort.disabled = true;
      this.composer.disabled = false;
      this.send.disabled = false;
      setText(this.status, free.length ? `${free.length} modelos com custo zero confirmado · sessão atual: ${this.current.model ?? 'não informado'}` : (this.models.length ? 'O catálogo existe, mas não informa custo zero para nenhum modelo. Nenhum modelo foi liberado.' : 'A conexão não retornou modelos para este projeto.'));
    } catch (error) {
      setText(this.status, error instanceof Error ? error.message : 'Não foi possível carregar modelos OpenCode.');
      this.model.replaceChildren(new Option('OpenCode desconectado', ''));
      this.model.disabled = true;
      this.composer.disabled = true;
      this.send.disabled = true;
    } finally {
      this.loading = false;
    }
  }

  private async loadCodexForAgent(agent: AgentInfo): Promise<void> {
    setText(this.status, 'Buscando catálogo real do Codex…');
    this.loading = true;
    try {
      const res = await fetch('/api/codex/models', { cache: 'no-store' });
      const data = await res.json().catch(() => ({})) as { models?: unknown[]; error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      this.codexModels = normalizeCodexModels(data.models ?? []);
      const prefs = getCodexPrefs(agent.sessionId);
      const first = this.codexModels[0];
      this.model.replaceChildren(new Option(first ? `Padrão do Codex (${first.name}${first.defaultEffort ? ` · ${first.defaultEffort}` : ''})` : 'Padrão do Codex', ''));
      for (const item of this.codexModels) this.model.add(new Option(`${item.name} · ${item.id}`, item.id));
      const wanted = realCodexModelId(prefs?.model ?? agent.model);
      this.model.value = wanted && this.codexModels.some((item) => item.id === wanted) ? wanted : '';
      this.model.disabled = !this.codexModels.length;
      this.fillCodexEfforts(prefs?.effort);
      setText(this.status, `Codex · ${wanted ? friendlyModelLabel(wanted) : 'padrão'} · ${this.effort.value || 'nível padrão'}. Vale na próxima mensagem do agente.`);
    } catch (error) {
      setText(this.status, error instanceof Error ? error.message : 'Não foi possível carregar o catálogo do Codex.');
      this.model.replaceChildren(new Option('Catálogo do Codex indisponível', ''));
      this.model.disabled = true;
      this.effort.disabled = true;
    } finally {
      this.loading = false;
      this.updateModelUI();
    }
  }

  private updateModelUI(): void {
    const isOpenCode = this.current?.provider === 'opencode';
    const isCodex = this.current?.provider === 'codex';
    if (!isOpenCode) this.model.disabled = !isCodex || !this.codexModels.length;
    if (!isCodex) this.effort.disabled = true;
    this.composer.disabled = !isOpenCode;
    this.send.disabled = !isOpenCode;
  }

  private async chooseModel(): Promise<void> {
    if (!this.current) return;
    if (this.current.provider === 'codex') {
      this.fillCodexEfforts();
      this.saveVariant(true);
      return;
    }
    const [providerID, ...idParts] = this.model.value.split('/');
    const modelID = idParts.join('/');
    if (!this.current || !providerID || !modelID) return;
    const selected = this.models.find((item) => item.providerID === providerID && item.id === modelID);
    if (!selected?.free) return;
    this.model.disabled = true;
    setText(this.status, `Aplicando ${selected.name} · sessão…`);
    try {
      const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(this.current.sessionId)}/model`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ providerID, modelID }) });
      const result = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(result.error ?? `HTTP ${res.status}`);
      setText(this.status, `Modelo da sessão alterado para ${selected.name}. Custo reportado pelo catálogo: zero.`);
    } catch (error) {
      setText(this.status, error instanceof Error ? error.message : 'Não foi possível trocar o modelo.');
    } finally {
      this.model.disabled = false;
    }
  }

  private saveVariant(changedModel = false): void {
    if (!this.current || this.current.provider !== 'codex') return;
    const selection = resolveCodexSelection(this.codexModels, this.model.value, this.effort.value);
    const modelId = selection?.modelID ?? realCodexModelId(this.model.value);
    const level = selection?.effort ?? this.effort.value;
    setCodexPrefs(this.current.sessionId, { ...(modelId ? { model: modelId } : {}), ...(level ? { effort: level } : {}) });
    if (modelId && [...this.model.options].some((option) => option.value === modelId)) this.model.value = modelId;
    if (!changedModel) this.fillCodexEfforts(level);
    setText(this.status, `Codex · ${modelId ? friendlyModelLabel(modelId) : 'padrão'} · ${level || 'nível padrão'}. Vale na próxima mensagem do agente.`);
  }

  private async sendMessage(): Promise<void> {
    const text = this.composer.value.trim();
    if (!this.current || this.current.provider !== 'opencode' || !text) return;
    this.send.disabled = true;
    setText(this.status, 'Enviando sua mensagem para a sessão OpenCode…');
    try {
      const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(this.current.sessionId)}/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      this.composer.value = '';
      setText(this.status, 'Mensagem entregue à fila da sessão OpenCode. Acompanhe a atividade no escritório.');
    } catch (error) {
      setText(this.status, error instanceof Error ? error.message : 'Não foi possível enviar a mensagem.');
    } finally {
      this.send.disabled = false;
    }
  }
}
