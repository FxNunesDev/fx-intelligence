import { PANEL_ICONS } from './panel-icons';
// Especialistas sob demanda: painel local para convocar e acompanhar investigação/implementação/revisão.
// Toda a autorização/custo/concorrência é feita pelo servidor; o painel só exibe e envia o pedido.
import type { SpecialistInvocation, SpecialistProfile, SpecialistProfileAuditEntry, SpecialistProjectProposal } from '../../../shared/specialists';
import { tr } from '../../../shared/i18n';
import { modelPilotRecommendationReasonText, modelPilotRecommendationText, pilotFunctionForSpecialistRole, pilotRecommendationNotice, pilotRecommendationReason } from '../../../shared/model-recommendations';
import type { SpecialistProfileTemplateKey } from '../../../shared/specialist-profile-templates';
import { normalizeCodexModels, normalizeOpenCodeModels, resolveModelEffort } from '../../../shared/model-normalize';
import {
  buildSpecialistProfilePayload,
  emptySpecialistProfileForm,
  newProfileFormFromTemplate,
  normalizeSpecialistProfileFormForRole,
  sensitiveProfileChanges,
  specialistCatalogModelAllowed,
  specialistProfileFormFromProfile,
  validateSpecialistProfileForm,
  type SensitiveProfileChange,
  type SpecialistProfileFormState,
} from './specialist-profile-form';
import { specialistCatalogTargets, specialistTargetAllowed, type SpecialistCatalogProject } from './specialist-catalog';
import { specialistFollowUpObjective } from './specialist-conversation';
import { renderMarkdown } from './markdown';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setText } from './dom';

interface DirectorOption { id: string; name: string; pcName?: string }
interface WorkerOption { id: string; name: string; status?: string }
type CatalogProjectOption = SpecialistCatalogProject;

interface Snapshot { enabled?: boolean; profiles?: SpecialistProfile[]; invocations?: SpecialistInvocation[]; proposals?: SpecialistProjectProposal[] }

function statusLabel(status: SpecialistInvocation['status']): string {
  switch (status) {
    case 'proposed': return tr('proposto');
    case 'authorized': return tr('autorizado');
    case 'starting': return tr('iniciando');
    case 'working': return tr('executando');
    case 'cancelling': return tr('cancelando');
    case 'timed-out': return tr('tempo esgotado');
    case 'done': return tr('concluído');
    case 'failed': return tr('falhou');
    case 'cancelled': return tr('cancelado');
    default: return status;
  }
}

function roleLabel(role: SpecialistInvocation['role']): string {
  return role === 'investigacao' ? tr('investigação') : role === 'implementacao' ? tr('implementação') : tr('revisão');
}

/** Aviso visível de escopo do papel escolhido antes de convocar. */
export function specialistRoleScopeText(role: SpecialistProfile['role']): string {
  if (role === 'implementacao') return tr('Programação pode executar e alterar arquivos do projeto autorizado.');
  if (role === 'investigacao') return tr('Investigação é somente leitura: não altera arquivos do projeto.');
  return tr('Revisão é somente leitura: não altera arquivos do projeto.');
}

const CORRECTION_INTENT = /\b(?:corrija|corrigir|corrige|consertar|conserte|implemente|implementar|altere|alterar|modifique|modificar|edite|editar|resolva|resolver|execute|executar|crie|criar|remova|remover|ajuste|ajustar|troque|trocar)\b/i;

/** Avisa quando um perfil somente leitura recebe um objetivo de correção/alteração. */
export function specialistObjectiveWarning(role: SpecialistProfile['role'], objective: string): string {
  if (role !== 'investigacao' && role !== 'revisao') return '';
  const normalized = objective.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!CORRECTION_INTENT.test(normalized)) return '';
  return tr('Atenção: o objetivo pede correção/alteração, mas este perfil é somente leitura e não pode alterar arquivos. Use um perfil de Programação para executar.');
}

function costLabel(invocation: SpecialistInvocation): string {
  const kind = invocation.costKind === 'codex-plan' ? tr('Codex por assinatura')
    : invocation.costKind === 'paid' ? tr('pago autorizado')
      : invocation.costKind === 'free' ? tr('gratuito confirmado') : tr('desconhecido');
  const cost = typeof invocation.cost === 'number' ? ` · US$ ${invocation.cost.toFixed(4)}` : '';
  const tokens = typeof invocation.tokensIn === 'number' || typeof invocation.tokensOut === 'number'
    ? ` · tokens ${invocation.tokensIn ?? '?'}/${invocation.tokensOut ?? '?'}` : '';
  return `${kind}${invocation.paidApproved ? ` (${invocation.approvedBy || 'aprovado'})` : ''}${cost}${tokens}`;
}

export class SpecialistsPanel implements UiComponent {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private status: HTMLElement;
  private list: HTMLElement;
  private form: HTMLElement;
  private directorSelect: HTMLSelectElement;
  private profileSelect: HTMLSelectElement;
  private recommendationHint: HTMLElement;
  private accessNotice: HTMLElement;
  private roleWarning: HTMLElement;
  private catalogSelect: HTMLSelectElement;
  private catalogRow: HTMLElement;
  private pcSelect: HTMLSelectElement;
  private projectInput: HTMLInputElement;
  private objectiveInput: HTMLTextAreaElement;
  private submit: HTMLButtonElement;
  private refreshBtn: HTMLButtonElement;
  private continuationNotice: HTMLElement;
  private continuation: SpecialistInvocation | undefined;
  private historySignature = '';
  private profiles: SpecialistProfile[] = [];
  private proposals: SpecialistProjectProposal[] = [];
  private proposalList: HTMLElement;
  private invocations: SpecialistInvocation[] = [];
  private directors: DirectorOption[] = [];
  private workers: WorkerOption[] = [];
  private catalogProjects: CatalogProjectOption[] = [];
  private integrationEnabled = false;
  private enabled = false;
  private loading = false;
  private initialized = false;
  // Gerenciador de perfis operacionais
  private profileManager: HTMLElement;
  private profileList: HTMLElement;
  private profileFormWrap: HTMLElement;
  private profileFormStatus: HTMLElement;
  private profileNameInput: HTMLInputElement;
  private profileRoleSelect: HTMLSelectElement;
  private profileDescriptionInput: HTMLInputElement;
  private profileCharterInput: HTMLTextAreaElement;
  private profileEnabledCheck: HTMLInputElement;
  private profileEngineSelect: HTMLSelectElement;
  private profileProviderInput: HTMLInputElement;
  private profileModelInput: HTMLInputElement;
  private profileEffortInput: HTMLInputElement;
  private profileCatalogPc: HTMLSelectElement;
  private profileModelList: HTMLDataListElement;
  private profileEffortList: HTMLDataListElement;
  private profileCatalogRequest = 0;
  private profileModels: Array<{ id: string; providerID?: string; efforts?: string[]; defaultEffort?: string; price?: 'free' | 'paid' | 'unknown' }> = [];
  private profileModeSelect: HTMLSelectElement;
  private profileCostSelect: HTMLSelectElement;
  private profilePcWrap: HTMLElement;
  private profileProjectsInput: HTMLTextAreaElement;
  private profileCatalogSelect: HTMLSelectElement;
  private profileMaxRoundsInput: HTMLInputElement;
  private profileMaxParallelInput: HTMLInputElement;
  private profileTimeoutInput: HTMLInputElement;
  private profileMaxCostInput: HTMLInputElement;
  private profileTokensInInput: HTMLInputElement;
  private profileTokensOutInput: HTMLInputElement;
  private profileReuseInput: HTMLInputElement;
  private profileEphemeralCheck: HTMLInputElement;
  private profileActorInput: HTMLInputElement;
  private profileSensitiveRow: HTMLElement;
  private profileSensitiveList: HTMLElement;
  private profileSensitiveCheck: HTMLInputElement;
  private profileAuditList: HTMLElement;
  private profilePcInputs: HTMLInputElement[] = [];
  private profilePcValues: string[] = [];
  private editingProfileId: string | null = null;
  private editingProfileOriginal: SpecialistProfile | null = null;
  private profileFormOpen = false;
  private profileMessage = '';
  private profileAudit: SpecialistProfileAuditEntry[] = [];

