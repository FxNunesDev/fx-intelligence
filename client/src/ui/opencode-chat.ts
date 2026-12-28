// Conversa direta com uma sessão OpenCode local: a gaveta do agente mostra esta caixa quando o agente é
// OpenCode, está aberto e tem sessionId. O texto vai para POST /api/opencode/sessions/:id/prompt.
//
// Modelo: o seletor fica recolhido (chip "Modelo: X [Trocar]") para não poluir a gaveta. O catálogo vem do
// próprio OpenCode, limitado aos provedores que têm chave/credencial (/api/opencode/providers). Por padrão
// aparecem poucos recomendados; "Ver todos" abre o catálogo completo. Modelo pago exige autorização; preço
// desconhecido fica bloqueado.
import type { AgentInfo } from '../../../shared/types';
import { h, setAttr, setHidden, setText } from './dom';
import { tr } from '../../../shared/i18n';
import { filterModels, groupModelsByPrice, isModelAvailable, modelDisplayLabel, priceStateOf, providerFilterOptions, unavailableModelLabel } from './model-filter';
import { modelPilotRecommendationText } from '../../../shared/model-recommendations';

interface ModelChoice {
  id: string;
  providerID: string;
  name: string;
  cost?: { input?: number; output?: number };
  free: boolean;
}

function modelCostText(cost: ModelChoice['cost']): string {
  if (!cost) return tr('preço desconhecido');
  const input = cost.input ?? 0;
  const output = cost.output ?? 0;
  if (input === 0 && output === 0) return tr('custo zero');
  return tr('US$ {0} entrada / US$ {1} saída por milhão', [input, output]);
}

// Sem lista fixa de recomendados: o catálogo já chega curado e ordenado pelo servidor.

export class OpencodeChat {
  readonly el: HTMLElement;
  private box: HTMLTextAreaElement;
  private send: HTMLButtonElement;
  private status: HTMLElement;
  private modeRow: HTMLElement;
  private modeSelect: HTMLSelectElement;
  private modeNote: HTMLElement;
  private switchingMode = false;
  private modelDetails: HTMLDetailsElement;
  private modelCurrent: HTMLElement;
  private modelFilter: HTMLInputElement;
  private providerFilter: HTMLSelectElement;
  private modelSel: HTMLSelectElement;
  private modelNote: HTMLElement;
  private showAllBox: HTMLInputElement;
  private agent?: AgentInfo;
  private models: ModelChoice[] = [];
  private modelsFor = '';
  private loadingModels = false;
  private busy = false;
  private applyingModel = false;
  private readonly drafts = new Map<string, string>();

  constructor() {
    this.box = h('textarea', {
      class: 'ui-opencode-chat__box',
      attrs: {
        rows: 3,
        placeholder: tr('Escreva uma mensagem para o agente…'),
        'aria-label': tr('Mensagem para o agente OpenCode'),
      },
    }) as HTMLTextAreaElement;
    this.send = h('button', {
      class: 'ui-opencode-chat__send',
      type: 'button',
      text: tr('Enviar'),
      attrs: { disabled: true },
      on: { click: () => void this.submit() },
    }) as HTMLButtonElement;
    this.status = h('p', { class: 'ui-opencode-chat__status', role: 'status', attrs: { 'aria-live': 'polite' } });

    this.modeNote = h('span', { class: 'ui-opencode-chat__mode-note' });
    this.modeSelect = h('select', {
      class: 'ui-opencode-chat__select',
      attrs: { 'aria-label': tr('Modo do agente OpenCode') },
      on: { change: () => void this.switchMode() },
    }) as HTMLSelectElement;
    this.modeSelect.append(new Option(tr('Executar'), 'build'), new Option(tr('Planejar (read-only)'), 'plan'));
    this.modeRow = h(
      'div',
      { class: 'ui-opencode-chat__mode' },
      h('span', { class: 'ui-opencode-chat__label', text: tr('MODO') }),
      this.modeSelect,
      this.modeNote,
    );

    this.modelCurrent = h('span', { class: 'ui-opencode-chat__current', text: tr('carregando…') });
    this.modelFilter = h('input', {
      class: 'ui-opencode-chat__filter',
      type: 'search',
      attrs: { placeholder: tr('Filtrar modelos…'), 'aria-label': tr('Filtrar modelos') },
    }) as HTMLInputElement;
    this.modelFilter.addEventListener('input', () => {
      if (this.agent) this.fillModels(this.agent);
    });
    this.providerFilter = h('select', {
      class: 'ui-opencode-chat__select',
      attrs: { 'aria-label': tr('Filtrar por provedor'), title: tr('Filtrar modelos por provedor') },
      on: { change: () => { if (this.agent) this.fillModels(this.agent); } },
    }) as HTMLSelectElement;
    this.providerFilter.append(new Option(tr('Todos os provedores'), ''));
    this.providerFilter.disabled = true;
    this.modelSel = h('select', {
      class: 'ui-opencode-chat__select',
      attrs: { 'aria-label': tr('Modelo da sessão OpenCode') },
      on: { change: () => this.onModelChange() },
    }) as HTMLSelectElement;
    this.modelNote = h('p', { class: 'ui-opencode-chat__note' });
    this.showAllBox = h('input', {
      type: 'checkbox',
      attrs: { 'aria-label': tr('Ver todos os modelos') },
      on: {
        change: () => {
          if (this.agent) this.fillModels(this.agent);
        },
      },
    }) as HTMLInputElement;

    this.modelDetails = h(
      'details',
      { class: 'ui-opencode-chat__picker' },
      h('summary', { class: 'ui-opencode-chat__summary' },
        h('span', { class: 'ui-opencode-chat__label', text: tr('MODELO') }),
        this.modelCurrent,
        h('span', { class: 'ui-opencode-chat__change', text: tr('Trocar') })),
      h('div', { class: 'ui-opencode-chat__models' },
        this.modelFilter,
        this.providerFilter,
        this.modelSel,
        this.modelNote,
        h('label', { class: 'ui-opencode-chat__all' }, this.showAllBox, h('span', { text: tr('Ver todos os modelos') }))),
    ) as HTMLDetailsElement;

    this.box.addEventListener('input', () => this.sync());
    this.box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void this.submit();
      }
    });

    this.el = h(
      'div',
      { class: 'ui-opencode-chat', hidden: true },
      h('label', { class: 'ui-opencode-chat__label', text: tr('CONVERSAR COM O AGENTE') }),
      this.modeRow,
      this.modelDetails,
      this.box,
      h('div', { class: 'ui-opencode-chat__actions' }, this.send),
      this.status,
    );
  }

  /** Mostra a caixa só para um agente principal OpenCode presente. Devolve se ela está visível. */
  render(agent: AgentInfo | undefined): boolean {
    const can = !!agent && agent.provider === 'opencode' && agent.kind === 'main' && agent.status !== 'offline' && !!agent.sessionId;
    const changed = agent?.id !== this.agent?.id;
    if (changed) {
      if (this.agent) this.drafts.set(this.agent.id, this.box.value);
      this.agent = agent;
      this.box.value = can && agent ? (this.drafts.get(agent.id) ?? '') : '';
      this.models = [];
      this.modelsFor = '';
      this.modelFilter.value = '';
      this.providerFilter.replaceChildren(new Option(tr('Todos os provedores'), ''));
      this.providerFilter.value = '';
      this.providerFilter.disabled = true;
      this.showAllBox.checked = false;
      this.modelDetails.open = false;
      this.modelNote.textContent = '';
      this.modeNote.textContent = '';
      this.modeSelect.parentElement?.classList.remove('is-error');
      this.sync();
    }
    setHidden(this.el, !can);
    if (!this.switchingMode) this.modeSelect.value = agent?.mode === 'plan' ? 'plan' : 'build';
    this.box.disabled = !can || this.busy;
    setAttr(this.box, 'placeholder', can ? tr('Escreva uma mensagem para {0}…', [agent?.name ?? tr('o agente')]) : tr('Selecione uma sessão OpenCode ativa.'));
    setText(this.modelCurrent, agent?.model || tr('não informado'));
    if (can && agent?.id && this.modelsFor !== agent.id) void this.loadModels(agent);
    return can;
  }

  private sync(): void {
    const hasText = this.box.value.trim().length > 0;
    this.send.disabled = !this.agent || !this.agent.sessionId || !hasText || this.busy;
  }

  private async switchMode(): Promise<void> {
    const agent = this.agent;
    if (!agent?.sessionId || this.switchingMode) return;
    const mode = this.modeSelect.value === 'plan' ? 'plan' : 'build';
    this.switchingMode = true;
    this.modeSelect.disabled = true;
    setText(this.modeNote, tr('Aplicando…'));
    try {
      const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId)}/agent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent: mode }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setText(this.modeNote, mode === 'plan' ? tr('Planejar') : tr('Executar'));
    } catch (error) {
      this.modeSelect.value = agent.mode === 'plan' ? 'plan' : 'build';
      setText(this.modeNote, error instanceof Error ? error.message : tr('Falha ao trocar o modo'));
    } finally {
      this.switchingMode = false;
      this.modeSelect.disabled = false;
    }
  }

  private async loadModels(agent: AgentInfo): Promise<void> {
    if (this.loadingModels) return;
    this.loadingModels = true;
    this.modelsFor = agent.id;
    this.modelSel.replaceChildren(new Option(tr('Carregando modelos…'), ''));
    this.modelSel.disabled = true;
    setText(this.modelNote, tr('Consultando o catálogo do OpenCode…'));
    try {
      const [modelsRes, providersRes] = await Promise.all([
        fetch(`/api/opencode/models?agentId=${encodeURIComponent(agent.id)}`),
        fetch(`/api/opencode/providers?agentId=${encodeURIComponent(agent.id)}`).catch(() => undefined),
      ]);
      const data = (await modelsRes.json().catch(() => ({}))) as { models?: ModelChoice[]; error?: string };
      if (!modelsRes.ok) throw new Error(data.error ?? `HTTP ${modelsRes.status}`);
      if (this.agent?.id !== agent.id) return;
      let linked: Set<string> | undefined;
      if (providersRes?.ok) {
        const providers = (await providersRes.json().catch(() => ({}))) as { providers?: string[] };
        if (Array.isArray(providers.providers)) linked = new Set(providers.providers);
      }
      const all = Array.isArray(data.models) ? data.models : [];
      this.models = linked ? all.filter((model) => linked.has(model.providerID)) : all;
      this.providerFilter.replaceChildren(...providerFilterOptions(this.models).map((option) => new Option(option.label, option.id)));
      this.providerFilter.value = '';
      this.providerFilter.disabled = !this.models.length;
      this.fillModels(agent);
    } catch (error) {
      if (this.agent?.id !== agent.id) return;
      this.models = [];
      this.modelSel.replaceChildren(new Option(tr('Catálogo indisponível'), ''));
      this.modelSel.disabled = true;
      setText(this.modelNote, error instanceof Error ? error.message : tr('Não foi possível carregar os modelos.'));
    } finally {
      this.loadingModels = false;
    }
  }

  private fillModels(agent: AgentInfo): void {
    const current = agent.model ?? '';
    const previous = this.modelSel.value;
    const query = this.modelFilter.value.trim().toLocaleLowerCase('pt-BR');
    const match = (model: ModelChoice) => !query || `${model.name} ${model.id} ${model.providerID}`.toLocaleLowerCase('pt-BR').includes(query);
    const providerFiltered = filterModels(this.models, this.providerFilter.value);
    const searched = providerFiltered.filter(match);
    const allGroups = groupModelsByPrice(searched);
    const free = allGroups.free;
    const paid = allGroups.paid;
    const unknown = allGroups.unknown;
    const showAll = this.showAllBox.checked || !!query;
    const pickFree = free.slice(0, 8);
    const pickPaid = paid.slice(0, 4);
    const currentModel = this.models.find((model) => model.id === current);
    const currentAvailable = isModelAvailable(this.models, current);
    this.modelSel.replaceChildren();
    const addGroup = (label: string, list: ModelChoice[], disabled = false) => {
      if (!list.length) return;
      const group = document.createElement('optgroup');
      group.label = label;
      for (const model of list) {
        const option = document.createElement('option');
        option.value = `${model.providerID}\n${model.id}`;
        const recommendation = model.free ? modelPilotRecommendationText({ providerID: model.providerID, id: model.id }) : '';
        option.textContent = `${model.name} · ${model.providerID} · ${modelCostText(model.cost)}${recommendation ? ` · ${recommendation}` : ''}`;
        option.title = modelDisplayLabel(model);
        option.disabled = disabled;
        group.append(option);
      }
      this.modelSel.append(group);
    };
    if (currentModel && !free.includes(currentModel) && !paid.includes(currentModel) && match(currentModel) && !unknown.includes(currentModel)) addGroup(tr('Modelo atual'), [currentModel]);
    if (showAll) {
      addGroup(tr('Gratuitos — custo zero confirmado'), free);
      addGroup(tr('Pagos — exigem autorização'), paid);
      addGroup(tr('Preço desconhecido — bloqueados'), unknown, true);
    } else {
      addGroup(tr('Recomendados gratuitos'), pickFree);
      addGroup(tr('Recomendados pagos'), pickPaid);
    }
    const shown = showAll ? free.length + paid.length + unknown.length : pickFree.length + pickPaid.length + (currentModel && !free.includes(currentModel) && !paid.includes(currentModel) && match(currentModel) && !unknown.includes(currentModel) ? 1 : 0);
    if (!this.models.length || !shown) {
      this.modelSel.append(new Option(this.models.length ? tr('Nenhum modelo encontrado') : tr('Nenhum modelo disponível'), ''));
      this.modelSel.disabled = true;
      setText(this.modelNote, this.models.length ? tr('Nenhum modelo corresponde ao filtro.') : tr('O catálogo não retornou modelos para este projeto.'));
      return;
    }
    const values = new Set([...this.modelSel.options].map((option) => option.value));
    if (previous && values.has(previous)) this.modelSel.value = previous;
    else {
      const currentOption = current ? [...this.modelSel.options].find((option) => option.value.split('\n')[1] === current) : undefined;
      if (currentOption) this.modelSel.value = currentOption.value;
      else {
        const missing = current && !currentAvailable ? unavailableModelLabel(current) : (current ? tr('Modelo atual: {0}', [current]) : tr('Escolha um modelo…'));
        this.modelSel.prepend(new Option(missing, ''));
        this.modelSel.value = '';
      }
    }
    this.modelSel.disabled = false;
    setText(this.modelNote, `${tr('{0} exibidos · {1} no catálogo · atual: {2}', [shown, this.models.length, current || tr('não informado')])}${current && !currentAvailable ? ` · ${unavailableModelLabel(current)}` : ''}`);
  }

  private onModelChange(): void {
    const selected = this.selectedModel();
    if (!selected) return;
    const state = priceStateOf(selected);
    if (state === 'free') {
      void this.applySelectedModel(false);
      return;
    }
    if (state === 'unknown' || !selected.cost) {
      setText(this.modelNote, tr('Preço desconhecido: este modelo fica bloqueado.'));
      return;
    }
    setText(this.modelNote, `${selected.name} · ${modelCostText(selected.cost)}`);
    void this.applySelectedModel(true);
  }

  private selectedModel(): ModelChoice | undefined {
    const [providerID, ...rest] = this.modelSel.value.split('\n');
    const id = rest.join('\n');
    if (!providerID || !id) return undefined;
    return this.models.find((model) => model.providerID === providerID && model.id === id);
  }

  private async applySelectedModel(paidApproved: boolean): Promise<void> {
    const agent = this.agent;
    const selected = this.selectedModel();
    if (!agent?.sessionId || !selected || this.applyingModel) return;
    const price = priceStateOf(selected);
    if (price === 'unknown' || !selected.cost) {
      setText(this.modelNote, tr('Preço desconhecido: este modelo fica bloqueado.'));
      return;
    }
    if (price === 'paid' && !paidApproved) return;
    this.applyingModel = true;
    this.modelSel.disabled = true;
    setText(this.modelNote, tr('Aplicando {0} à sessão…', [selected.name]));
    try {
      const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId)}/model`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerID: selected.providerID, modelID: selected.id, paidApproved }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setText(this.modelCurrent, selected.name);
      setText(this.modelNote, tr('Modelo alterado para {0}.', [selected.name]));
    } catch (error) {
      setText(this.modelNote, error instanceof Error ? error.message : tr('Não foi possível trocar o modelo.'));
    } finally {
      this.applyingModel = false;
      this.modelSel.disabled = false;
    }
  }

  private async submit(): Promise<void> {
    const agent = this.agent;
    const text = this.box.value.trim();
    if (!agent?.sessionId || !text || this.busy) return;
    this.busy = true;
    this.sync();
    setText(this.status, tr('Enviando sua mensagem para a sessão OpenCode…'));
    this.status.classList.remove('is-error');
    try {
      const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId)}/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      this.box.value = '';
      this.drafts.delete(agent.id);
      setText(this.status, tr('Mensagem enviada. A resposta aparece na atividade do escritório.'));
    } catch (error) {
      this.status.classList.add('is-error');
      setText(this.status, error instanceof Error ? error.message : tr('Não foi possível enviar a mensagem.'));
    } finally {
      this.busy = false;
      this.sync();
    }
  }
}