  constructor(private readonly ctx: UiContext) {
    this.button = iconButton(PANEL_ICONS.specialists, tr('Especialistas sob demanda'), () => void this.toggle(), 'ui-btn-specialists');
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.setAttribute('aria-expanded', 'false');
    const close = h('button', { class: 'ui-computers__close', type: 'button', text: '×', attrs: { 'aria-label': tr('Fechar Especialistas') }, on: { click: () => this.close() } });
    this.status = h('p', { class: 'ui-computers__status', role: 'status', attrs: { 'aria-live': 'polite' }, text: tr('Carregando especialistas...') });
    this.list = h('div', { class: 'ui-specialists__history' });

    this.directorSelect = h('select', { class: 'ui-directors__input', attrs: { 'aria-label': tr('Diretor responsável') } }) as HTMLSelectElement;
    this.profileSelect = h('select', { class: 'ui-directors__input', attrs: { 'aria-label': tr('Perfil de especialista') } }) as HTMLSelectElement;
    this.recommendationHint = h('p', { class: 'ui-meetings__note', text: pilotRecommendationNotice() });
    this.accessNotice = h('p', { class: 'ui-meetings__note', attrs: { 'data-role': 'specialist-access-notice' }, text: '' });
    this.roleWarning = h('p', { class: 'ui-meetings__alert', role: 'alert', hidden: true, attrs: { 'data-role': 'specialist-readonly-warning' }, text: '' });
    this.catalogSelect = h('select', { class: 'ui-directors__input', attrs: { 'aria-label': tr('Projeto do catálogo') }, on: { change: () => { this.clearContinuation(); this.syncCatalogProject(); } } }) as HTMLSelectElement;
    this.catalogRow = h('div', { class: 'ui-directors__form', hidden: true },
      h('label', { class: 'ui-directors__label', text: tr('Projeto do catálogo') }), this.catalogSelect,
    );
    this.pcSelect = h('select', { class: 'ui-directors__input', attrs: { 'aria-label': tr('Computador do especialista') } }) as HTMLSelectElement;
    this.projectInput = h('input', { class: 'ui-directors__input', type: 'text', attrs: { placeholder: tr('Caminho completo do projeto autorizado'), 'aria-label': tr('Projeto autorizado') } }) as HTMLInputElement;
    this.objectiveInput = h('textarea', { class: 'ui-directors__textarea', attrs: { rows: 4, maxlength: 10000, placeholder: tr('Objetivo, escopo e critérios de aceite para o especialista'), 'aria-label': tr('Objetivo da convocação') } }) as HTMLTextAreaElement;
    this.submit = h('button', { class: 'ui-directors__primary', type: 'button', text: tr('Enviar mensagem'), attrs: { disabled: true }, on: { click: () => void this.invoke() } }) as HTMLButtonElement;
    this.refreshBtn = h('button', { class: 'ui-computers__refresh', type: 'button', text: tr('Atualizar'), on: { click: () => void this.refresh(true) } }) as HTMLButtonElement;

    // -------- Gerenciador de perfis --------
    this.profileNameInput = h('input', { class: 'ui-directors__input', type: 'text', attrs: { 'aria-label': tr('Nome do perfil'), placeholder: tr('Nome do perfil') } }) as HTMLInputElement;
    this.profileRoleSelect = h('select', { class: 'ui-directors__input', attrs: { 'aria-label': tr('Papel do perfil') } }) as HTMLSelectElement;
    this.profileRoleSelect.append(
      new Option(tr('Investigação'), 'investigacao'), new Option(tr('Programação'), 'implementacao'), new Option(tr('Revisão'), 'revisao'),
    );
    this.profileDescriptionInput = h('input', { class: 'ui-directors__input', type: 'text', attrs: { 'aria-label': tr('Descrição do perfil'), placeholder: tr('Descrição do perfil') } }) as HTMLInputElement;
    this.profileCharterInput = h('textarea', { class: 'ui-directors__textarea', attrs: { rows: 3, 'aria-label': tr('Instruções do perfil'), placeholder: tr('Instruções do perfil') } }) as HTMLTextAreaElement;
    this.profileEnabledCheck = h('input', { type: 'checkbox', attrs: { 'aria-label': tr('Perfil habilitado') } }) as HTMLInputElement;
    this.profileEngineSelect = h('select', { class: 'ui-directors__input', attrs: { 'aria-label': tr('Motor do perfil') } }) as HTMLSelectElement;
    this.profileEngineSelect.append(new Option('Codex', 'codex'), new Option('OpenCode', 'opencode'));
    this.profileCatalogPc = h('select', { class: 'ui-directors__input', attrs: { 'aria-label': tr('Computador') } }) as HTMLSelectElement;
    this.profileModelList = h('datalist', { attrs: { id: 'specialist-profile-models' } }) as HTMLDataListElement;
    this.profileEffortList = h('datalist', { attrs: { id: 'specialist-profile-efforts' } }) as HTMLDataListElement;
    this.profileProviderInput = h('input', { class: 'ui-directors__input', type: 'text', attrs: { 'aria-label': tr('Provedor do modelo'), placeholder: tr('Provedor (ex.: opencode)') } }) as HTMLInputElement;
    this.profileModelInput = h('input', { class: 'ui-directors__input', type: 'text', attrs: { 'aria-label': tr('Modelo do perfil'), placeholder: tr('Modelo (ex.: muse-ember-1.1-free)') } }) as HTMLInputElement;
    this.profileEffortInput = h('input', { class: 'ui-directors__input', type: 'text', attrs: { 'aria-label': tr('Esforço do perfil'), placeholder: tr('Esforço (padrão: default)') } }) as HTMLInputElement;
    this.profileModelInput.setAttribute('list', this.profileModelList.id);
    this.profileEffortInput.setAttribute('list', this.profileEffortList.id);
    this.profileModeSelect = h('select', { class: 'ui-directors__input', attrs: { 'aria-label': tr('Modo do perfil') } }) as HTMLSelectElement;
    this.profileModeSelect.append(new Option(tr('Planejar (somente leitura)'), 'plan'), new Option(tr('Executar'), 'build'));
    this.profileCostSelect = h('select', { class: 'ui-directors__input', attrs: { 'aria-label': tr('Política de custo do perfil') } }) as HTMLSelectElement;
    this.profileCostSelect.append(
      new Option(tr('Somente gratuitos (padrão)'), 'free-only'),
      new Option(tr('Permitir modelos pagos'), 'paid-approval'),
      new Option(tr('Codex por assinatura'), 'codex-plan'),
    );
    this.profilePcWrap = h('div', { class: 'ui-directors__checks' });
    this.profileProjectsInput = h('textarea', { class: 'ui-directors__textarea', attrs: { rows: 3, 'aria-label': tr('Projetos autorizados do perfil'), placeholder: tr('Projetos autorizados (um caminho por linha)') } }) as HTMLTextAreaElement;
    this.profileCatalogSelect = h('select', { class: 'ui-directors__input', attrs: { 'aria-label': tr('Usar projeto do catálogo no perfil') } }) as HTMLSelectElement;
    this.profileMaxRoundsInput = h('input', { class: 'ui-directors__input', type: 'number', attrs: { min: 1, max: 5, step: 1, 'aria-label': tr('Rodadas máximas') } }) as HTMLInputElement;
    this.profileMaxParallelInput = h('input', { class: 'ui-directors__input', type: 'number', attrs: { min: 1, max: 10, step: 1, 'aria-label': tr('Concorrência máxima') } }) as HTMLInputElement;
    this.profileTimeoutInput = h('input', { class: 'ui-directors__input', type: 'number', attrs: { min: 1, max: 1800, step: 1, 'aria-label': tr('Tempo limite em segundos') } }) as HTMLInputElement;
    this.profileMaxCostInput = h('input', { class: 'ui-directors__input', type: 'number', attrs: { min: 0, step: '0.01', 'aria-label': tr('Orçamento máximo em dólares') } }) as HTMLInputElement;
    this.profileTokensInInput = h('input', { class: 'ui-directors__input', type: 'number', attrs: { min: 0, step: 1, 'aria-label': tr('Limite de tokens de entrada') } }) as HTMLInputElement;
    this.profileTokensOutInput = h('input', { class: 'ui-directors__input', type: 'number', attrs: { min: 0, step: 1, 'aria-label': tr('Limite de tokens de saída') } }) as HTMLInputElement;
    this.profileReuseInput = h('input', { class: 'ui-directors__input', type: 'number', attrs: { min: 0, step: 1, 'aria-label': tr('Janela de reuso em segundos') } }) as HTMLInputElement;
    this.profileEphemeralCheck = h('input', { type: 'checkbox' }) as HTMLInputElement;
    this.profileActorInput = h('input', { class: 'ui-directors__input', type: 'text', attrs: { 'aria-label': tr('Operador (auditoria)'), placeholder: tr('Operador (auditoria)') } }) as HTMLInputElement;
    this.profileActorInput.value = 'operador-local';
    this.profileSensitiveList = h('div', { class: 'ui-share__list' });
    this.profileSensitiveCheck = h('input', { type: 'checkbox', attrs: { 'aria-label': tr('Confirmo as alterações sensíveis') } }) as HTMLInputElement;
    this.profileSensitiveRow = h('div', { class: 'ui-meetings__alert', hidden: true },
      h('strong', { text: tr('Confirmação explícita necessária') }),
      this.profileSensitiveList,
      h('label', { class: 'ui-directors__check' }, this.profileSensitiveCheck,
        h('span', { text: tr('Confirmo as alterações sensíveis de modelo, política de custo ou escopo neste perfil habilitado.') })),
    );
    this.profileAuditList = h('div', { class: 'ui-share__list', attrs: { 'data-role': 'profile-audit' } });
    this.profileFormStatus = h('p', { class: 'ui-meetings__note', role: 'status', attrs: { 'aria-live': 'polite' }, text: this.profileMessage });
    this.profileList = h('div', { class: 'ui-computers__list ui-share__list' });
    const newProfileBtn = h('button', { class: 'ui-directors__primary', type: 'button', text: tr('Novo perfil'), attrs: { 'data-action': 'new-profile' }, on: { click: () => this.openProfileEditor() } });
    const templateButtons = h('div', { class: 'ui-directors__actions' },
      h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Sugestão Programação (Muse Ember 1.1 Free)'), attrs: { 'data-template': 'programacao' }, on: { click: () => this.applyProfileTemplate('programacao') } }),
      h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Sugestão Investigação (DeepSeek V4.1 Flash Free)'), attrs: { 'data-template': 'investigacao' }, on: { click: () => this.applyProfileTemplate('investigacao') } }),
      h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Sugestão Revisão (modelo gratuito manual)'), attrs: { 'data-template': 'revisao' }, on: { click: () => this.applyProfileTemplate('revisao') } }),
    );
    const field = (label: string, control: HTMLElement) => h('label', { class: 'ui-directors__label' }, h('span', { text: label }), control);
    const saveProfileBtn = h('button', { class: 'ui-directors__primary', type: 'button', text: tr('Salvar perfil'), attrs: { 'data-action': 'save-profile' }, on: { click: () => void this.saveProfile() } });
    const cancelProfileBtn = h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Cancelar'), on: { click: () => this.closeProfileEditor() } });
    this.profileFormWrap = h('div', { class: 'ui-directors__form', hidden: true },
      h('p', { class: 'ui-meetings__note', text: `${tr('Codex por assinatura')} · ${tr('Pagos somente com aprovação explícita')}` }),
      templateButtons,
      field(tr('Nome do perfil'), this.profileNameInput),
      field(tr('Papel do perfil'), this.profileRoleSelect),
      field(tr('Descrição do perfil'), this.profileDescriptionInput),
      field(tr('Instruções do perfil'), this.profileCharterInput),
      field(tr('Motor do perfil'), this.profileEngineSelect),
      field(tr('Computador do especialista'), this.profileCatalogPc),
      field(tr('Modelo do perfil'), this.profileModelInput),
      field(tr('Esforço do perfil'), this.profileEffortInput),
      this.profileModelList, this.profileEffortList,
      field(tr('Modo do perfil'), this.profileModeSelect),
      field(tr('Política de custo do perfil'), this.profileCostSelect),
      h('details', { class: 'ui-model-guidance' }, h('summary', { text: tr('Configurações avançadas') }),
      field(tr('Provedor do modelo'), this.profileProviderInput),
      field(tr('Computadores autorizados do perfil'), this.profilePcWrap),
      field(tr('Projetos autorizados do perfil'), this.profileProjectsInput),
      field(tr('Usar projeto do catálogo no perfil'), this.profileCatalogSelect),
      h('div', { class: 'ui-directors__row' },
        field(tr('Rodadas máximas'), this.profileMaxRoundsInput),
        field(tr('Concorrência máxima'), this.profileMaxParallelInput),
      ),
      h('div', { class: 'ui-directors__row' },
        field(tr('Tempo limite em segundos'), this.profileTimeoutInput),
        field(tr('Orçamento máximo em dólares'), this.profileMaxCostInput),
      ),
      h('div', { class: 'ui-directors__row' },
        field(tr('Limite de tokens de entrada'), this.profileTokensInInput),
        field(tr('Limite de tokens de saída'), this.profileTokensOutInput),
      ),
      h('div', { class: 'ui-directors__row' },
        field(tr('Janela de reuso em segundos'), this.profileReuseInput),
        h('label', { class: 'ui-directors__check' }, this.profileEphemeralCheck, h('span', { text: tr('Sessão efêmera (não reutilizar conversa)') })),
      ),
      h('p', { class: 'ui-meetings__note', text: tr('Rodadas máximas é um limite de referência do perfil; o fluxo de Especialistas executa um turno por convocação (rodadas são controladas na SL REUNIÃO). Orçamento máximo e limites de tokens só podem ser verificados após a execução (a invocação falha se forem excedidos); timeout, cancelamento, concorrência e respostas tardias são aplicados pelo servidor.') }),
      field(tr('Operador (auditoria)'), this.profileActorInput)),
      h('label', { class: 'ui-directors__check' }, this.profileEnabledCheck, h('span', { text: tr('Perfil habilitado') })),
      this.profileSensitiveRow,
      h('div', { class: 'ui-directors__actions' }, saveProfileBtn, cancelProfileBtn),
    );
    this.profileManager = h('div', { class: 'ui-specialists__profiles', attrs: { 'data-role': 'profile-manager' } },
      h('div', { class: 'ui-directors__actions' }, newProfileBtn),
      this.profileList,
      this.profileFormStatus,
      this.profileFormWrap,
      this.profileAuditList,
    );

    const proposalName = h('input', { class: 'ui-directors__input', type: 'text' }) as HTMLInputElement;
    const proposalObjective = h('textarea', { class: 'ui-directors__textarea', attrs: { rows: 3 } }) as HTMLTextAreaElement;
    const proposalContext = h('textarea', { class: 'ui-directors__textarea', attrs: { rows: 3 } }) as HTMLTextAreaElement;
    const proposalRole = h('select', { class: 'ui-directors__input' }) as HTMLSelectElement;
    proposalRole.append(new Option(tr('Investigação'), 'investigacao'), new Option(tr('Programação'), 'implementacao'), new Option(tr('Revisão'), 'revisao'));
    this.proposalList = h('div', { class: 'ui-share__list' });
    const proposalStatus = h('p', { class: 'ui-meetings__note', role: 'status' });
    const saveProposal = h('button', { class: 'ui-directors__primary', type: 'button', text: tr('Salvar proposta'), on: { click: () => {
      void (async () => {
        try {
          const response = await fetch('/api/specialists/proposals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: proposalName.value, objective: proposalObjective.value, context: proposalContext.value, role: proposalRole.value, actor: 'operador-local' }) });
          const body = await response.json().catch(() => ({})) as { error?: string };
          if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
          proposalName.value = ''; proposalObjective.value = ''; proposalContext.value = '';
          setText(proposalStatus, tr('Proposta salva.'));
          await this.refresh(false);
        } catch (error) { setText(proposalStatus, error instanceof Error ? error.message : tr('Não foi possível salvar a proposta.')); }
      })();
    } } });
    const proposalPanel = h('details', { class: 'ui-model-guidance' }, h('summary', { text: tr('Planejar novo projeto') }),
      h('p', { class: 'ui-meetings__note', text: tr('A proposta é um rascunho sem execução ou pasta autorizada.') }),
      field(tr('Nome do projeto'), proposalName), field(tr('Papel do perfil'), proposalRole),
      field(tr('Objetivo'), proposalObjective), field(tr('Contexto'), proposalContext), saveProposal, proposalStatus, this.proposalList);

    this.continuationNotice = h('div', { class: 'ui-specialists__continuation', hidden: true });
    this.form = h('div', { class: 'ui-directors__form ui-specialists__composer' },
      h('label', { class: 'ui-directors__label', text: tr('Perfil') }), this.profileSelect,
      this.accessNotice,
      this.roleWarning,
      this.catalogRow,
      h('details', { class: 'ui-model-guidance' }, h('summary', { text: tr('Destino e detalhes') }),
        h('label', { class: 'ui-directors__label', text: tr('Diretor solicitante') }), this.directorSelect,
        h('label', { class: 'ui-directors__label', text: tr('Computador autorizado') }), this.pcSelect,
        h('label', { class: 'ui-directors__label', text: tr('Projeto autorizado') }), this.projectInput,
        this.recommendationHint),
      this.continuationNotice,
      h('label', { class: 'ui-directors__label', text: tr('Mensagem ao especialista') }), this.objectiveInput,
      h('div', { class: 'ui-directors__actions' }, this.submit),
    );
    this.el = h('section', { class: 'ui-computers ui-share ui-specialists', role: 'dialog', attrs: { 'aria-label': tr('Especialistas sob demanda'), 'aria-hidden': 'true' }, hidden: true },
      h('header', { class: 'ui-computers__head' }, h('div', {}, h('span', { class: 'ui-computers__eyebrow', text: 'FX ESPECIALISTAS' }), h('h2', { text: tr('Especialistas') })), close),
      this.status,
      this.form,
      h('h3', { class: 'ui-specialists__heading', text: tr('Conversas recentes') }),
      this.list,
      h('details', { class: 'ui-model-guidance' }, h('summary', { text: tr('Gerenciar especialistas') }), this.profileManager, proposalPanel),
      h('div', { class: 'ui-specialists__footer' }, this.refreshBtn),
    );

    this.profileRoleSelect.addEventListener('change', () => this.onProfileFormControlChange());
    this.profileEngineSelect.addEventListener('change', () => {
      this.profileModelInput.value = '';
      this.profileProviderInput.value = '';
      this.profileEffortInput.value = 'default';
      this.onProfileFormControlChange();
      void this.loadProfileModels();
    });
    this.profileCatalogPc.addEventListener('change', () => void this.loadProfileModels());
    this.profileModelInput.addEventListener('change', () => this.syncProfileModelChoice());
    this.profileCostSelect.addEventListener('change', () => this.renderProfileModelOptions());
    this.profileProjectsInput.addEventListener('change', () => void this.loadProfileModels());
    this.profileCatalogSelect.addEventListener('change', () => this.addProfileCatalogProject());
    this.profileSelect.addEventListener('change', () => { this.clearContinuation(); this.syncProfile(); });
    this.directorSelect.addEventListener('change', () => this.syncSubmit());
    this.pcSelect.addEventListener('change', () => { this.clearContinuation(); this.catalogSelect.value = ''; this.syncSubmit(); });
    this.projectInput.addEventListener('input', () => {
      const selected = specialistCatalogTargets(this.catalogProjects).find((target) => target.key === this.catalogSelect.value);
      const current = this.projectInput.value.trim().replace(/\\/g, '/').toLowerCase();
      if (selected && selected.location.path.replace(/\\/g, '/').toLowerCase() !== current) {
        this.catalogSelect.value = '';
        this.syncSubmit();
      }
      this.syncSubmit();
    });
    this.objectiveInput.addEventListener('input', () => { this.syncRoleWarning(); this.syncSubmit(); });
    this.writeProfileForm(emptySpecialistProfileForm());
    window.setInterval(() => { if (!this.el.hidden && !document.hidden) void this.refresh(false); }, 5_000);
  }

  render(): void {
    // Atualizado por refresh().
  }

  private async toggle(): Promise<void> {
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
    if (open) setText(this.status, tr('Carregando especialistas...'));
    try {
      const [specRes, dirRes, workRes, catalog, auditRes] = await Promise.all([
        fetch('/api/specialists', { cache: 'no-store' }),
        fetch('/api/directors', { cache: 'no-store' }).catch(() => undefined),
        fetch('/api/fx-workers', { cache: 'no-store' }).catch(() => undefined),
        this.loadProjectCatalog().catch(() => []),
        fetch('/api/specialists/profiles/audit', { cache: 'no-store' }).catch(() => undefined),
      ]);
      if (!specRes.ok) {
        setText(this.status, tr('Especialistas indisponíveis.'));
        this.profiles = [];
        this.invocations = [];
        this.enabled = false;
        this.renderState();
        return;
      }
      const snap = await specRes.json().catch(() => ({})) as Snapshot;
      this.enabled = snap.enabled === true;
      this.profiles = Array.isArray(snap.profiles) ? snap.profiles : [];
      this.invocations = Array.isArray(snap.invocations) ? snap.invocations : [];
      this.proposals = Array.isArray(snap.proposals) ? snap.proposals : [];
      this.renderProposals();
      if (dirRes?.ok) {
        const body = await dirRes.json().catch(() => ({})) as { directors?: DirectorOption[] };
        this.directors = Array.isArray(body.directors) ? body.directors : [];
      }
      if (workRes?.ok) {
        const body = await workRes.json().catch(() => ({})) as { workers?: WorkerOption[] };
        this.workers = Array.isArray(body.workers) ? body.workers : [];
      }
      this.profileAudit = [];
      if (auditRes?.ok) {
        const body = await auditRes.json().catch(() => ({})) as { audit?: SpecialistProfileAuditEntry[] };
        this.profileAudit = Array.isArray(body.audit) ? body.audit : [];
      }
      this.catalogProjects = catalog;
      this.integrationEnabled = catalog.length > 0;
      this.renderState();
      this.initialized = true;
    } catch {
      setText(this.status, tr('Não foi possível falar com a API local do FX.'));
    } finally {
      this.loading = false;
    }
  }

  private async loadProjectCatalog(): Promise<CatalogProjectOption[]> {
    const projects: CatalogProjectOption[] = [];
    const limit = 200;
    for (let offset = 0; ; offset += limit) {
      const response = await fetch(`/api/project-catalog?limit=${limit}&offset=${offset}`, { cache: 'no-store' });
      if (!response.ok) return [];
      const page = await response.json() as { enabled?: boolean; projects?: CatalogProjectOption[]; total?: number };
      if (page.enabled !== true || !Array.isArray(page.projects)) return [];
      projects.push(...page.projects);
      if (page.projects.length < limit || projects.length >= (page.total ?? projects.length)) break;
    }
    return projects;
  }

  private renderState(): void {
    if (!this.enabled) {
      setText(this.status, tr('Especialistas desligados (FX_SPECIALISTS_ENABLED=0).'));
      this.form.hidden = true;
      this.profileManager.hidden = true;
      this.list.replaceChildren();
      return;
    }
    this.form.hidden = false;
    this.profileManager.hidden = false;
    setText(this.status, this.profiles.some((p) => p.enabled)
      ? tr('Escolha um especialista e um projeto para conversar.')
      : tr('Nenhum especialista habilitado. Abra Gerenciar especialistas para configurar.'));
    this.renderSelectors();
    this.renderProfileManager();
    this.renderInvocations();
  }

  private renderProfileManager(): void {
    if (!this.enabled) {
      this.profileManager.hidden = true;
      return;
    }
    this.profileManager.hidden = false;
    this.renderProfileRows();
    this.renderProfileAudit();
    this.syncProfileFormControls();
    setText(this.profileFormStatus, this.profileMessage || tr('Gerencie os perfis operacionais acima; a convocação usa somente perfis habilitados.'));
    this.profileFormWrap.hidden = !this.profileFormOpen;
  }

  private renderProfileAudit(): void {
    const recent = this.profileAudit.slice(-5).reverse();
    if (!recent.length) {
      this.profileAuditList.replaceChildren();
      return;
    }
    this.profileAuditList.replaceChildren(
      h('small', { class: 'ui-share__project', text: tr('Auditoria recente de perfis:') }),
      ...recent.map((entry) => h('small', { class: 'ui-share__project', attrs: { 'data-audit-entry': entry.id },
        text: `${new Date(entry.at).toLocaleString()} · ${entry.actor} · ${entry.summary}${entry.confirmedSensitive ? ` · ${tr('confirmação explícita')}` : ''}` })),
    );
  }

  private renderProfileRows(): void {
    if (!this.profiles.length) {
      this.profileList.replaceChildren(h('p', { class: 'ui-share__empty', text: tr('Nenhum perfil cadastrado ainda. Use "Novo perfil" ou uma sugestão.') }));
      return;
    }
    this.profileList.replaceChildren(...this.profiles.map((profile) => {
      const enabled = profile.enabled;
      const pcs = profile.allowedPcs.map((pc) => this.pcLabel(pc)).join(', ');
      const projects = profile.allowedProjects.join(' | ');
      const cost = profile.costPolicy === 'paid-approval'
        ? tr('Pagos somente com aprovação explícita')
        : profile.costPolicy === 'codex-plan' ? tr('Codex por assinatura') : tr('Somente gratuitos (padrão)');
      const recommendation = profile.modelID
        ? modelPilotRecommendationText({ providerID: profile.providerID, modelID: profile.modelID })
        : '';
      const role = profile.role === 'investigacao' ? tr('Investigação') : profile.role === 'implementacao' ? tr('Programação') : tr('Revisão');
      return h('article', { class: 'ui-share__item', attrs: { 'data-profile-id': profile.id } },
        h('div', { class: 'ui-share__route' },
          h('strong', { text: profile.name }),
          h('span', { text: ` · ${role} · ${enabled ? tr('Habilitado') : tr('Desabilitado')}` }),
        ),
        h('small', { class: 'ui-share__project', text: `${profile.modelID || tr('modelo manual pendente')}${profile.providerID ? ` · ${profile.providerID}` : ''} · ${cost}${recommendation ? ` · ${recommendation}` : ''}` }),
        h('small', { class: 'ui-share__project', text: `${tr('Computador')}: ${pcs || '-'} · ${tr('Projeto')}: ${projects || '-'} · ${tr('Modo')}: ${profile.mode} · ${tr('Limites')}: ${profile.maxRounds} rodada(s) / ${profile.maxParallel} paralela(s) / ${Math.round(profile.timeoutMs / 1000)}s` }),
        profile.description ? h('small', { class: 'ui-share__project', text: profile.description }) : null,
        h('div', { class: 'ui-directors__actions' },
          h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Editar'), attrs: { 'data-action': 'edit-profile' }, on: { click: () => this.openProfileEditor(profile) } }),
          h('button', { class: 'ui-directors__primary', type: 'button', text: enabled ? tr('Desabilitar') : tr('Habilitar'), attrs: { 'data-action': enabled ? 'disable-profile' : 'enable-profile' }, on: { click: () => void this.toggleProfile(profile) } }),
          h('button', { class: 'ui-directors__danger', type: 'button', text: tr('Remover'), attrs: { 'data-action': 'delete-profile' }, on: { click: () => void this.removeProfile(profile) } }),
        ),
      );
    }));
  }

  private syncProfileCatalogOptions(): void {
    const previous = this.profileCatalogSelect.value;
    this.profileCatalogSelect.replaceChildren(new Option(tr('Selecionar projeto/local autorizado do catálogo…'), ''));
    for (const { project, location } of specialistCatalogTargets(this.catalogProjects)) {
      this.profileCatalogSelect.append(new Option(`${project.name} — ${this.pcLabel(location.computerId)} — ${location.path}`, `${location.computerId}\n${location.path}`));
    }
    if (previous && [...this.profileCatalogSelect.options].some((option) => option.value === previous)) this.profileCatalogSelect.value = previous;
  }

  private syncProfileFormControls(): void {
    this.syncProfileCatalogOptions();
    const role = this.profileRoleSelect.value;
    this.profileModeSelect.disabled = role !== 'implementacao';
    if (role !== 'implementacao') this.profileModeSelect.value = 'plan';
    const engine = this.profileEngineSelect.value;
    this.profileProviderInput.disabled = engine === 'codex';
    for (const option of [...this.profileCostSelect.options]) {
      option.disabled = engine === 'codex' ? option.value !== 'codex-plan' : option.value === 'codex-plan';
    }
    if (engine === 'codex') this.profileCostSelect.value = 'codex-plan';
    else if (this.profileCostSelect.value === 'codex-plan') this.profileCostSelect.value = 'free-only';
  }

  private syncProfileModelChoice(): void {
    const matches = this.profileModels.filter((model) => model.id === this.profileModelInput.value);
    const selected = matches.find((model) => model.providerID === this.profileProviderInput.value) ?? (matches.length === 1 ? matches[0] : undefined);
    if (!selected) return;
    if (selected.providerID) this.profileProviderInput.value = selected.providerID;
    this.profileEffortList.replaceChildren(...(selected.efforts ?? []).map((value) => new Option(value, value)));
    if (this.profileEffortInput.value === 'default' || !(selected.efforts ?? []).includes(this.profileEffortInput.value)) {
      this.profileEffortInput.value = resolveModelEffort({ efforts: selected.efforts ?? [], ...(selected.defaultEffort ? { defaultEffort: selected.defaultEffort } : {}) }) || 'default';
    }
  }

  private renderProfileModelOptions(): void {
    const policy = this.profileCostSelect.value as SpecialistProfile['costPolicy'];
    this.profileModelList.replaceChildren(...this.profileModels
      .filter((model) => !model.price || specialistCatalogModelAllowed(model.price, policy))
      .map((model) => {
        const option = new Option(model.id, model.id);
        if (model.providerID) option.label = `${model.providerID} · ${model.id}`;
        return option;
      }));
  }

  private async loadProfileModels(): Promise<void> {
    const request = ++this.profileCatalogRequest;
    const pc = this.profileCatalogPc.value || 'local';
    const engine = this.profileEngineSelect.value;
    this.profileModels = [];
    this.profileModelList.replaceChildren();
    this.profileEffortList.replaceChildren();
    const directory = this.profileProjectsInput.value.split(/\r?\n/).map((path) => path.trim()).find(Boolean);
    const endpoint = engine === 'codex'
      ? pc === 'local' ? '/api/codex/models' : `/api/fx-workers/${encodeURIComponent(pc)}/codex-models`
      : directory ? pc === 'local' ? `/api/opencode/models?directory=${encodeURIComponent(directory)}` : `/api/fx-workers/${encodeURIComponent(pc)}/models` : '';
    if (!endpoint) return;
    try {
      const remote = pc !== 'local';
      const res = await fetch(endpoint, remote ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(engine === 'codex' ? {} : { directory }) } : { cache: 'no-store' });
      const data = await res.json() as { models?: unknown[] };
      if (!res.ok) throw new Error('catalog');
      if (request !== this.profileCatalogRequest) return;
      this.profileModels = engine === 'codex'
        ? normalizeCodexModels(data.models ?? [])
        : normalizeOpenCodeModels(data.models ?? []).map((model) => ({ id: model.id, providerID: model.providerID, efforts: model.variants ?? [], price: model.price }));
      this.renderProfileModelOptions();
      if (!this.editingProfileId && engine === 'codex' && !this.profileModelInput.value && this.profileModels[0]) {
        this.profileModelInput.value = this.profileModels[0].id;
      }
      this.syncProfileModelChoice();
    } catch {
      if (request === this.profileCatalogRequest) setText(this.profileFormStatus, tr('Catálogo indisponível'));
    }
  }

  private writeProfileForm(state: SpecialistProfileFormState): void {
    const normalized = normalizeSpecialistProfileFormForRole(state);
    this.profileNameInput.value = normalized.name;
    this.profileRoleSelect.value = normalized.role;
    this.profileDescriptionInput.value = normalized.description;
    this.profileCharterInput.value = normalized.charter;
    this.profileEnabledCheck.checked = normalized.enabled;
    this.profileEngineSelect.value = normalized.engine;
    this.profileProviderInput.value = normalized.providerID;
    this.profileModelInput.value = normalized.modelID;
    this.profileEffortInput.value = normalized.effort;
    this.profileModeSelect.value = normalized.mode;
    this.profileCostSelect.value = normalized.costPolicy;
    this.profileProjectsInput.value = normalized.allowedProjectsText;
    this.profileMaxRoundsInput.value = String(normalized.maxRounds);
    this.profileMaxParallelInput.value = String(normalized.maxParallel);
    this.profileTimeoutInput.value = String(normalized.timeoutSec);
    this.profileMaxCostInput.value = normalized.maxCostUsd;
    this.profileTokensInInput.value = normalized.maxTokensIn;
    this.profileTokensOutInput.value = normalized.maxTokensOut;
    this.profileReuseInput.value = normalized.reuseWindowSec;
    this.profileEphemeralCheck.checked = normalized.ephemeral;
    const pcs = [...new Set(['local', ...this.workers.map((worker) => worker.id), ...normalized.allowedPcs])];
    const previousCatalogPc = this.profileCatalogPc.value;
    this.profileCatalogPc.replaceChildren(...pcs.map((pc) => new Option(this.pcLabel(pc), pc)));
    this.profileCatalogPc.value = pcs.includes(previousCatalogPc) ? previousCatalogPc : normalized.allowedPcs[0] ?? 'local';
    this.profilePcValues = pcs;
    this.profilePcInputs = pcs.map((pc) => {
      const input = h('input', { type: 'checkbox' }) as HTMLInputElement;
      input.checked = normalized.allowedPcs.includes(pc);
      input.setAttribute('data-pc', pc);
      return input;
    });
    this.profilePcWrap.replaceChildren(...pcs.map((pc, index) => h('label', { class: 'ui-directors__check' }, this.profilePcInputs[index],
      h('span', { text: this.pcLabel(pc) }))));
    this.profileSensitiveCheck.checked = false;
    this.profileSensitiveList.replaceChildren(h('small', { text: tr('Alterações de modelo, política de custo ou escopo em perfil habilitado exigem confirmação explícita.') }));
    this.profileSensitiveRow.hidden = this.editingProfileOriginal?.enabled !== true;
    this.syncProfileFormControls();
    setText(this.profileFormStatus, this.profileMessage || tr('Gerencie os perfis operacionais acima; a convocação usa somente perfis habilitados.'));
    this.profileFormWrap.hidden = !this.profileFormOpen;
  }

  private readProfileForm(): SpecialistProfileFormState {
    const allowedPcs = this.profilePcValues.filter((_, index) => this.profilePcInputs[index]?.checked === true);
    return {
      ...(this.editingProfileId ? { id: this.editingProfileId } : {}),
      name: this.profileNameInput.value,
      role: this.profileRoleSelect.value as SpecialistProfile['role'],
      description: this.profileDescriptionInput.value,
      charter: this.profileCharterInput.value,
      enabled: this.profileEnabledCheck.checked,
      allowedPcs,
      allowedProjectsText: this.profileProjectsInput.value,
      engine: this.profileEngineSelect.value as SpecialistProfile['engine'],
      providerID: this.profileProviderInput.value,
      modelID: this.profileModelInput.value,
      effort: this.profileEffortInput.value,
      mode: this.profileModeSelect.value === 'build' ? 'build' : 'plan',
      costPolicy: this.profileCostSelect.value as SpecialistProfile['costPolicy'],
      maxRounds: Number(this.profileMaxRoundsInput.value),
      maxParallel: Number(this.profileMaxParallelInput.value),
      timeoutSec: Number(this.profileTimeoutInput.value),
      maxCostUsd: this.profileMaxCostInput.value,
      maxTokensIn: this.profileTokensInInput.value,
      maxTokensOut: this.profileTokensOutInput.value,
      ephemeral: this.profileEphemeralCheck.checked,
      reuseWindowSec: this.profileReuseInput.value,
    };
  }

  private onProfileFormControlChange(): void {
    this.writeProfileForm(normalizeSpecialistProfileFormForRole(this.readProfileForm()));
  }

  private openProfileEditor(profile?: SpecialistProfile): void {
    this.editingProfileId = profile?.id ?? null;
    this.editingProfileOriginal = profile ? structuredClone(profile) : null;
    this.profileFormOpen = true;
    this.profileMessage = profile
      ? tr('Editando perfil {0}.', [profile.name])
      : tr('Novo perfil: revise e salve; perfis nascem desabilitados até você habilitar.');
    this.writeProfileForm(profile ? specialistProfileFormFromProfile(profile) : emptySpecialistProfileForm());
    if (profile?.allowedPcs[0]) this.profileCatalogPc.value = profile.allowedPcs[0];
    void this.loadProfileModels();
    this.syncProfileFormControls();
    this.profileFormWrap.hidden = false;
    this.profileFormWrap.scrollIntoView?.({ block: 'nearest' });
  }

  private closeProfileEditor(): void {
    this.editingProfileId = null;
    this.editingProfileOriginal = null;
    this.profileFormOpen = false;
    this.profileMessage = '';
    this.writeProfileForm(emptySpecialistProfileForm());
    this.renderProfileManager();
  }

  private applyProfileTemplate(key: SpecialistProfileTemplateKey): void {
    // Sugestões criam perfis desabilitados; o operador escolhe os locais do catálogo.
    this.editingProfileId = null;
    this.editingProfileOriginal = null;
    this.profileFormOpen = true;
    this.profileActorInput.value = 'operador-local';
    const state = newProfileFormFromTemplate(key);
    this.writeProfileForm(state);
    void this.loadProfileModels();
    this.profileMessage = key === 'revisao'
      ? tr('Revisão: selecione manualmente um modelo gratuito confirmado antes de salvar.')
      : `${tr('Sugestão aplicada em novo perfil desabilitado (sem herdar dados do perfil anterior).')} ${state.modelID ? modelPilotRecommendationReasonText({ providerID: state.providerID, modelID: state.modelID }) : pilotRecommendationNotice()}`;
    if (!location) this.profileMessage += ` ${tr('Projeto/local Portal Gestor no NOTEBOOK não está disponível no catálogo piloto; preencha o escopo manualmente.')}`;
    setText(this.profileFormStatus, this.profileMessage);
    this.profileFormWrap.hidden = false;
  }

  private addProfileCatalogProject(): void {
    const value = this.profileCatalogSelect.value;
    if (!value) return;
    const [pc, ...rest] = value.split('\n');
    const path = rest.join('\n');
    if (!pc || !path) return;
    const state = this.readProfileForm();
    const projects = state.allowedProjectsText.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
    if (!projects.some((item) => item.replace(/\\/g, '/').toLowerCase() === path.replace(/\\/g, '/').toLowerCase())) projects.push(path);
    this.writeProfileForm({
      ...state,
      allowedPcs: state.allowedPcs.includes(pc) ? state.allowedPcs : [...state.allowedPcs, pc],
      allowedProjectsText: projects.join('\n'),
    });
    this.profileCatalogPc.value = pc;
    void this.loadProfileModels();
    this.profileCatalogSelect.value = '';
    this.profileMessage = tr('Projeto/local autorizado adicionado ao perfil.');
    setText(this.profileFormStatus, this.profileMessage);
  }

  private showSensitiveChanges(changes: SensitiveProfileChange[]): void {
    this.profileSensitiveRow.hidden = false;
    this.profileSensitiveList.replaceChildren(...changes.map((change) => h('small', { class: 'ui-share__project', attrs: { 'data-sensitive-field': change.field },
      text: `${change.label}: ${change.from || '—'} → ${change.to || '—'}` })));
  }

  private async saveProfile(): Promise<void> {
    const rawState = this.readProfileForm();
    const state = normalizeSpecialistProfileFormForRole(rawState);
    const errors = validateSpecialistProfileForm(state);
    if (errors.length) {
      this.profileMessage = errors.join(' ');
      setText(this.profileFormStatus, this.profileMessage);
      return;
    }
    const original = this.editingProfileOriginal;
    const editing = this.editingProfileId;
    const sensitive = editing && original?.enabled ? sensitiveProfileChanges(original, rawState) : [];
    if (sensitive.length) {
      this.showSensitiveChanges(sensitive);
      if (!this.profileSensitiveCheck.checked) {
        this.profileMessage = tr('Confirme explicitamente as alterações sensíveis (modelo, política de custo ou escopo) antes de salvar este perfil habilitado.');
        setText(this.profileFormStatus, this.profileMessage);
        return;
      }
    }
    const payload = buildSpecialistProfilePayload(state);
    const actor = this.profileActorInput.value.trim() || 'operador-local';
    setText(this.profileFormStatus, tr('Salvando perfil...'));
    try {
      const res = await fetch(editing ? `/api/specialists/profiles/${encodeURIComponent(editing)}` : '/api/specialists/profiles', {
        method: editing ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, actor, ...(sensitive.length ? { confirmSensitive: true } : {}) }),
      });
      const body = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      this.editingProfileId = null;
      this.editingProfileOriginal = null;
      this.profileFormOpen = false;
      this.profileMessage = tr('Perfil salvo.');
      this.profileSensitiveRow.hidden = true;
      this.writeProfileForm(emptySpecialistProfileForm());
      await this.refresh(false);
      this.ctx.announce(tr('Perfil salvo.'));
    } catch (error) {
      this.profileMessage = error instanceof Error ? error.message : tr('Não foi possível salvar o perfil.');
      setText(this.profileFormStatus, this.profileMessage);
    }
  }

  private async toggleProfile(profile: SpecialistProfile): Promise<void> {
    try {
      const actor = this.profileActorInput.value.trim() || 'operador-local';
      const res = await fetch(`/api/specialists/profiles/${encodeURIComponent(profile.id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: !profile.enabled, actor }),
      });
      const body = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      this.profileMessage = profile.enabled ? tr('Perfil desabilitado.') : tr('Perfil habilitado.');
      await this.refresh(false);
      this.ctx.announce(this.profileMessage);
    } catch (error) {
      this.profileMessage = error instanceof Error ? error.message : tr('Não foi possível atualizar o perfil.');
      setText(this.profileFormStatus, this.profileMessage);
    }
  }

  private async removeProfile(profile: SpecialistProfile): Promise<void> {
    if (!window.confirm(tr('Remover o perfil {0}?', [profile.name]))) return;
    try {
      const actor = this.profileActorInput.value.trim() || 'operador-local';
      const res = await fetch(`/api/specialists/profiles/${encodeURIComponent(profile.id)}?actor=${encodeURIComponent(actor)}`, { method: 'DELETE' });
      const body = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      this.profileMessage = tr('Perfil removido.');
      if (this.editingProfileId === profile.id) this.closeProfileEditor();
      await this.refresh(false);
    } catch (error) {
      this.profileMessage = error instanceof Error ? error.message : tr('Não foi possível remover o perfil.');
      setText(this.profileFormStatus, this.profileMessage);
    }
  }

  private renderSelectors(): void {
    const directorValue = this.directorSelect.value;
    this.directorSelect.replaceChildren(...(this.directors.length ? this.directors : []).map((director) => new Option(`${director.name}${director.pcName ? ` — ${director.pcName}` : ''}`, director.id)));
    if (directorValue && this.directors.some((item) => item.id === directorValue)) this.directorSelect.value = directorValue;
    else if (this.directorSelect.options.length && !this.directorSelect.value) this.directorSelect.selectedIndex = 0;

    const profileValue = this.profileSelect.value;
    const usable = this.profiles.filter((profile) => profile.enabled);
    this.profileSelect.replaceChildren(...usable.map((profile) => {
      const reason = modelPilotRecommendationReasonText({ providerID: profile.providerID, modelID: profile.modelID });
      const option = new Option(`${profile.name} · ${roleLabel(profile.role)}`, profile.id);
      if (reason) option.title = `${profile.name} · ${tr('Justificativa')}: ${reason}`;
      return option;
    }));
    if (profileValue && usable.some((item) => item.id === profileValue)) this.profileSelect.value = profileValue;
    else if (usable.length && !this.profileSelect.value) this.profileSelect.selectedIndex = 0;
    this.syncProfile();
  }

  private syncInvocationCatalog(profile?: SpecialistProfile): void {
    const previous = this.catalogSelect.value;
    const targets = profile ? specialistCatalogTargets(this.catalogProjects).filter((target) =>
      specialistTargetAllowed(target, profile, this.pcLabel(target.location.computerId))) : [];
    this.catalogRow.hidden = !this.integrationEnabled;
    const options = targets.map(({ project, location, key }) =>
      new Option(`${project.name} · ${this.pcLabel(location.computerId)}`, key));
    this.catalogSelect.replaceChildren(new Option(tr('Selecionar projeto do catálogo…'), ''), ...options);
    if (targets.some((target) => target.key === previous)) this.catalogSelect.value = previous;
    else if (targets.length) {
      const current = targets.find((target) => target.location.path === this.projectInput.value);
      this.catalogSelect.value = (current ?? targets[0]).key;
    }
  }

  private selectedProfile(): SpecialistProfile | undefined {
    return this.profiles.find((profile) => profile.id === this.profileSelect.value);
  }

  private pcLabel(id: string): string {
    if (id === 'local') return 'NOTEBOOK';
    return this.workers.find((worker) => worker.id === id)?.name || id;
  }

  private syncProfile(): void {
    const profile = this.selectedProfile();
    const previousTarget = this.catalogSelect.value;
    this.syncInvocationCatalog(profile);
    if (!profile) {
      this.pcSelect.replaceChildren();
      this.projectInput.value = '';
      this.recommendationHint.textContent = pilotRecommendationNotice();
      setText(this.accessNotice, '');
      setText(this.roleWarning, '');
      this.roleWarning.hidden = true;
      this.syncSubmit();
      return;
    }
    setText(this.accessNotice, specialistRoleScopeText(profile.role));
    this.syncRoleWarning();
    const fn = pilotFunctionForSpecialistRole(profile.role);
    const fnLabel = fn === 'programacao' ? tr('Programação') : fn === 'investigacao' ? tr('investigação') : fn === 'revisao' ? tr('revisão') : '';
    const modelRecommendation = modelPilotRecommendationText({ providerID: profile.providerID, modelID: profile.modelID });
    const modelReason = modelPilotRecommendationReasonText({ providerID: profile.providerID, modelID: profile.modelID });
    const functionReason = fn ? pilotRecommendationReason(fn) : '';
    setText(this.recommendationHint, `${pilotRecommendationNotice()} ${tr('Modelo do perfil: {0}', [profile.modelID])}${fn ? ` · ${fnLabel}` : ''}${modelRecommendation ? ` · ${modelRecommendation}` : ''}${functionReason ? ` · ${tr('Justificativa')}: ${functionReason}` : (modelReason ? ` · ${tr('Justificativa')}: ${modelReason}` : '')}.`);
    const pcValue = this.pcSelect.value;
    this.pcSelect.replaceChildren(...profile.allowedPcs.map((pc) => new Option(this.pcLabel(pc), pc)));
    if (pcValue && [...this.pcSelect.options].some((opt) => opt.value === pcValue)) this.pcSelect.value = pcValue;
    else if (this.pcSelect.options.length) this.pcSelect.selectedIndex = 0;
    if (!this.projectInput.value.trim() && profile.allowedProjects.length) this.projectInput.value = profile.allowedProjects[0];
    if (this.catalogSelect.value) this.syncCatalogProject(this.catalogSelect.value !== previousTarget);
    this.syncSubmit();
  }

  private syncCatalogProject(updateDirector = true): void {
    const target = specialistCatalogTargets(this.catalogProjects).find((item) => item.key === this.catalogSelect.value);
    if (!target) return;
    const chosen = target.location;
    const pc = [...this.pcSelect.options].find((option) => option.value.toLowerCase() === chosen.computerId.toLowerCase()
      || option.value.toLowerCase() === this.pcLabel(chosen.computerId).toLowerCase());
    if (pc) this.pcSelect.value = pc.value;
    this.projectInput.value = chosen.path;
    const directorId = target.project.responsibleDirectorId || chosen.computerId;
    if (updateDirector && [...this.directorSelect.options].some((option) => option.value === directorId)) this.directorSelect.value = directorId;
    this.syncSubmit();
  }

  private syncRoleWarning(): void {
    const profile = this.selectedProfile();
    const warning = profile ? specialistObjectiveWarning(profile.role, this.objectiveInput.value) : '';
    setText(this.roleWarning, warning);
    this.roleWarning.hidden = !warning;
  }

  private syncSubmit(): void {
    const profile = this.selectedProfile();
    const path = this.projectInput.value.trim().replace(/\\/g, '/').toLowerCase();
    const catalogPath = specialistCatalogTargets(this.catalogProjects).some((target) => target.location.path.replace(/\\/g, '/').toLowerCase() === path);
    this.submit.disabled = !profile || !this.directorSelect.value || !this.pcSelect.value
      || !this.projectInput.value.trim() || !this.objectiveInput.value.trim() || (catalogPath && !this.catalogSelect.value);
  }

  private async invoke(): Promise<void> {
    const profile = this.selectedProfile();
    if (!profile) return;
    const target = specialistCatalogTargets(this.catalogProjects).find((item) => item.key === this.catalogSelect.value);
    this.submit.disabled = true;
    setText(this.status, tr('Convocando especialista...'));
    try {
      const res = await fetch('/api/specialists/invocations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          directorId: this.directorSelect.value,
          profileId: profile.id,
          ...(target ? { projectId: target.project.id, locationId: target.location.id } : {}),
          pc: this.pcSelect.value,
          project: this.projectInput.value.trim(),
          objective: specialistFollowUpObjective(this.objectiveInput.value, this.continuation),
          requestText: this.objectiveInput.value.trim(),
          ...(profile.engine === 'opencode' && profile.costPolicy === 'paid-approval' ? { paidApproved: true, approvedBy: 'ceo' } : {}),
        }),
      });
      const body = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      this.objectiveInput.value = '';
      this.clearContinuation();
      this.ctx.announce(tr('Especialista {0} convocado.', [profile.name]));
      await this.refresh(false);
    } catch (error) {
      setText(this.status, error instanceof Error ? error.message : tr('Não foi possível convocar o especialista.'));
    } finally {
      this.syncSubmit();
    }
  }

  private renderInvocations(): void {
    const signature = JSON.stringify([this.invocations, this.profiles.map((p) => [p.id, p.enabled])]);
    if (signature === this.historySignature) return;
    this.historySignature = signature;
    const expanded = new Set([...this.list.querySelectorAll<HTMLDetailsElement>('details[open][data-id]')].map((el) => el.dataset.id));
    if (!this.invocations.length) {
      this.list.replaceChildren(h('p', { class: 'ui-share__empty', text: tr('Nenhuma conversa registrada ainda.') }));
      return;
    }
    const recent = [...this.invocations].sort((a, b) => b.createdAt - a.createdAt);
    this.list.replaceChildren(...recent.slice(0, 50).map((invocation) => {
      const details = h('details', { class: 'ui-model-guidance', attrs: { 'data-id': invocation.id } },
        h('summary', { text: tr('Detalhes da execução') }), this.row(invocation));
      details.open = expanded.has(invocation.id);
      const active = invocation.executionPending || ['proposed', 'authorized', 'starting', 'working', 'cancelling'].includes(invocation.status);
      const canContinue = !active && this.profiles.some((p) => p.id === invocation.profileId && p.enabled);
      const request = invocation.requestText || invocation.objective;
      const answer = invocation.result || invocation.summary;
      const running = ['starting', 'working', 'cancelling'].includes(invocation.status);
      const requestBlock = h('div', { class: 'ui-specialists__message ui-specialists__message--user' },
        h('small', { text: tr('Você') }),
        request.length > 600
          ? h('details', {}, h('summary', { text: request.slice(0, 180) + '…' }), h('p', { text: request }))
          : h('p', { text: request }));
      const answerBlock = answer ? h('div', { class: 'ui-specialists__message ui-specialists__message--assistant' },
        h('small', { text: invocation.profileName }), renderMarkdown(answer)) : null;
      return h('article', { class: 'ui-specialists__turn' },
        h('div', { class: 'ui-specialists__turn-head' },
          h('strong', { text: invocation.profileName }),
          h('span', { class: `ui-specialists__state${running ? ' is-running' : ''}`, attrs: { role: 'status' }, text: statusLabel(invocation.status) })),
        h('small', { class: 'ui-specialists__context', text: invocation.projectName || invocation.pcName || invocation.pc }),
        requestBlock,
        answerBlock,
        active && !answer ? h('p', { class: 'ui-specialists__progress', text: statusLabel(invocation.status) + '…' }) : null,
        invocation.error ? h('p', { class: 'ui-specialists__error', text: invocation.error }) : null,
        ...(canContinue ? [h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Continuar conversa'), on: { click: () => this.startContinuation(invocation) } })] : []),
        ...(active ? [h('button', { class: 'ui-directors__danger', type: 'button', text: tr('Cancelar'), on: { click: () => void this.action(invocation.id, 'cancel') } })] : []),
        details);
    }));
  }

  private clearContinuation(): void {
    this.continuation = undefined;
    this.continuationNotice.hidden = true;
    this.continuationNotice.replaceChildren();
  }

  private startContinuation(invocation: SpecialistInvocation): void {
    const profile = this.profiles.find((p) => p.id === invocation.profileId && p.enabled);
    if (!profile) return;
    this.profileSelect.value = profile.id;
    this.clearContinuation();
    this.syncProfile();
    if (invocation.projectId && invocation.locationId) {
      const key = `${invocation.projectId}:${invocation.locationId}`;
      if (![...this.catalogSelect.options].some((option) => option.value === key)) {
        setText(this.status, tr('Projeto indisponível para este perfil.'));
        return;
      }
      this.catalogSelect.value = key;
      this.syncCatalogProject();
    } else {
      if (![...this.pcSelect.options].some((option) => option.value === invocation.pc)
        || !profile.allowedProjects.includes(invocation.project)) {
        setText(this.status, tr('Projeto indisponível para este perfil.'));
        return;
      }
      this.pcSelect.value = invocation.pc;
      this.projectInput.value = invocation.project;
      this.catalogSelect.value = '';
    }
    if ([...this.directorSelect.options].some((option) => option.value === invocation.directorId)) this.directorSelect.value = invocation.directorId;
    this.continuation = invocation;
    this.continuationNotice.replaceChildren(
      h('span', { text: tr('Continuando com {0}', [invocation.profileName]) }),
      h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Cancelar'), on: { click: () => this.clearContinuation() } }),
    );
    this.continuationNotice.hidden = false;
    this.syncSubmit();
    this.objectiveInput.focus();
    this.form.scrollIntoView({ block: 'nearest' });
  }

  private renderProposals(): void {
    this.proposalList.replaceChildren(...this.proposals.map((proposal) => h('div', { class: 'ui-meetings__note' },
      h('strong', { text: `${proposal.name} · ${roleLabel(proposal.role)}` }),
      h('p', { text: proposal.objective }),
      ...(proposal.context ? [h('p', { text: proposal.context })] : []),
      h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Remover'), on: { click: () => {
        void fetch(`/api/specialists/proposals/${encodeURIComponent(proposal.id)}`, { method: 'DELETE' })
          .then(() => this.refresh(false)).catch(() => undefined);
      } } }),
    )));
  }

  private row(invocation: SpecialistInvocation): HTMLElement {
    const active = invocation.executionPending === true || ['proposed', 'authorized', 'starting', 'working', 'cancelling'].includes(invocation.status);
    const actions: HTMLElement[] = [];
    if (active) {
      actions.push(h('button', { class: 'ui-directors__danger', type: 'button', text: tr('Cancelar'), on: { click: () => void this.action(invocation.id, 'cancel') } }));
    } else if (!invocation.closedAt) {
      actions.push(h('button', { class: 'ui-directors__ghost', type: 'button', text: tr('Encerrar'), on: { click: () => void this.action(invocation.id, 'close') } }));
    }
    const lines = (label: string, items?: string[]) => items && items.length
      ? h('p', { class: 'ui-share__message' }, h('strong', { text: `${label}: ` }), items.join(' · '))
      : null;
    return h('article', { class: `ui-share__item${invocation.closedAt ? ' is-received' : ''}` },
      h('div', { class: 'ui-share__route' },
        h('strong', { text: invocation.profileName }),
        h('span', { text: ` · ${roleLabel(invocation.role)} · ${statusLabel(invocation.status)}` }),
      ),
      h('small', { class: 'ui-share__project', text: `${invocation.pcName || invocation.pc} · ${invocation.project}` }),
      h('small', { class: 'ui-share__project', text: invocation.projectId
        ? `${tr('Fluxo')}: ${tr('Catálogo')} · ${tr('Catálogo')}: ${invocation.projectName || invocation.project} (${invocation.projectId})${invocation.locationId ? ` · ${tr('Local autorizado')}: ${invocation.locationId}` : ''}`
        : `${tr('Fluxo')}: ${tr('Fluxo legado')}` }),
      h('small', { class: 'ui-share__project', text: `${invocation.modelID} · ${costLabel(invocation)}` }),
      invocation.summary ? h('p', { class: 'ui-share__message', text: `${tr('Resumo')}: ${invocation.summary}` }) : null,
      invocation.result && invocation.result !== invocation.summary
        ? h('p', { class: 'ui-share__message ui-specialists__answer', text: invocation.result }) : null,
      lines(tr('Entregas/arquivos'), invocation.deliveries),
      lines(tr('Evidências'), invocation.evidence),
      lines(tr('Riscos e pendências'), invocation.risks),
      invocation.nextStep ? h('p', { class: 'ui-share__message', text: `${tr('Próximo passo')}: ${invocation.nextStep}` }) : null,
      invocation.pendingReason ? h('p', { class: 'ui-share__message', text: `${tr('Pendência remota')}: ${invocation.pendingReason}` }) : null,
      invocation.cancelError ? h('p', { class: 'ui-share__message', text: `${tr('Cancelamento')}: ${invocation.cancelError}` }) : null,
      invocation.error ? h('p', { class: 'ui-share__message', text: `${tr('Erro')}: ${invocation.error}` }) : null,
      h('div', { class: 'ui-share__foot' }, h('time', { class: 'ui-share__time', text: new Date(invocation.createdAt).toLocaleString() }), ...actions),
    );
  }

  private async action(id: string, action: 'cancel' | 'close'): Promise<void> {
    try {
      const res = await fetch(`/api/specialists/invocations/${encodeURIComponent(id)}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const body = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      await this.refresh(false);
    } catch (error) {
      setText(this.status, error instanceof Error ? error.message : tr('Não foi possível atualizar a invocação.'));
    }
  }
}
