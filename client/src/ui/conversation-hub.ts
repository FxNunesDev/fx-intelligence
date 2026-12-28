import { PANEL_ICONS } from './panel-icons';
import { conversationTurns, readConversationTranscript } from './conversation-transcript';
// Chamador de Conversas: tela cheia sobre o escritório, com todos os agentes/tarefas dos PCs.
// A lista à esquerda agrupa por PC; a conversa selecionada abre à direita, com histórico e composer.
import type { AgentInfo, OutboxMessage } from '../../../shared/types';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setHidden, setText } from './dom';
import { getCodexPrefs, setCodexPrefs } from './codex-prefs';
import { getClaudePrefs, getLastClaudePrefs, setClaudePrefs } from './claude-prefs';
import { folderName, loadWorkerProjects, pcDisplayName, rememberWorkerProject } from './fx-projects';
import { commonConversationFolders, conversationProjectFolders, isTemporaryConversationFolder, normalizeConversationFolder, preferredConversationRoots, type ConversationFolderCandidate } from './conversation-project-folders';
import { currentDelegationFailure, currentDirectorFailure, currentDirectorProposal, directorDelegationSummary } from './director-display-state';
import { queuedDelegationLabel } from './director-delegation-view';
import { localAgentTask, pcVisual, resolveProjectLabel, workerAgentName, workerAgentTask } from './agent-identity';
import { cancelDirectorDelegation, confirmDirectorDelegation, directorModelEditor, openDirectorPanel, sendDirectorMessage, retryDirectorMessage } from './director-chat';
import { directorExecutionModeControl } from './director-execution-mode';
import { directorSystemMessage } from './director-system-message';
import { FinishChime } from './finish-chime';
import { localAgentBackgroundRunning, workerTaskBackgroundRunning } from './background-activity';
import { isArchivedAgent, loadArchivedSessions, markSessionArchived } from './archived';
import { loadOpenProjects, projectKey, type OfficeProject } from './office-projects';
import { formatUSD } from './format';
import { renderMarkdown } from './markdown';
import { plainPreviewText } from './plain-preview';
import { tr } from '../../../shared/i18n';
import { friendlyModelLabel, normalizeCodexModels, normalizeOpenCodeModels, realCodexModelId, resolveCodexSelection, resolveModelEffort } from '../../../shared/model-normalize';
import { claimFreeFallback, FreeFallbackAttempts, pickDiverseFreeFallback, pickFreeFallback, pickPaidDeepSeek } from '../../../shared/model-fallback';
import { ConversationSpendAuthorizations } from '../../../shared/model-spend-authorization';
import { FreeModelRestorations, spendAuthorizationControl } from './spend-authorization-control';
import { diagnoseProviderError } from '../../../shared/provider-errors';
import { repairUtf8Mojibake } from '../../../shared/text-encoding';
import { explicitProjectChild } from '../../../shared/project-resume-path';
import { FX_WORKER_CLAUDE_MIN_VERSION } from '../../../shared/fx-worker';
import { reportedApprovalFailure } from '../../../shared/director-handoff';
import { filterModels, findModelOption, groupModelsByPrice, isModelAvailable, modelDisplayLabel, priceStateOf, providerFilterOptions, unavailableModelLabel } from './model-filter';

interface FxWorker { id: string; name: string; version?: string; status: string; opencode?: string; codex?: string; codexVersion?: string; claude?: string; claudeVersion?: string; desktop?: boolean; session?: number }
interface FxEvent { at: number; kind?: string; text: string; detail?: string }
interface PromptFile { uri: string; name?: string }
interface ModeToggle { current: 'plan' | 'build'; label: string; toggle: () => void }
interface ModelOption { id: string; providerID: string; name: string; cost?: { input?: number; output?: number }; free: boolean; price?: 'free' | 'paid' | 'unknown'; efforts?: string[] }
interface CodexModelOption { id: string; name: string; defaultEffort?: string; efforts: string[] }
interface FxProviderError { type: string; message: string; status?: number; retryAfterMs?: number; at?: number }
type ModelPolicy = 'auto' | 'paid' | 'free';
class PromptFailure extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}
interface FxTask {
  id: string; title: string; project: string; prompt: string; state: string; sessionId?: string; model?: string; provider?: string;
  free?: boolean; engine?: string; mode?: string; effort?: string; context?: string; updatedAt?: number; events: FxEvent[];
  agentName?: string; cost?: number; tokensIn?: number; tokensOut?: number; sessionCost?: number; sessionTokensIn?: number; sessionTokensOut?: number;
  error?: string; failureKind?: string; providerError?: FxProviderError; modelPolicy?: ModelPolicy;
  resume?: { at: number; attempts: number; mode: 'switch' | 'retry'; reason: string; prompt: string };
}
type FixedAgentRef = { kind: 'fx'; workerId: string; taskId: string; sessionId?: string }
  | { kind: 'local-opencode'; sessionId: string; agentId?: string };
interface FixedAgentView {
  id: string; name: string; pc: string; project: string; look?: 'f' | 'm';
  direct: FixedAgentRef;
  currentCost: number; currentTokensIn: number; currentTokensOut: number;
  totalCost: number; totalTokensIn: number; totalTokensOut: number;
  lastRenewal?: { at: number; oldRef: FixedAgentRef; newRef: FixedAgentRef; oldCost: number; oldTokensIn: number; oldTokensOut: number };
}
interface HubDelegation {
  id: string; targetKey?: string; targetKind?: string; targetName?: string; project?: string; projectName?: string;
  status: string; mode?: string; resumeAt?: number; createdAt?: number; startedAt?: number; finishedAt?: number; report?: string; summary?: string; auto?: boolean;
  instruction?: string; error?: string; waitingFor?: string;
  agentId?: string; sessionId?: string; threadId?: string; workerId?: string; taskId?: string; mirroredToTaskId?: string;
}
interface HubDirectorMessage {
  role: 'ceo' | 'director' | 'system' | 'agent';
  text: string;
  at?: number;
  kind?: string;
  author?: string;
  delegationId?: string;
}
interface HubDirector {
  id: string; pc?: string; pcName?: string; name: string; engine?: string; modelID?: string; providerID?: string; effort?: string;
  mode?: 'plan' | 'build'; autonomy?: string; economy?: boolean; updatedAt?: number; thread?: HubDirectorMessage[]; delegations?: HubDelegation[];
  ref?: { kind?: string; workerId?: string; taskId?: string; sessionId?: string; threadId?: string };
}
interface HubDirectorQueueItem {
  id: string; status: string; createdAt: number; recordedAt?: number; error?: string; dispatchStarted?: boolean;
}
interface TurnData { user: { text: string; at?: number }; steps: FxEvent[]; answers: Array<{ text: string; at: number }> }
/** O catálogo do OpenCode muda sem reiniciar o painel (ex.: lançamento DeepSeek 1214); o cache expira para refletir. */
const MODEL_CACHE_TTL_MS = 60_000;
type HubItem =
  | { key: string; kind: 'local'; agent: AgentInfo }
  | { key: string; kind: 'fx'; worker: FxWorker; task: FxTask }
  | { key: string; kind: 'director'; director: HubDirector };

/** O servidor já aplica a política e devolve o catálogo normalizado; o cliente preserva a ordem. */
function curateModels<T>(list: T[]): T[] {
  return list;
}

function decodeAnswer(raw: string): string {
  try {
    const bin = atob(raw);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch { return raw; }
}

/** Data e hora curtas no formato pedido: DD-MM-YY HH:MM:SS. */
function stamp(at: number): string {
  const d = new Date(at);
  const p = (value: number): string => String(value).padStart(2, '0');
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${String(d.getFullYear()).slice(-2)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

interface ActivityCounts { commands: number; edits: number; thoughts: number; reads: number }

function emptyCounts(): ActivityCounts {
  return { commands: 0, edits: 0, thoughts: 0, reads: 0 };
}

/** Soma uma ferramenta pelo nome no resumo de atividade do turno. */
function countTool(counts: ActivityCounts, name: string): void {
  const n = name.toLowerCase();
  if (/shell|bash|powershell|cmd|terminal|exec/.test(n)) counts.commands += 1;
  else if (/edit|write|patch|apply|replace|diff/.test(n)) counts.edits += 1;
  else if (/read|view|cat|open|head|tail/.test(n)) counts.reads += 1;
  else if (/think|reason|thought/.test(n)) counts.thoughts += 1;
}

function costOf(raw: unknown): { input?: number; output?: number } | undefined {
  const rows = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  if (!rows.length) return undefined;
  const inputs = rows.map((row) => (row as { input?: unknown }).input);
  const outputs = rows.map((row) => (row as { output?: unknown }).output);
  return {
    ...(inputs.every((v) => typeof v === 'number') ? { input: Math.max(...inputs as number[]) } : {}),
    ...(outputs.every((v) => typeof v === 'number') ? { output: Math.max(...outputs as number[]) } : {}),
  };
}

function stateLabel(state: string): string {
  if (state === 'starting') return tr('iniciando');
  if (state === 'working') return tr('trabalhando');
  if (state === 'waiting') return tr('aguardando');
  if (state === 'interrupted') return tr('interrompida');
  if (state === 'failed') return tr('falhou');
  if (state === 'idle') return tr('concluída');
  return state;
}

/** Texto único do modelo: nome, provedor e se o custo é zero. */
function modelLabel(model?: string, provider?: string, free?: boolean, effort?: string): string {
  if (!model) return tr('modelo não informado');
  const level = effort ? ` · ${effort}` : '';
  if (provider === 'codex' || model === 'codex') {
    const name = model === 'codex' ? tr('Padrão do Codex') : friendlyModelLabel(model);
    return `${name}${level} · ${tr('Codex')}`;
  }
  const providerText = provider && provider !== model ? ` · ${provider}` : '';
  const label = friendlyModelLabel(model);
  if (free === true) return `${label}${providerText}${level} · ${tr('gratuito (custo zero)')}`;
  if (free === false) return `${label}${providerText}${level} · ${tr('pago (API)')}`;
  return `${label}${providerText}${level} · ${tr('custo não informado')}`;
}

function modelTone(free?: boolean): string {
  return free === true ? 'is-free' : free === false ? 'is-paid' : 'is-unknown';
}


/** Converte uma imagem colada/arrastada em data URL compacta (abaixo de ~900 KB) para o prompt. */
async function imageAttachment(file: File): Promise<PromptFile | undefined> {
  if (!file.type.startsWith('image/') || file.size > 20_000_000) return undefined;
  const name = file.name || `imagem.${file.type.split('/')[1] || 'png'}`;
  try {
    const bitmap = await createImageBitmap(file);
    let maxSide = 1600;
    let uri = '';
    for (let attempt = 0; attempt < 6; attempt++) {
      const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('sem canvas');
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      uri = canvas.toDataURL('image/jpeg', attempt < 3 ? 0.82 : 0.6);
      if (uri.length <= 900_000) break;
      maxSide = Math.round(maxSide * 0.75);
    }
    if (typeof bitmap.close === 'function') bitmap.close();
    if (uri.length > 950_000) return undefined;
    return { uri, name };
  } catch {
    if (file.size > 700_000) return undefined;
    const uri = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    }).catch(() => undefined);
    return uri ? { uri, name } : undefined;
  }
}

async function conversationAttachment(file: File): Promise<PromptFile | undefined> {
  if (/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) return imageAttachment(file);
  if (!file.size || file.size > PROMPT_DOCUMENT_MAX_BYTES) return undefined;
  const name = file.name || 'arquivo';
  const mime = /^[\w.+-]+\/[\w.+-]+$/.test(file.type) && !file.type.startsWith('image/')
    ? file.type : 'application/octet-stream';
  return new Promise<PromptFile | undefined>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result);
      const comma = data.indexOf(',');
      resolve(comma < 0 ? undefined : { name, uri: `data:${mime};base64,${data.slice(comma + 1)}` });
    };
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
}

export class ConversationHub implements UiComponent {
  readonly el: HTMLElement;
  readonly button: HTMLButtonElement;
  private workspace: HTMLElement;
  private list: HTMLElement;
  private main: HTMLElement;
  private searchInput: HTMLInputElement;
  private items: HubItem[] = [];
  private selected: string | null = null;
  private displayed: string | null = null;
  private tabs: string[] = [];
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private refreshing = false;
  private wizard: HTMLElement | null = null;
  private relayEl: HTMLElement | null = null;
  private lastListSig = '';
  private lastMainSig = '';
  private modeSeq = 0;
  private readonly proposalFeedback = new Map<string, string>();
  private readonly creditNotices = new Map<string, { workerId?: string; taskId?: string; agentId?: string; name: string }>();
  private readonly dismissedCredits = new Set<string>();
  private creditNoticeHost?: HTMLElement;
  private creditPollRunning = false;
  private readonly modelCache = new Map<string, { models: ModelOption[]; at: number }>();
  private readonly codexModelCache = new Map<string, CodexModelOption[]>();
  private readonly claudeModelCache = new Map<string, CodexModelOption[]>();
  private readonly localEffort = new Map<string, string>();
  private readonly turnOpen = new Map<string, boolean>();
  /** Etapas/análises abertas pelo usuário; sobrevivem ao refresh de 8 s. */
  private readonly partOpen = new Set<string>();
  private readonly viewState = new Map<string, { scrollTop: number; atLatest: boolean; draft: string; focused: boolean; caret: number }>();
  /** Mensagens enviadas enquanto o agente do Worker ainda está trabalhando; saem em ordem quando o turno termina. */
  private readonly fxPromptQueue = new Map<string, Array<{ workerId: string; taskId: string; text: string; files: PromptFile[]; attempts: number }>>();
  private readonly fxPromptFlushing = new Set<string>();
  private readonly fxPromptAwaitingActive = new Set<string>();
  private readonly fxPromptSentAt = new Map<string, number>();
  private readonly fxPromptRetryAt = new Map<string, number>();
  private workers: FxWorker[] = [];
  private fixedAgents: FixedAgentView[] = [];
  private fixedSettings: { autoFixNewProjects: boolean; autoFixSince?: number } = { autoFixNewProjects: false };
  private autoFixInput: HTMLInputElement | null = null;
  private projectFolders: ConversationFolderCandidate[] = [];
  private projectFoldersLoadedAt = 0;
  private projectFoldersLoading?: Promise<void>;
  private projectFoldersWorkerSig = '';

  private loadProjectFolders(): Promise<void> {
    const signature = this.workers.map((worker) => `${worker.id}:${worker.status}`).join('|');
    if (this.projectFoldersLoading) return this.projectFoldersLoading;
    if (signature === this.projectFoldersWorkerSig && Date.now() - this.projectFoldersLoadedAt < 120_000) return Promise.resolve();
    this.projectFoldersLoading = (async () => {
      const folders: ConversationFolderCandidate[] = [];
      for (let offset = 0; offset < 500; offset += 200) {
        try {
          const res = await fetch(`/api/project-catalog?limit=200&offset=${offset}`, { cache: 'no-store' });
          if (!res.ok) break;
          const body = await res.json() as { enabled?: boolean; total?: number; projects?: Array<{ name?: string; locations?: Array<{ computerId?: string; path?: string }> }> };
          if (!body.enabled || !Array.isArray(body.projects)) break;
          for (const project of body.projects) for (const location of project.locations ?? []) {
            if (location.computerId && location.path) folders.push({ pc: location.computerId, path: location.path, ...(project.name ? { name: project.name } : {}) });
          }
          if (!body.projects.length || offset + body.projects.length >= (body.total ?? 0)) break;
        } catch { break; }
      }
      if (folders.length) {
        const previous = JSON.stringify(this.projectFolders);
        this.projectFolders = folders;
        if (previous !== JSON.stringify(folders) && !this.el.hidden) this.renderList();
      }
      const pcs = [{ id: 'local', name: 'NOTEBOOK', online: true }, ...this.workers.map((w) => ({ id: w.id, name: pcDisplayName(w.id, w.name), online: w.status === 'online' }))];
      const discovered = await Promise.all(pcs.filter((pc) => pc.online).map(async (pc) => {
        const result: ConversationFolderCandidate[] = [];
        for (const root of preferredConversationRoots(pc.name, pc.id)) {
          try {
            const res = pc.id === 'local'
              ? await fetch(`/api/local/browse?path=${encodeURIComponent(root)}`, { cache: 'no-store', signal: AbortSignal.timeout(12_000) })
              : await fetch(`/api/fx-workers/${encodeURIComponent(pc.id)}/browse`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: root }), signal: AbortSignal.timeout(12_000) });
            if (!res.ok) continue;
            const body = await res.json() as { entries?: Array<{ path?: string; name?: string; kind?: string }> };
            result.push({ pc: pc.id, path: root });
            for (const entry of body.entries ?? []) if (entry.path && entry.kind !== 'file') result.push({ pc: pc.id, path: entry.path, ...(entry.name ? { name: entry.name } : {}) });
          } catch { /* mantém os projetos conhecidos do catálogo */ }
        }
        return result;
      }));
      const next = [...folders, ...discovered.flat()];
      const sig = (items: ConversationFolderCandidate[]) => JSON.stringify(items);
      const changed = sig(next) !== sig(this.projectFolders);
      this.projectFolders = next;
      this.projectFoldersLoadedAt = Date.now();
      this.projectFoldersWorkerSig = signature;
      if (changed && !this.el.hidden) this.renderList();
    })().finally(() => { this.projectFoldersLoading = undefined; });
    return this.projectFoldersLoading;
  }
  /** Abertura/fechamento dos grupos de projeto escolhido pelo usuário (o refresh não recolhe). */
  private readonly projectOpen = new Map<string, boolean>();
  private revealKey: string | null = null;
  private view: ConversationListView = 'main';
  private get directorOnly(): boolean { return this.view === 'delegations'; }
  private get verifyOnly(): boolean { return this.view === 'verify'; }
  private directorsOpen = false;
  private directors: HubDirector[] = [];
  private directorQueues: Record<string, HubDirectorQueueItem[]> = {};
  /** ETags dos GETs grandes do polling: 304 reaproveita o último corpo sem baixar/parsear de novo. */
  private readonly pollCache = new Map<string, { etag: string; body: unknown }>();
  private readonly verifiedAt = new Map<string, number>();
  private verifiedInitialized = false;
  private badgeEl: HTMLElement | null = null;
  private readonly finishChime = new FinishChime();
  private announcedFinished: Set<string> | null = null;
  private pendingContext = '';
  private readonly favorites = new Set<string>(this.loadFavorites());
  private memorySig = '';
  /** Chaves já conhecidas: um agente novo descoberto depois da abertura fica visível mesmo se terminar entre dois refreshes. */
  private knownItemKeys: Set<string> | null = null;
  /** Itens descobertos com a tela aberta: o grupo deles abre ao menos uma vez para o agente aparecer. */
  private readonly freshItemKeys = new Set<string>();
  private readonly localSummaryCache = new Map<string, string>();
  private readonly ragNotified = new Set<string>();
  private localCodexModels: CodexModelOption[] | undefined;
  private localClaudeModels: CodexModelOption[] | undefined;
  /** Arquivados/apagados nesta página: o refresh nunca os traz de volta, mesmo com snapshot atrasado (snapshot/tarefas ainda não refletiram o arquivamento). */
  private readonly hiddenLocalAgents = new Set<string>();
  private readonly hiddenFxTasks = new Set<string>();
  /** Ordem fixa dos itens na lista: o estado (Rodando/Terminou/Ocioso) não reordena nem move conversas sozinho. */
  private readonly stableOrder = new Map<string, number>();
  private orderSeq = 0;
  /** Conversas já mostradas em "Abertos"/"Para verificar": continuam visíveis (inclusive após F5 e ao verificar)
   *  até o usuário arquivar/apagar/fechar. Persistido em localStorage para sobreviver ao reload. */
  private readonly keptInMain = new Set<string>(this.loadKeptInMain());
  /** Retomadas automáticas em andamento (evita disparar duas vezes no mesmo refresh). */
  private readonly recovering = new Set<string>();
  private readonly freeFallbackAttempts = new FreeFallbackAttempts();
  private readonly freeModelRestorations = new FreeModelRestorations();
  private readonly spendAuthorizations = new ConversationSpendAuthorizations();
  private readonly policy = new Map<string, ModelPolicy>();

  private nativeCompletionSound = false;

  constructor(private readonly ctx: UiContext) {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('fx:credit-notices:dismissed:v1') ?? '[]');
      if (Array.isArray(saved)) for (const key of saved) if (typeof key === 'string') this.dismissedCredits.add(key);
    } catch { /* armazenamento indisponível */ }
    void fetch('/api/health').then(r => r.ok ? r.json() : null)
      .then((health: { nativeCompletionSound?: boolean } | null) => { this.nativeCompletionSound = health?.nativeCompletionSound === true; })
      .catch(() => undefined);
    this.loadProjectOpen();
    this.loadVerified();
    try { this.directorsOpen = localStorage.getItem('fx:hub-directors-open:v1') === 'true'; } catch { this.directorsOpen = false; }
    this.button = iconButton(PANEL_ICONS.conversations, tr('Conversas com todos os agentes'), () => this.open(), 'ui-btn-conversations');
    this.searchInput = h('input', {
      class: 'ui-hub__search',
      type: 'search',
      attrs: { placeholder: tr('Buscar PC, agente, projeto ou tarefa…'), 'aria-label': tr('Buscar conversas') },
    }) as HTMLInputElement;
    this.searchInput.addEventListener('input', () => this.renderList());
    const close = h('button', {
      class: 'ui-hub__close',
      type: 'button',
      text: '×',
      attrs: { 'aria-label': tr('Fechar conversas e voltar ao escritório') },
      on: { click: () => this.close() },
    });
    const relay = h('button', {
      class: 'ui-hub__relay-open',
      type: 'button',
      text: tr('Falar com agente'),
      title: tr('Enviar uma mensagem para outro agente e ver a resposta'),
      on: { click: () => { void this.openRelay(); } },
    });
    const create = h('button', {
      class: 'ui-hub__new',
      type: 'button',
      text: tr('+ Nova conversa'),
      on: { click: () => this.openWizard() },
    });
    this.list = h('div', { class: 'ui-hub__list', role: 'list' });
    this.main = h('div', { class: 'ui-hub__main' });
    const body = h('div', { class: 'ui-hub__body' });
    const splitter = this.createSplitter(body);
    body.append(this.list, splitter, this.main);
    const autoFix = h('input', { type: 'checkbox', attrs: { 'aria-label': tr('Fixar automaticamente projetos novos') } }) as HTMLInputElement;
    autoFix.addEventListener('change', () => void this.toggleAutoFix(autoFix.checked));
    this.autoFixInput = autoFix;
    const autoFixLabel = h('label', {
      class: 'ui-hub__autofix',
      title: tr('Criar automaticamente um agente fixo quando um projeto novo tiver seu primeiro agente principal'),
    }, autoFix, h('span', { text: tr('Auto-fixo novos projetos') }));
    this.workspace = h('div', { class: 'ui-hub__workspace' },
      h('header', { class: 'ui-hub__head' },
        h('div', { class: 'ui-hub__title' }, h('span', { class: 'ui-hub__eyebrow', text: 'FX INTELLIGENCE' }), h('h2', { text: tr('Conversas') })),
        this.searchInput,
        autoFixLabel,
        relay,
        create,
        close),
      body);
    this.el = h('div', { class: 'ui-hub', hidden: true, attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': tr('Conversas com agentes') } }, this.workspace);
    this.el.addEventListener('click', (event) => { if (event.target === this.el) this.close(); });
    // Shift+Tab alterna Planejar/Executar, como no OpenCode, quando o foco não está num campo de formulário.
    document.addEventListener('keydown', (event) => {
      if (this.el.hidden || this.wizard) return;
      if (event.key !== 'Tab' || !event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLSelectElement) return;
      const mode = this.main.querySelector<HTMLButtonElement>('.ui-hub__mode');
      if (!mode) return;
      event.preventDefault();
      mode.click();
    });
    // Page Up/Page Down rolam a conversa mesmo com o composer focado.
    document.addEventListener('keydown', (event) => {
      if (this.el.hidden || this.wizard) return;
      if (event.key !== 'PageDown' && event.key !== 'PageUp') return;
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLSelectElement) return;
      const transcript = this.main.querySelector<HTMLElement>('.ui-hub__transcript');
      if (!transcript) return;
      event.preventDefault();
      const page = Math.max(120, transcript.clientHeight - 80);
      if (event.key === 'PageDown') {
        transcript.scrollTop = Math.min(transcript.scrollHeight, transcript.scrollTop + page);
      } else {
        transcript.scrollTop = Math.max(0, transcript.scrollTop - page);
      }
      transcript.dispatchEvent(new Event('scroll'));
    });
    window.addEventListener('hub:open-agent', ((event: CustomEvent<{ agentId?: string }>) => {
      if (typeof event.detail?.agentId === 'string') this.openAgent(event.detail.agentId);
    }) as EventListener);
    window.addEventListener('hub:open-task', ((event: CustomEvent<{ workerId?: string; taskId?: string }>) => {
      if (typeof event.detail?.workerId === 'string' && typeof event.detail?.taskId === 'string') this.openTask(event.detail.workerId, event.detail.taskId);
    }) as EventListener);
    window.addEventListener('hub:open-director', ((event: CustomEvent<{ directorId?: string }>) => {
      if (typeof event.detail?.directorId === 'string') this.openDirectorConversation(event.detail.directorId);
    }) as EventListener);
    window.addEventListener('hub:new-task', ((event: CustomEvent<{ workerId?: string }>) => {
      this.open();
      this.openWizard(typeof event.detail?.workerId === 'string' ? event.detail.workerId : undefined);
    }) as EventListener);
    void this.refresh();
    // A cada 2 s enquanto a tela Conversas está aberta: qualquer agente que comece a trabalhar
    // em qualquer PC aparece na lista sem depender de qual conversa está selecionada.
    this.refreshTimer = setInterval(() => {
      if (document.hidden || this.el.hidden) return;
      void this.refresh();
    }, 2_000);
    setInterval(() => {
      if (!document.hidden && this.el.hidden) void this.pollCreditNotices();
    }, 15_000);
    setInterval(() => {
      if (!document.hidden) void this.pollLocalCreditNotices();
    }, 30_000);
  }

  /** Divisória arrastável entre a lista de conversas e o painel (estilo VS Code). */
  private createSplitter(body: HTMLElement): HTMLElement {
    const STORAGE = 'fx:hub-list-width';
    const MIN = 240;
    const MAX = 680;
    const clamp = (value: number): number => Math.max(MIN, Math.min(MAX, value));
    const apply = (value: number): void => { body.style.setProperty('--hub-list-width', `${clamp(value)}px`); };
    const initial = Number(localStorage.getItem(STORAGE));
    apply(Number.isFinite(initial) && initial > 0 ? initial : 370);
    const el = h('div', {
      class: 'ui-hub__splitter',
      attrs: { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': tr('Redimensionar lista de conversas') },
    });
    let startX = 0;
    let startWidth = 0;
    let dragging = false;
    el.addEventListener('pointerdown', (event: PointerEvent) => {
      event.preventDefault();
      dragging = true;
      startX = event.clientX;
      startWidth = this.list.getBoundingClientRect().width;
      el.setPointerCapture(event.pointerId);
      document.body.classList.add('is-resizing-hub');
    });
    el.addEventListener('pointermove', (event: PointerEvent) => {
      if (!dragging) return;
      apply(startWidth + event.clientX - startX);
    });
    const stop = (): void => {
      if (!dragging) return;
      dragging = false;
      document.body.classList.remove('is-resizing-hub');
      try { localStorage.setItem(STORAGE, String(Math.round(this.list.getBoundingClientRect().width))); } catch { /* opcional */ }
    };
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
    return el;
  }

  render(): void {
    // A lista é atualizada pelo `refresh()` (com assinatura e pausa quando o mouse está em cima).
    // Reconstruir a cada quadro da UI fazia as linhas "mexerem" sozinhas durante o uso.
  }

  open(): void {
    this.el.hidden = false;
    this.el.setAttribute('aria-hidden', 'false');
    void this.refresh();
    requestAnimationFrame(() => {
      const transcript = this.main.querySelector<HTMLElement>('.ui-hub__transcript');
      const state = this.displayed ? this.viewState.get(this.displayed) : undefined;
      if (transcript && (!state || state.atLatest)) transcript.scrollTop = transcript.scrollHeight;
    });
  }

  close(): void {
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
    this.closeWizard();
    // Volta o escritório ao enquadramento normal (sem o zoom do agente clicado).
    window.dispatchEvent(new CustomEvent('hub:closed'));
  }

  openAgent(agentId: string): void {
    this.revealKey = `local:${agentId}`;
    this.select(`local:${agentId}`);
    this.open();
    this.renderList();
    this.renderMain();
  }

  openTask(workerId: string, taskId: string): void {
    this.revealKey = `fx:${workerId}:${taskId}`;
    this.select(`fx:${workerId}:${taskId}`);
    this.open();
    this.renderList();
    this.renderMain();
  }

  private openDirectorConversation(directorId: string): void {
    this.revealKey = `director:${directorId}`;
    this.select(this.revealKey);
    this.open();
    this.renderList();
    this.renderMain();
  }

  private select(key: string): void {
    if (this.selected !== key && /^(director|local|fx):/.test(key)) {
      void fetch('/api/audit/open', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key }) }).catch(() => undefined);
    }
    this.selected = key;
    if (!this.tabs.includes(key)) this.tabs.push(key);
  }

  private closeTab(key: string): void {
    const index = this.tabs.indexOf(key);
    if (index >= 0) this.tabs.splice(index, 1);
    if (this.selected === key) {
      this.selected = this.tabs[index] ?? this.tabs[index - 1] ?? this.items[0]?.key ?? null;
      if (this.selected && !this.tabs.includes(this.selected)) this.tabs.push(this.selected);
    }
    this.renderList();
    this.renderMain();
  }

  /** Para o turno em execução sem sair da conversa nem apagar o histórico. */
  private async stopLocal(agent: AgentInfo): Promise<void> {
    if (!agent.sessionId) return;
    // Feedback imediato: o botão "Parar" some na hora; volta se a interrupção falhar.
    const previous = agent.status;
    agent.status = 'idle';
    this.ctx.announce(tr('Interrompendo {0}...', [agent.name]));
    this.renderMain();
    try {
      const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId)}/interrupt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const body = (await res.json().catch(() => ({}))) as { interrupted?: boolean; error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      this.ctx.announce(body.interrupted === false ? tr('Nenhum turno em execução nesta sessão.') : tr('Agente {0} interrompido.', [agent.name]));
      await this.refresh();
    } catch (error) {
      agent.status = previous;
      this.renderMain();
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível interromper o agente.'));
    }
  }

  /** Remove a sessão local do painel sem apagar o histórico (arquiva no OpenCode). */
  private async archiveLocal(agent: AgentInfo): Promise<void> {
    if (!agent.sessionId) return;
    if (!window.confirm(tr('Arquivar {0}? O histórico continua no OpenCode.', [agent.name]))) return;
    try {
      const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId)}/archive`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      // Marca já (hub, barra lateral e cache de conhecidos) para o refresh não ressuscitar com o snapshot atrasado.
      markSessionArchived(agent.sessionId);
      this.hiddenLocalAgents.add(agent.id);
      this.dropItem(`local:${agent.id}`);
      this.ctx.announce(tr('Agente {0} arquivado.', [agent.name]));
      this.ctx.invalidate();
      await this.refresh();
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível arquivar o agente.'));
    }
  }

  /** Apaga a sessão local e o histórico dela no OpenCode. */
  private async deleteLocal(agent: AgentInfo): Promise<void> {
    if (!agent.sessionId) return;
    if (!window.confirm(tr('Apagar {0} e TODO o histórico dele no OpenCode? Isso não pode ser desfeito.', [agent.name]))) return;
    try {
      // Para primeiro o turno em execução: sem isso a sessão apagada continua trabalhando no servidor.
      await fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId)}/interrupt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => undefined);
      const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      markSessionArchived(agent.sessionId);
      this.hiddenLocalAgents.add(agent.id);
      this.dropItem(`local:${agent.id}`);
      this.ctx.announce(tr('{0} apagado.', [agent.name]));
      await this.refresh();
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível apagar a sessão.'));
    }
  }

  /** Renomeia o agente local no servidor (names.json), para refletir em Escritório, Diretoria, Conversas e cena. */
  private async renameLocal(agent: AgentInfo): Promise<void> {
    const next = window.prompt(tr('Nome do agente (1 a 24 caracteres)'), agent.name);
    if (!next || !next.trim() || next.trim() === agent.name) return;
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(agent.id)}/character`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: next.trim(), seed: agent.seed, parts: agent.parts ?? {} }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      const clean = next.normalize('NFC').replace(/\s+/g, ' ').trim();
      for (const item of this.items) if (item.kind === 'local' && item.agent.id === agent.id) item.agent.name = clean;
      this.ctx.announce(tr('Agente renomeado para {0}.', [clean]));
      this.ctx.invalidate();
      this.lastMainSig = '';
      this.renderList();
      this.renderMain();
      await this.refresh();
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível renomear o agente.'));
    }
  }

  /** Renomeia o agente de uma tarefa de Worker no servidor, mantendo o nome único em todas as telas. */
  private async renameTask(worker: FxWorker, task: FxTask): Promise<void> {
    const current = workerAgentName(task, worker.id);
    const next = window.prompt(tr('Nome do agente (1 a 24 caracteres)'), current);
    if (!next || !next.trim() || next.trim() === current) return;
    try {
      const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/tasks/${encodeURIComponent(task.id)}/agent-name`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: next.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { name?: string; error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      const clean = body.name ?? next.trim();
      for (const item of this.items) if (item.kind === 'fx' && item.task.id === task.id) item.task.agentName = clean;
      this.ctx.announce(tr('Agente renomeado para {0}.', [clean]));
      this.lastMainSig = '';
      this.renderList();
      this.renderMain();
      await this.refresh();
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível renomear o agente.'));
    }
  }

  /** Renomeia a tarefa do agente local (override no servidor; vazio restaura o título da sessão). */
  private async renameLocalTask(agent: AgentInfo): Promise<void> {
    const next = window.prompt(tr('Nome da tarefa (1 a 120 caracteres; deixe vazio para restaurar o original)'), agent.title ?? '');
    if (next === null) return;
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(agent.id)}/title`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: next }),
      });
      const body = (await res.json().catch(() => ({}))) as { title?: string; effectiveTitle?: string; error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      const effective = body.title ?? body.effectiveTitle ?? next.trim();
      for (const item of this.items) {
        if (item.kind !== 'local' || item.agent.id !== agent.id) continue;
        if (effective) item.agent.title = effective;
        else delete item.agent.title;
      }
      this.ctx.announce(tr('Tarefa renomeada para “{0}”.', [effective || tr('título original')]));
      this.ctx.invalidate();
      this.lastMainSig = '';
      this.renderList();
      this.renderMain();
      await this.refresh();
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível renomear a tarefa.'));
    }
  }

  /** Renomeia o título de uma tarefa de Worker no servidor. */
  private async renameFxTaskTitle(worker: FxWorker, task: FxTask): Promise<void> {
    const current = task.title ?? '';
    const next = window.prompt(tr('Nome da tarefa (1 a 120 caracteres)'), current);
    if (!next || !next.trim() || next.trim() === current) return;
    try {
      const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/tasks/${encodeURIComponent(task.id)}/title`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: next.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { title?: string; error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      const clean = body.title ?? next.trim();
      for (const item of this.items) if (item.kind === 'fx' && item.task.id === task.id) item.task.title = clean;
      this.ctx.announce(tr('Tarefa renomeada para “{0}”.', [clean]));
      this.lastMainSig = '';
      this.renderList();
      this.renderMain();
      await this.refresh();
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível renomear a tarefa.'));
    }
  }

  /** Arquivado/apagado nesta página (ou na lista do servidor): não volta para a lista em nenhum refresh. */
  private isHiddenItem(item: HubItem): boolean {
    if (item.kind === 'local') {
      return this.hiddenLocalAgents.has(item.agent.id)
        || (!!item.agent.sessionId && this.hiddenLocalAgents.has(item.agent.sessionId))
        || isArchivedAgent(item.agent);
    }
    if (item.kind === 'fx') {
      return this.hiddenFxTasks.has(`${item.worker.id}:${item.task.id}`)
        || isArchivedAgent({ sessionId: item.task.sessionId, id: item.task.id });
    }
    return false;
  }

  /** Tira o item da tela na hora; o refresh confirma com o servidor. */
  private dropItem(key: string): void {
    this.items = this.items.filter((item) => item.key !== key);
    this.tabs = this.tabs.filter((tab) => tab !== key);
    this.keptInMain.delete(key);
    this.saveKeptInMain();
    this.stableOrder.delete(key);
    if (this.selected === key) this.selected = this.tabs[0] ?? this.items[0]?.key ?? null;
    this.renderList();
    this.renderMain();
  }

  /** Tira a tarefa do painel sem apagar o histórico no Worker. */
  private async archiveTask(worker: FxWorker, task: FxTask): Promise<void> {
    const name = workerAgentName(task, worker.id);
    if (!window.confirm(tr('Arquivar {0}? A tarefa sai do painel e o histórico continua no Worker.', [name]))) return;
    try {
      const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/tasks/${encodeURIComponent(task.id)}/archive`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      // Marca já (hub e barra lateral) para um refresh em voo não ressuscitar a tarefa na lista.
      markSessionArchived(task.sessionId ?? task.id);
      this.hiddenFxTasks.add(`${worker.id}:${task.id}`);
      this.dropItem(`fx:${worker.id}:${task.id}`);
      this.ctx.announce(tr('Agente {0} arquivado.', [name]));
      this.ctx.invalidate();
      await this.refresh();
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível arquivar o agente.'));
    }
  }

  /** Interrompe a tarefa no Worker sem remover a conversa. */
  private async stopTask(worker: FxWorker, task: FxTask): Promise<void> {
    if (!task.sessionId) return;
    // Feedback imediato: o botão "Parar" some na hora; volta se a interrupção falhar.
    const name = workerAgentName(task, worker.id);
    const previous = task.state;
    task.state = 'idle';
    this.ctx.announce(tr('Interrompendo {0}...', [name]));
    this.renderMain();
    try {
      const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/cancel`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ taskId: task.id, sessionId: task.sessionId }),
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      this.ctx.announce(tr('Agente {0} interrompido.', [name]));
      await this.refresh();
    } catch (error) {
      task.state = previous;
      this.renderMain();
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível interromper o agente.'));
    }
  }

  private async removeTask(worker: FxWorker, task: FxTask): Promise<void> {
    const name = workerAgentName(task, worker.id);
    if (!window.confirm(tr('Apagar o agente {0}? A tarefa e o histórico dela serão removidos desta tela.', [name]))) return;
    try {
      // Para a execução no Worker antes de tirar a tarefa do painel.
      if (task.sessionId && ['starting', 'working', 'waiting'].includes(task.state)) {
        await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/cancel`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ taskId: task.id, sessionId: task.sessionId }),
        }).catch(() => undefined);
      }
      const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/tasks/${encodeURIComponent(task.id)}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      this.hiddenFxTasks.add(`${worker.id}:${task.id}`);
      this.dropItem(`fx:${worker.id}:${task.id}`);
      this.ctx.announce(tr('Agente {0} apagado.', [name]));
      await this.refresh();
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível apagar o agente.'));
    }
  }

  private async cachedJson<T>(url: string): Promise<T | undefined> {
    const cached = this.pollCache.get(url);
    let res: Response;
    try {
      res = await fetch(url, { cache: 'no-store', headers: cached?.etag ? { 'If-None-Match': cached.etag } : {} });
    } catch { return undefined; }
    if (res.status === 304 && cached) return cached.body as T;
    if (!res.ok) return undefined;
    const body = await res.json() as T;
    const etag = res.headers?.get?.('etag');
    if (etag) this.pollCache.set(url, { etag, body });
    else if (cached) this.pollCache.delete(url);
    return body;
  }

  /** A sessão interna que executa um diretor (Worker/local) não é um agente intermediário nem aparece como agente em Conversas. */
  private isDirectorSession(workerId: string, sessionOrTaskId: string): boolean {
    if (!sessionOrTaskId) return false;
    return this.directors.some((director) => {
      const ref = director.ref;
      if (!ref) return false;
      if (ref.kind === 'fx') return ref.workerId === workerId && ref.taskId === sessionOrTaskId;
      if (workerId !== 'local') return false;
      if (ref.kind === 'local-opencode') return ref.sessionId === sessionOrTaskId;
      if (ref.kind === 'local-codex') return ref.threadId === sessionOrTaskId;
      if (ref.kind === 'local-claude') return !!ref.threadId && ref.threadId === sessionOrTaskId;
      return false;
    });
  }

  private async refresh(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      // Lista de arquivados do servidor (uma vez por página): sem ela, sessão arquivada volta pelo snapshot/cache.
      await loadArchivedSessions();
      try {
        const body = await this.cachedJson<{ directors?: HubDirector[]; queues?: Record<string, HubDirectorQueueItem[]> }>('/api/directors');
        if (body) {
          this.directors = Array.isArray(body.directors) ? body.directors : [];
          this.directorQueues = body.queues ?? {};
        }
      } catch { /* Diretoria indisponível: a lista continua sem os selos */ }
      try {
        const res = await fetch('/api/fixed-agents', { cache: 'no-store' });
        if (res.ok) {
          const body = await res.json() as { agents?: FixedAgentView[]; settings?: { autoFixNewProjects?: boolean; autoFixSince?: number } };
          this.fixedAgents = Array.isArray(body.agents) ? body.agents : [];
          this.fixedSettings = {
            autoFixNewProjects: body.settings?.autoFixNewProjects === true,
            ...(typeof body.settings?.autoFixSince === 'number' ? { autoFixSince: body.settings.autoFixSince } : {}),
          };
          if (this.autoFixInput) this.autoFixInput.checked = this.fixedSettings.autoFixNewProjects;
        }
      } catch { /* Agentes fixos indisponíveis: segue sem selos/gasto acumulado */ }
      const local = (this.ctx.store.snapshot?.agents ?? [])
        .filter((agent) => agent.kind === 'main' && !this.isDirectorSession('local', agent.sessionId ?? ''))
        .map((agent): HubItem => ({ key: `local:${agent.id}`, kind: 'local', agent }));
      let remote: HubItem[] = [];
      try {
        const body = await this.cachedJson<{ workers?: FxWorker[] }>('/api/fx-workers');
        if (body) {
          this.workers = body.workers ?? [];
          void this.loadProjectFolders();
          // Busca tarefas de TODOS os Workers (inclusive offline): o servidor guarda as tarefas e
          // nenhum agente pode desaparecer da lista só porque o PC desconectou por um instante.
          const workers = this.workers;
          const groups = await Promise.all(workers.map(async (worker) => {
            try {
              const tasks = await this.cachedJson<{ tasks?: FxTask[] }>(`/api/fx-workers/${encodeURIComponent(worker.id)}/tasks`);
              if (!tasks) return [] as HubItem[];
              return (tasks.tasks ?? [])
                .filter((task) => !this.isDirectorSession(worker.id, task.id))
                .map((task): HubItem => ({ key: `fx:${worker.id}:${task.id}`, kind: 'fx', worker, task }));
            } catch { return [] as HubItem[]; }
          }));
          remote = groups.flat();
        }
      } catch { /* sem gateway: mantém locais */ }
      const directorItems: HubItem[] = this.directors.map((director) => ({ key: `director:${director.id}`, kind: 'director', director }));
      // Filtro aplicado na hora de montar (não quando a busca começou): arquivar durante um refresh em voo não é desfeito por ele.
      const visibleLocal = local.filter((item) => !this.isHiddenItem(item));
      const visibleRemote = remote.filter((item) => !this.isHiddenItem(item));
      this.items = [...visibleLocal, ...visibleRemote, ...directorItems];
      this.observeCreditNotices(remote);
      void this.flushFxPromptQueue();
      // Ordem fixa: conversas existentes não mudam de lugar quando o estado muda; novas entram no fim.
      for (const item of this.items) {
        if (!this.stableOrder.has(item.key)) this.stableOrder.set(item.key, ++this.orderSeq);
      }
      // Agente novo descoberto com a tela aberta entra em "Abertos" e fica visível mesmo que
      // tenha começado e terminado entre dois refreshes.
      const firstLoad = this.knownItemKeys === null;
      const known = this.knownItemKeys ?? (this.knownItemKeys = new Set<string>());
      for (const item of this.items) {
        if (known.has(item.key)) continue;
        known.add(item.key);
        if (!firstLoad && !this.isEmptyItem(item)) {
          this.keptInMain.add(item.key);
          this.freshItemKeys.add(item.key);
        }
      }
      for (const key of [...known]) if (!this.items.some((item) => item.key === key)) known.delete(key);
      for (const key of [...this.freshItemKeys]) if (!known.has(key)) this.freshItemKeys.delete(key);
      // Só cria a linha de base depois que os agentes locais do snapshot chegaram (evita marcar Workers/Diretores antigos como novos).
      if (visibleLocal.length && this.items.length) this.ensureVerifiedBaseline();
      this.trackFinished();
      this.updateConversationsBadge(this.pendingVerificationCount());
      void this.syncMemory();
      const keys = new Set(this.items.map((item) => item.key));
      for (const key of [...this.stableOrder.keys()]) if (!keys.has(key)) this.stableOrder.delete(key);
      // keptInMain é preservado entre reloads e só é removido em arquivar/apagar/fechar (dropItem).
      // Seleção só é automática na primeira abertura (quando ainda não há nenhuma). Depois, só o usuário troca/fecha.
      this.tabs = this.tabs.filter((key) => keys.has(key) || key === this.selected);
      if (!this.selected) this.selected = this.tabs[0] ?? this.items[0]?.key ?? null;
      if (this.selected && !this.tabs.includes(this.selected)) this.tabs.push(this.selected);
      const openSig = this.currentOpenProjects().map((project) => `${project.pc}:${project.path}:${project.name}`).join('|');
      const directorSig = this.directors.map((director) => `${director.id}:${director.name}:${director.modelID ?? ''}:${director.updatedAt ?? 0}:${director.thread?.length ?? 0}:${(director.delegations ?? []).map((delegation) => `${delegation.id}:${delegation.status}:${delegation.taskId ?? ''}:${delegation.agentId ?? ''}:${delegation.sessionId ?? ''}:${delegation.waitingFor ?? ''}:${delegation.error ?? ''}`).join(',')}`).join('|');
    const listSig = `${JSON.stringify(this.directorQueues)}#${this.workers.map((worker) => `${worker.id}:${worker.status}:${worker.name}`).join('|')}#${openSig}#${this.projectFolders.map((p) => `${p.pc}:${p.path}`).join('|')}#${directorSig}#${this.view}#${this.directorOnly ? 'dir' : ''}#${this.verifyOnly ? 'ver' : ''}#${this.directorsOpen ? 'dopen' : 'dclosed'}#${this.selected ?? ''}#${this.items.map((item) => {
        const verifySig = `${this.isFinishedUnverified(item) ? '!' : ''}:${this.lastReplyAt(item) ?? 0}`;
        const fixed = this.fixedAgentForItem(item);
        return item.kind === 'local'
          ? `${item.key}:${verifySig}:${item.agent.name}:${item.agent.status}:${item.agent.title ?? ''}:${item.agent.activity?.id ?? ''}:${item.agent.stats.costUSD ?? ''}:${item.agent.stats.tokensIn ?? ''}:${item.agent.stats.tokensOut ?? ''}:${fixed?.id ?? ''}:${fixed?.totalCost ?? ''}:${localAgentBackgroundRunning(item.agent, this.ctx.store.snapshot?.agents ?? []) ? 'bg' : ''}`
          : item.kind === 'director'
            ? `${item.key}:${verifySig}:${item.director.name}:${item.director.updatedAt ?? 0}:${item.director.thread?.length ?? 0}`
            : `${item.key}:${verifySig}:${item.task.agentName ?? ''}:${item.task.state}:${item.task.title}:${item.task.updatedAt ?? 0}:${item.task.events.length}:${item.task.sessionCost ?? item.task.cost ?? ''}:${item.task.sessionTokensIn ?? ''}:${item.task.sessionTokensOut ?? ''}:${fixed?.id ?? ''}:${fixed?.totalCost ?? ''}:${this.fxBackgroundRunning(item.task) ? 'bg' : ''}`;
      }).join('|')}`;
      if (listSig !== this.lastListSig) {
        this.lastListSig = listSig;
        // Sempre atualiza, mesmo com o mouse em cima: a ordem é fixa, então nada "pula",
        // e a lista nunca fica congelada escondendo um agente que começou a trabalhar.
        this.renderList();
      }
      const item = this.selectedItem();
      const mainSig = item ? this.mainSignature(item) : 'none';
      const composer = this.main.querySelector<HTMLTextAreaElement>('.ui-hub__composer');
      // Enquanto o usuário está num campo/seletor da conversa, não reconstruir a tela (o dropdown fecharia).
      // Só evita reconstruir quando o foco está num campo/seletor (dropdown fecharia).
      // Foco em botão de turno não pode bloquear a atualização ao vivo.
      const interacting = !!this.main.querySelector('input:focus, select:focus, textarea:focus');
      const typing = !!composer && (document.activeElement === composer || composer.value.trim().length > 0);
      if (mainSig !== this.lastMainSig && !typing && !interacting) {
        this.lastMainSig = mainSig;
        this.renderMain();
      }
    } finally {
      this.refreshing = false;
    }
  }

  private queueFxPrompt(workerId: string, taskId: string, text: string, files: PromptFile[]): void {
    const key = `fx:${workerId}:${taskId}`;
    const queue = this.fxPromptQueue.get(key) ?? [];
    queue.push({ workerId, taskId, text, files: files.map((file) => ({ ...file })), attempts: 0 });
    this.fxPromptQueue.set(key, queue);
    this.ctx.announce(tr('Mensagem na fila: será enviada quando o turno atual terminar.'));
    window.setTimeout(() => { if (this.selected === key) this.renderMain(); }, 0);
  }

  /** Envia, em ordem, a próxima mensagem enfileirada quando a tarefa do Worker fica ociosa. */
  private async flushFxPromptQueue(): Promise<void> {
    let changed = false;
    for (const [key, queue] of [...this.fxPromptQueue]) {
      if (!queue.length) { this.fxPromptQueue.delete(key); changed = true; continue; }
      if (this.fxPromptFlushing.has(key)) continue;
      const item = queue[0];
      const entry = this.items.find((it): it is Extract<HubItem, { kind: 'fx' }> =>
        it.kind === 'fx' && it.worker.id === item.workerId && it.task.id === item.taskId);
      if (!entry) { this.fxPromptQueue.delete(key); changed = true; continue; }
      const task = entry.task;
      const active = ['starting', 'working', 'waiting'].includes(task.state);
      if (this.fxPromptAwaitingActive.has(key)) {
        if (active || task.state === 'failed' || task.state === 'interrupted' || Date.now() - (this.fxPromptSentAt.get(key) ?? 0) >= 4000) {
          this.fxPromptAwaitingActive.delete(key);
        } else continue;
      }
      if (active) continue;
      if (Date.now() < (this.fxPromptRetryAt.get(key) ?? 0)) continue;
      this.fxPromptFlushing.add(key);
      try {
        const auto = await this.ragContext(task.project, item.text);
        const res = await fetch(`/api/fx-workers/${encodeURIComponent(item.workerId)}/prompt`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            taskId: task.id, sessionId: task.sessionId, prompt: this.promptWithStyle(item.text), userText: item.text,
            project: task.project, engine: task.engine, mode: task.mode, providerID: task.provider,
            modelID: task.model, effort: task.effort,
            context: [auto, this.pendingContext, task.context].filter(Boolean).join('\n\n'),
            ...(item.files.length ? { files: item.files } : {}),
          }),
        });
        if (res.ok) {
          queue.shift();
          if (!queue.length) this.fxPromptQueue.delete(key);
          changed = true;
          this.fxPromptAwaitingActive.add(key);
          this.fxPromptSentAt.set(key, Date.now());
          this.fxPromptRetryAt.delete(key);
          this.ctx.announce(tr('Mensagem da fila enviada.'));
          window.setTimeout(() => { this.lastMainSig = ''; void this.refresh(); }, 0);
        } else {
          const failure = await res.json().catch(() => ({})) as { error?: string; code?: string };
          if (res.status === 409 && failure.code === 'turn-active') {
            this.fxPromptAwaitingActive.delete(key);
            this.fxPromptRetryAt.set(key, Date.now() + 1500);
          } else {
            item.attempts += 1;
            if (item.attempts >= 3) {
              queue.shift();
              if (!queue.length) this.fxPromptQueue.delete(key);
              changed = true;
              this.ctx.announce(tr('Não foi possível enviar a mensagem na fila: {0}', [failure.error ?? `HTTP ${res.status}`]));
            } else {
              this.fxPromptRetryAt.set(key, Date.now() + 4000);
            }
          }
        }
      } catch {
        item.attempts += 1;
        if (item.attempts >= 3) {
          queue.shift();
          if (!queue.length) this.fxPromptQueue.delete(key);
          changed = true;
          this.ctx.announce(tr('Não foi possível enviar a mensagem na fila: {0}', [tr('falha de rede')]));
        } else {
          this.fxPromptRetryAt.set(key, Date.now() + 4000);
        }
      } finally { this.fxPromptFlushing.delete(key); }
    }
    if (changed && this.selected?.startsWith('fx:')) {
      window.setTimeout(() => { if (this.selected?.startsWith('fx:')) this.renderMain(); }, 0);
    }
  }

  private fixedAgentForItem(item: HubItem): FixedAgentView | undefined {
    if (item.kind === 'local') {
      return this.fixedAgents.find((agent) => agent.direct.kind === 'local-opencode'
        && (agent.direct.sessionId === item.agent.sessionId || agent.direct.agentId === item.agent.id));
    }
    if (item.kind === 'fx') {
      return this.fixedAgents.find((agent) => agent.direct.kind === 'fx'
        && agent.direct.workerId === item.worker.id && agent.direct.taskId === item.task.id);
    }
    return undefined;
  }

  private fixedAgentForLocal(agent: AgentInfo): FixedAgentView | undefined {
    return this.fixedAgents.find((fixed) => fixed.direct.kind === 'local-opencode'
      && (fixed.direct.sessionId === agent.sessionId || fixed.direct.agentId === agent.id));
  }

  private fixedAgentForTask(worker: FxWorker, task: FxTask): FixedAgentView | undefined {
    return this.fixedAgents.find((fixed) => fixed.direct.kind === 'fx'
      && fixed.direct.workerId === worker.id && fixed.direct.taskId === task.id);
  }

  private fixedAgentKey(agent: FixedAgentView): string | undefined {
    if (agent.direct.kind === 'fx') return `fx:${agent.direct.workerId}:${agent.direct.taskId}`;
    const id = agent.direct.agentId ?? `opencode:${agent.direct.sessionId}`;
    return `local:${id}`;
  }

  private spendStrip(item: HubItem, fixed?: FixedAgentView): HTMLElement | null {
    let available = false;
    let cost = 0; let tokensIn = 0; let tokensOut = 0;
    if (item.kind === 'local') {
      available = item.agent.provider === 'opencode';
      cost = item.agent.stats.costUSD ?? 0;
      tokensIn = item.agent.stats.tokensIn ?? 0;
      tokensOut = item.agent.stats.tokensOut ?? 0;
    } else if (item.kind === 'fx') {
      available = item.task.engine === 'opencode' || item.task.engine === 'claude';
      cost = item.task.sessionCost ?? item.task.cost ?? 0;
      tokensIn = item.task.sessionTokensIn ?? item.task.tokensIn ?? 0;
      tokensOut = item.task.sessionTokensOut ?? item.task.tokensOut ?? 0;
    } else {
      return null;
    }
    if (fixed) {
      cost = fixed.currentCost;
      tokensIn = fixed.currentTokensIn;
      tokensOut = fixed.currentTokensOut;
    }
    const integer = (value: number): string => new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 }).format(Math.max(0, Math.round(value || 0)));
    const money = (value: number): string => formatUSD(Number.isFinite(value) ? value : 0);
    const parts: string[] = [available ? tr('Gasto da sessão: {0}', [money(cost)]) : tr('Gasto: custo não informado')];
    if (fixed) parts.push(tr('Total fixo: {0}', [money(fixed.totalCost)]));
    if (available) parts.push(tr('Tokens: {0} entrada / {1} saída', [integer(tokensIn), integer(tokensOut)]));
    const rows: HTMLElement[] = [h('span', { class: 'ui-hub__spend-main', text: parts.join(' · ') })];
    if (fixed?.lastRenewal) rows.push(h('span', { class: 'ui-hub__spend-note', text: tr('Renovado em {0}', [stamp(fixed.lastRenewal.at)]) }));
    return h('div', { class: 'ui-hub__spend-inline', attrs: { 'aria-label': tr('Gasto e tokens da conversa') } }, ...rows);
  }

  private async toggleAutoFix(enabled: boolean): Promise<void> {
    try {
      const res = await fetch('/api/fixed-agents/settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ autoFixNewProjects: enabled }),
      });
      const body = await res.json().catch(() => ({})) as { ok?: boolean; settings?: { autoFixNewProjects?: boolean; autoFixSince?: number }; error?: string };
      if (!res.ok || !body.ok || !body.settings) throw new Error(body.error ?? `HTTP ${res.status}`);
      this.fixedSettings = {
        autoFixNewProjects: body.settings.autoFixNewProjects === true,
        ...(typeof body.settings.autoFixSince === 'number' ? { autoFixSince: body.settings.autoFixSince } : {}),
      };
      if (this.autoFixInput) this.autoFixInput.checked = this.fixedSettings.autoFixNewProjects;
      this.ctx.announce(this.fixedSettings.autoFixNewProjects
        ? tr('Projetos novos passarão a criar agente fixo automaticamente.')
        : tr('Criação automática de agente fixo desligada.'));
      await this.refresh();
    } catch (error) {
      if (this.autoFixInput) this.autoFixInput.checked = this.fixedSettings.autoFixNewProjects;
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível alterar a criação automática de fixos.'));
    }
  }

  private async fixAgent(item: HubItem): Promise<void> {
    if (item.kind === 'director' || this.fixedAgentForItem(item)) return;
    let payload: Record<string, unknown>;
    if (item.kind === 'local') {
      if (item.agent.provider !== 'opencode' || !item.agent.sessionId) return;
      const pc = 'local';
      payload = {
        name: item.agent.name, look: item.agent.look, pc, project: item.agent.roomId,
        ...(this.directors.find((director) => director.pc === pc)?.id ? { directorId: this.directors.find((director) => director.pc === pc)!.id } : {}),
        direct: { kind: 'local-opencode', sessionId: item.agent.sessionId, agentId: item.agent.id },
      };
    } else {
      const task = item.task;
      const pc = item.worker.id;
      payload = {
        name: workerAgentName(task, pc), pc, project: task.project,
        ...(this.directors.find((director) => director.pc === pc)?.id ? { directorId: this.directors.find((director) => director.pc === pc)!.id } : {}),
        direct: { kind: 'fx', workerId: pc, taskId: task.id, ...(task.sessionId ? { sessionId: task.sessionId } : {}) },
      };
    }
    const id = `fixo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    try {
      const res = await fetch('/api/fixed-agents', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ...payload }),
      });
      const body = await res.json().catch(() => ({})) as { ok?: boolean; agent?: FixedAgentView; error?: string };
      if (!res.ok || !body.ok || !body.agent) throw new Error(body.error ?? `HTTP ${res.status}`);
      const fixed = body.agent;
      this.fixedAgents = [...this.fixedAgents.filter((entry) => entry.id !== fixed.id), fixed];
      this.ctx.announce(tr('{0} agora é agente fixo deste projeto.', [fixed.name]));
      await this.refresh();
      this.lastMainSig = ''; this.lastListSig = '';
      this.renderList(); this.renderMain();
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível fixar o agente.'));
    }
  }

  private async unfixAgent(fixed: FixedAgentView): Promise<void> {
    if (!window.confirm(tr('Desafixar {0}? Ele continua como agente avulso; sessão, histórico e custo permanecem.', [fixed.name]))) return;
    try {
      const res = await fetch(`/api/fixed-agents/${encodeURIComponent(fixed.id)}`, { method: 'DELETE' });
      const body = await res.json().catch(() => ({})) as { ok?: boolean; error?: string };
      if (!res.ok || !body.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      this.fixedAgents = this.fixedAgents.filter((entry) => entry.id !== fixed.id);
      this.ctx.announce(tr('{0} deixou de ser agente fixo.', [fixed.name]));
      await this.refresh();
      this.lastMainSig = ''; this.lastListSig = '';
      this.renderList(); this.renderMain();
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível desafixar o agente.'));
    }
  }

  private async renewFixed(fixed: FixedAgentView): Promise<void> {
    if (!window.confirm(tr('Renovar contexto de {0}? A sessão atual será arquivada e uma nova começará com um resumo de passagem. A confirmação do contexto pode gerar um turno curto no modelo.', [fixed.name]))) return;
    try {
      const res = await fetch(`/api/fixed-agents/${encodeURIComponent(fixed.id)}/renew`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      const body = await res.json().catch(() => ({})) as { ok?: boolean; agent?: FixedAgentView; error?: string };
      if (!res.ok || !body.ok || !body.agent) throw new Error(body.error ?? `HTTP ${res.status}`);
      const updated = body.agent;
      if (fixed.direct.kind === 'local-opencode') markSessionArchived(fixed.direct.sessionId);
      this.fixedAgents = this.fixedAgents.map((item) => item.id === updated.id ? updated : item);
      await this.refresh();
      const key = this.fixedAgentKey(updated);
      if (key) this.select(key);
      this.lastMainSig = ''; this.lastListSig = '';
      this.renderList();
      this.renderMain();
      this.ctx.announce(tr('Contexto de {0} renovado; total acumulado preservado.', [updated.name]));
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível renovar o contexto do agente fixo.'));
    }
  }

  /** Mantém o aviso visível até o usuário dispensá-lo, inclusive fora de Conversas. */
  private observeCreditNotices(items: HubItem[]): void {
    for (const item of items) {
      if (item.kind !== 'fx' || item.task.state !== 'failed') continue;
      const error = this.lastProviderError(item.task);
      if (!error || diagnoseProviderError(error).kind !== 'credits') continue;
      const key = `${item.key}:${error.at ?? item.task.updatedAt ?? 0}`;
      this.recordCreditNotice(key, { workerId: item.worker.id, taskId: item.task.id, name: item.task.agentName || item.task.title });
    }
  }

  private recordCreditNotice(key: string, notice: { workerId?: string; taskId?: string; agentId?: string; name: string }): void {
    if (this.dismissedCredits.has(key) || this.creditNotices.has(key)) return;
    this.creditNotices.set(key, notice);
    this.renderCreditNotices();
  }

  private async pollCreditNotices(): Promise<void> {
    if (this.creditPollRunning) return;
    this.creditPollRunning = true;
    try {
      const workersBody = await this.cachedJson<{ workers?: FxWorker[] }>('/api/fx-workers');
      if (!workersBody) return;
      const workers = workersBody.workers ?? [];
      const groups = await Promise.all(workers.map(async worker => {
        try {
          const tasksBody = await this.cachedJson<{ tasks?: FxTask[] }>(`/api/fx-workers/${encodeURIComponent(worker.id)}/tasks`);
          if (!tasksBody) return [] as HubItem[];
          const tasks = (tasksBody.tasks ?? []).filter((task) => !this.isDirectorSession(worker.id, task.id));
          return tasks.map((task): HubItem => ({ key: `fx:${worker.id}:${task.id}`, kind: 'fx', worker, task }));
        } catch { return [] as HubItem[]; }
      }));
      this.observeCreditNotices(groups.flat());
    } catch { /* tenta novamente na próxima consulta */ }
    finally { this.creditPollRunning = false; }
  }

  private localCreditPollRunning = false;
  private async pollLocalCreditNotices(): Promise<void> {
    if (this.localCreditPollRunning) return;
    this.localCreditPollRunning = true;
    try {
      const agents = (this.ctx.store.snapshot?.agents ?? []).filter(agent =>
        agent.kind === 'main' && agent.provider === 'opencode' && !!agent.sessionId);
      for (let i = 0; i < agents.length; i += 4) {
        await Promise.all(agents.slice(i, i + 4).map(async agent => {
          try {
            const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId!)}/messages?limit=5`, { cache: 'no-store' });
            if (!res.ok) return;
            const { messages = [] } = await res.json() as { messages?: Array<{
              id?: string; type?: string; finish?: string; time?: { created?: number; completed?: number };
              error?: { type?: string; message?: string; status?: number };
            }> };
            for (const message of messages) {
              if (message.error) {
                if (diagnoseProviderError(message.error).kind === 'credits') {
                  const stamp = message.time?.completed ?? message.time?.created ?? message.id ?? 'unknown';
                  this.recordCreditNotice(`local:${agent.id}:${stamp}`, { agentId: agent.id, name: agent.name });
                }
                break;
              }
              if (message.type === 'user' || (message.type === 'assistant' && message.finish && !/error/i.test(message.finish))) break;
            }
          } catch { /* tenta novamente na próxima consulta */ }
        }));
      }
    } finally { this.localCreditPollRunning = false; }
  }

  private renderCreditNotices(): void {
    if (!this.creditNoticeHost) {
      this.creditNoticeHost = h('div', { class: 'ui-credit-notices', attrs: { 'aria-live': 'assertive' } });
      document.body.append(this.creditNoticeHost);
    }
    const rows = [...this.creditNotices].map(([key, notice]) => h('div', { class: 'ui-credit-notice', attrs: { role: 'alert' } },
      h('strong', { text: tr('Créditos insuficientes (402)') }),
      h('span', { text: notice.name }),
      h('button', { type: 'button', text: tr('Abrir conversa'), on: { click: () => {
        if (notice.workerId && notice.taskId) this.openTask(notice.workerId, notice.taskId);
        else if (notice.agentId) this.openAgent(notice.agentId);
      } } }),
      h('button', { type: 'button', text: '×', attrs: { 'aria-label': tr('Dispensar alerta') }, on: { click: () => {
        this.creditNotices.delete(key);
        this.dismissedCredits.add(key);
        try { localStorage.setItem('fx:credit-notices:dismissed:v1', JSON.stringify([...this.dismissedCredits].slice(-500))); } catch { /* armazenamento indisponível */ }
        this.renderCreditNotices();
      } } })));
    this.creditNoticeHost.replaceChildren(...rows);
  }

  private mainSignature(item: HubItem): string {
    if (item.kind === 'director') {
      const d = item.director;
 return `director:${d.id}:${d.updatedAt ?? 0}:${d.thread?.length ?? 0}:${(this.directorQueues[d.id] ?? []).map((q) => q.status).join(',')}:${(d.delegations ?? []).map((g) => `${g.id}:${g.status}:${g.waitingFor ?? ''}:${g.error ?? ''}`).join(',')}:${[...this.proposalFeedback].filter(([id]) => (d.delegations ?? []).some((g) => g.id === id)).map(([id, text]) => `${id}:${text}`).join(',')}`;
    }
    const found = this.delegationFor(item);
    const directorSig = found ? `${found.director.id}:${found.delegation.id}:${found.delegation.status}:${found.delegation.waitingFor ?? ''}:${found.delegation.error ?? ''}` : '';
    const fixed = this.fixedAgentForItem(item);
    const fixedSig = fixed ? `${fixed.id}:${fixed.totalCost}:${fixed.totalTokensIn}:${fixed.totalTokensOut}:${fixed.lastRenewal?.at ?? ''}` : '';
    if (item.kind === 'local') {
      const a = item.agent;
      return `local:${a.id}:${a.status}:${a.mode ?? ''}:${a.model ?? ''}:${a.title ?? ''}:${a.activity?.id ?? ''}:${a.recent.length}:${a.stats.costUSD ?? ''}:${a.stats.tokensIn ?? ''}:${a.stats.tokensOut ?? ''}:${fixedSig}:${localAgentBackgroundRunning(a, this.ctx.store.snapshot?.agents ?? []) ? 'bg' : ''}:${directorSig}`;
    }
    const t = item.task;
    return `fx:${item.worker.id}:${t.id}:${t.state}:${t.mode ?? ''}:${t.sessionId ?? ''}:${t.model ?? ''}:${t.provider ?? ''}:${t.effort ?? ''}:${t.free ?? ''}:${t.updatedAt ?? 0}:${t.events.length}:${t.sessionCost ?? ''}:${t.sessionTokensIn ?? ''}:${t.sessionTokensOut ?? ''}:${fixedSig}:${this.fxBackgroundRunning(t) ? 'bg' : ''}:${directorSig}`;
  }

  private selectedItem(): HubItem | undefined {
    return this.items.find((item) => item.key === this.selected);
  }

  private itemAt(item: HubItem): number {
    if (item.kind === 'director') return item.director.updatedAt || 0;
    return item.kind === 'local' ? (item.agent.lastEventAt || item.agent.startedAt || 0) : (item.task.updatedAt || 0);
  }

  /** Data/hora da última resposta/atividade do agente (sempre com fallback para o último evento conhecido). */
  private lastReplyAt(item: HubItem): number | undefined {
    if (item.kind === 'local') {
      const recent = item.agent.recent ?? [];
      for (let i = recent.length - 1; i >= 0; i--) {
        const activity = recent[i];
        if (activity.kind === 'respond' || activity.kind === 'ask' || activity.kind === 'done' || activity.kind === 'communicate') return activity.at;
      }
      return item.agent.lastEventAt || item.agent.startedAt || undefined;
    }
    if (item.kind === 'fx') {
      const events = item.task.events ?? [];
      for (let i = events.length - 1; i >= 0; i--) if (events[i].kind === 'answer') return events[i].at;
      return item.task.updatedAt || undefined;
    }
    const thread = item.director.thread ?? [];
    for (let i = thread.length - 1; i >= 0; i--) {
      const message = thread[i];
      if ((message.role === 'director' || message.role === 'agent') && message.at) return message.at;
    }
    return item.director.updatedAt || undefined;
  }

  /** Texto da última resposta/retorno, para o alerta de término mostrar prévia legível. */
  private lastReplyText(item: HubItem): string {
    if (item.kind === 'local') {
      const recent = item.agent.recent ?? [];
      for (let i = recent.length - 1; i >= 0; i--) {
        const activity = recent[i];
        if (activity.kind === 'respond' || activity.kind === 'ask' || activity.kind === 'done' || activity.kind === 'communicate') {
          return (activity.text ?? '').trim();
        }
      }
      return (recent.at(-1)?.text ?? '').trim();
    }
    if (item.kind === 'fx') {
      const events = item.task.events ?? [];
      for (let i = events.length - 1; i >= 0; i--) {
        if (events[i].kind === 'answer') return decodeAnswer(events[i].text || '').trim();
      }
      return (events.at(-1)?.text ?? '').trim();
    }
    const thread = item.director.thread ?? [];
    for (let i = thread.length - 1; i >= 0; i--) {
      const message = thread[i];
      if ((message.role === 'director' || message.role === 'agent') && message.text?.trim()) return message.text.trim();
    }
    return (thread.at(-1)?.text ?? '').trim();
  }

  private pendingAlertItems(): HubItem[] {
    return this.items.filter((item) => this.isFinishedUnverified(item));
  }

  /** Próximo alerta pendente diferente do atual (para avançar sem voltar à lista). */
  private nextAlertKey(current: string): string | null {
    const pending = this.pendingAlertItems();
    if (!pending.length) return null;
    const index = pending.findIndex((item) => item.key === current);
    if (index < 0) return pending[0].key;
    return pending[(index + 1) % pending.length]?.key ?? null;
  }

  /** Estado exibido na lista: Trabalhando / Aguardando (precisa de seguimento) / Ocioso. */
  private conversationState(item: HubItem): { key: string; label: string; title: string } {
    if (item.kind === 'director') {
      const delegations = item.director.delegations ?? [];
      const queue = this.directorQueues[item.director.id] ?? [];
      if (queue.some((q) => q.status === 'sending')) return { key: 'working', label: tr('Rodando'), title: tr('Enviando mensagem') };
      if (delegations.some((d) => ['dispatching', 'sent', 'working'].includes(d.status))) return { key: 'working', label: tr('Rodando'), title: tr('Diretor com delegação em andamento') };
      if (delegations.some((d) => d.status === 'queued')) return { key: 'waiting', label: tr('Na fila'), title: tr('Pedido guardado até a cota do agente voltar') };
      if (queue.some((q) => q.status === 'pending')) return { key: 'waiting', label: tr('Na fila'), title: tr('Mensagem na fila') };
      if (currentDirectorFailure(queue, item.director.thread ?? [])) return { key: 'failed', label: tr('Falhou'), title: tr('Falha no envio da mensagem') };
      if (currentDirectorProposal(delegations, item.director.thread ?? [])) return { key: 'waiting', label: tr('Aguardando'), title: tr('Aguardando você confirmar uma delegação') };
      if (currentDelegationFailure(delegations, item.director.thread ?? [])) return { key: 'failed', label: tr('Falhou'), title: tr('A tarefa falhou') };
      return { key: 'idle', label: tr('Ocioso'), title: tr('Ocioso — sem execução no momento') };
    }
    const raw = item.kind === 'local' ? item.agent.status : item.task.state;
    const background = item.kind === 'local'
      ? localAgentBackgroundRunning(item.agent, this.ctx.store.snapshot?.agents ?? [])
      : item.kind === 'fx' && this.fxBackgroundRunning(item.task);
    let waiting = raw === 'waiting';
    if (!waiting && item.kind === 'local' && (raw === 'idle' || raw === 'done')) {
      const last = item.agent.recent?.at(-1);
      if (last?.kind === 'ask') waiting = true;
    }
    if (!waiting && item.kind === 'fx' && raw === 'idle') {
      const last = item.task.events?.at(-1);
      if (last?.kind === 'permission') waiting = true;
    }
    if (waiting) return { key: 'waiting', label: tr('Aguardando'), title: tr('Aguardando você dar seguimento nesta conversa') };
    if (background) return { key: 'working', label: tr('Rodando'), title: tr('Ainda há atividade rodando em segundo plano') };
    if (raw === 'working' || raw === 'starting' || raw === 'shell') return { key: 'working', label: tr('Rodando'), title: tr('Rodando agora') };
    if (raw === 'failed') return { key: 'failed', label: tr('Falhou'), title: tr('A tarefa falhou') };
    if (raw === 'interrupted') return { key: 'interrupted', label: tr('Interrompido'), title: tr('Tarefa interrompida') };
    if (raw === 'offline') return { key: 'offline', label: tr('Offline'), title: tr('Sem contato') };
    return { key: 'idle', label: tr('Ocioso'), title: tr('Ocioso — sem execução no momento') };
  }

  /** Rótulo curto para abas e cabeçalho: Rodando / Terminou / Ocioso / Aguardando. */
  private headlineState(item: HubItem): { label: string; cls: string } {
    const state = this.conversationState(item);
    if (state.key === 'working') return { label: tr('Rodando'), cls: 'working' };
    if (state.key === 'failed') return { label: state.label, cls: 'failed' };
    if (this.isFinishedUnverified(item)) return { label: tr('Terminou'), cls: 'finished' };
    if (state.key === 'idle') return { label: tr('Ocioso'), cls: 'idle' };
    if (state.key === 'waiting') return { label: tr('Aguardando'), cls: 'waiting' };
    return { label: state.label, cls: state.key };
  }

  /** Quando o CEO pede resumo, reforça o formato curto e estruturado para o agente. */
  private promptWithStyle(text: string): string {
    const wantsSummary = /(resuma|resumir|resumo|seja breve|mais curto|curto|direto ao ponto|sintetiz|em poucas linhas)/i.test(text);
    if (!wantsSummary) return text;
    return `${text}\n\n[FORMATO OBRIGATÓRIO] Responda em até 8 linhas, começando pela conclusão. Mantenha FX_STATUS=OK ou FX_STATUS=ERRO sozinho na primeira linha. Depois, se houver estrutura, separe cada seção com uma linha em branco e use os títulos Resumo, Entregas/arquivos, Riscos e pendências e Próximo passo; coloque o conteúdo abaixo do título e use marcadores para vários itens. Não junte todas as seções em uma única linha. Não repita logs, comandos, código, listas de colunas nem traceback; o processo já fica visível em Etapas.`;
  }

  /** Apresenta relatórios do agente em seções; respostas livres continuam em Markdown. */
  private renderAssistantResponse(text: string): DocumentFragment {
    const labels = [
      { label: 'Resumo', cls: 'summary' }, { label: 'Entregas/arquivos', cls: 'delivery' },
      { label: 'Riscos e pendências', cls: 'risk' }, { label: 'Próximo passo', cls: 'next' },
    ];
    const sections: Array<{ label: string; cls: string; lines: string[] }> = [];
    const intro: string[] = [];
    let status = '';
    let fenced = false;
    for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      const marker = !fenced && /^\s*FX_STATUS=(OK|ERRO)\s*$/i.exec(line);
      if (marker) { status = marker[1].toUpperCase(); continue; }
      const heading = !fenced && /^\s*(?:#{1,6}\s*)?(?:\*\*)?(Resumo|Entregas\/arquivos|Riscos e pendências|Próximo passo)(?:\*\*)?\s*:(?:\*\*)?\s*(.*)$/i.exec(line);
      if (heading) {
        const entry = labels.find((item) => item.label.toLowerCase() === heading[1].toLowerCase())!;
        sections.push({ ...entry, lines: heading[2] ? [heading[2]] : [] });
      } else (sections.at(-1)?.lines ?? intro).push(line);
    }
    if (sections.length < 2 && !status) return renderMarkdown(text);
    const fragment = document.createDocumentFragment();
    const report = h('div', { class: 'ui-hub__report' });
    if (status) report.append(h('span', { class: `ui-hub__report-status ${status === 'OK' ? 'is-ok' : 'is-error'}`,
      text: status === 'OK' ? `✓ ${tr('Concluído')}` : `⚠ ${tr('Falhou')}` }));
    if (intro.join('\n').trim()) report.append(renderMarkdown(intro.join('\n').trim()));
    for (const section of sections) {
      const content = section.lines.join('\n').trim();
      if (!content) continue;
      const area = h('div', { class: 'ui-hub__report-content' });
      const lines = content.split('\n').map((line) => line.trim()).filter(Boolean);
      // Linhas de prosa separadas pelo agente viram itens legíveis; listas e código mantêm o Markdown.
      const plainLines = lines.length > 1 && !lines.some((line) => /^(?:```|~~~|#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\|)/.test(line));
      if (plainLines) {
        area.append(renderMarkdown(lines[0]));
        const list = h('ul', { class: 'ui-hub__report-list' });
        for (const line of lines.slice(1)) {
          const item = h('li', {});
          item.append(renderMarkdown(line));
          list.append(item);
        }
        area.append(list);
      } else area.append(renderMarkdown(content));
      report.append(h('section', { class: `ui-hub__report-section is-${section.cls}` },
        h('strong', { class: 'ui-hub__report-title', text: tr(section.label) }), area));
    }
    fragment.append(report);
    return fragment;
  }

  private stripStyleDirective(text: string): string {
    return text.replace(/\n\n\[FORMATO OBRIGATÓRIO\][\s\S]*$/i, '').trim();
  }

  private replyClock(at: number): string {
    const d = new Date(at);
    const p = (value: number): string => String(value).padStart(2, '0');
    return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  private currentOpenProjects(): OfficeProject[] {
    try { return loadOpenProjects(localStorage); } catch { return []; }
  }

  /** Nome humano canônico: `agent.name` do servidor para locais, `task.agentName` para Workers. */
  private agentName(item: HubItem): string {
    if (item.kind === 'director') return item.director.name;
    return item.kind === 'local'
      ? (item.agent.name.trim() || 'Agente')
      : workerAgentName(item.task, item.worker.id);
  }

  private taskTitle(item: HubItem): string {
    if (item.kind === 'director') return `${tr('Diretor do')} ${this.dirPc(item.director).label}`;
    return item.kind === 'local' ? localAgentTask(item.agent) : workerAgentTask(item.task);
  }

  private dirPc(director: HubDirector): ReturnType<typeof pcVisual> {
    return pcVisual(director.pc ?? '', director.pcName ?? director.name);
  }

  /** Item de PC na Conversas com o mesmo rótulo curto usado nos cartões e abas. */
  private pcOf(item: HubItem): ReturnType<typeof pcVisual> {
    if (item.kind === 'director') return this.dirPc(item.director);
    return item.kind === 'local'
      ? pcVisual('local', 'NOTEBOOK')
      : pcVisual(item.worker.id, item.worker.name);
  }

  /** Delegação da Diretoria ligada a este agente (a mais ativa/recente primeiro). */
  private delegationFor(item: HubItem): { director: HubDirector; delegation: HubDelegation } | undefined {
    if (item.kind === 'director') return undefined;
    const matches: Array<{ director: HubDirector; delegation: HubDelegation }> = [];
    for (const director of this.directors) {
      for (const delegation of director.delegations ?? []) {
        if (item.kind === 'fx') {
          const linkedTask = delegation.mirroredToTaskId || delegation.taskId;
          if (!linkedTask || linkedTask !== item.task.id) continue;
          if (delegation.workerId && delegation.workerId !== item.worker.id) continue;
        } else {
          if (delegation.targetKind === 'fx') continue;
          const sessionId = item.agent.sessionId;
          const byAgent = !!delegation.agentId && delegation.agentId === item.agent.id;
          const bySession = !!sessionId && (delegation.sessionId === sessionId || delegation.threadId === sessionId);
          if (!byAgent && !bySession) continue;
        }
        matches.push({ director, delegation });
      }
    }
    const rank = (status: string): number => {
      if (status === 'working') return 0;
      if (status === 'sent') return 1;
      if (status === 'proposed' || status === 'queued') return 2;
      if (status === 'done') return 3;
      if (status === 'failed') return 4;
      return 5;
    };
    matches.sort((a, b) => rank(a.delegation.status) - rank(b.delegation.status) || (b.delegation.createdAt ?? 0) - (a.delegation.createdAt ?? 0));
    return matches[0];
  }

  /** A mesma sessão pode receber vários pedidos. Cada encaminhamento mantém seu próprio estado. */
  private effectiveDelegationStatus(_item: HubItem, delegation: HubDelegation): string {
    return delegation.status;
  }

  private delegationStatusLabel(status: string): string {
    if (status === 'proposed') return tr('aguardando confirmação');
    if (status === 'queued') return tr('na fila, sem cota');
    if (status === 'dispatching') return tr('Enviando');
    if (status === 'sent') return tr('enviada');
    if (status === 'working') return tr('em andamento');
    if (status === 'done') return tr('concluída');
    if (status === 'failed') return tr('falhou');
    if (status === 'cancelled') return tr('cancelada');
    return status;
  }

  private openDirector(directorId: string, edit = false): void {
    this.close();
    openDirectorPanel(window, directorId, edit);
  }

  private async confirmDirectorProposal(directorId: string, delegationId: string): Promise<void> {
    const result = await confirmDirectorDelegation(directorId, delegationId);
    if (!result.ok) this.ctx.announce(result.error);
    await this.refresh();
    const current = this.directors.find((director) => director.id === directorId)?.delegations?.find((delegation) => delegation.id === delegationId);
    // Se o cartão já mudou de estado (fila, envio ou falha), o próprio cartão mostra o motivo.
    if (!result.ok && current && !current.waitingFor && current.status === 'proposed' && current.error === undefined) {
      this.proposalFeedback.set(delegationId, result.error);
    } else {
      this.proposalFeedback.delete(delegationId);
    }
    this.lastListSig = '';
    this.lastMainSig = '';
    this.renderList();
    this.renderMain();
  }

  private async cancelDirectorProposal(directorId: string, delegationId: string): Promise<void> {
    const result = await cancelDirectorDelegation(directorId, delegationId);
    if (!result.ok) {
      this.proposalFeedback.set(delegationId, result.error);
      this.ctx.announce(result.error);
    } else {
      this.proposalFeedback.delete(delegationId);
    }
    await this.refresh();
    this.lastListSig = '';
    this.lastMainSig = '';
    this.renderList();
    this.renderMain();
  }

  /** Faixa da Diretoria no topo da conversa aberta (quando o agente executa uma delegação). */
  private directorStrip(itemKey: string): HTMLElement | null {
    const item = this.items.find((entry) => entry.key === itemKey);
    const found = item ? this.delegationFor(item) : undefined;
    if (!item || !found) return null;
    const { director, delegation } = found;
    const effective = this.effectiveDelegationStatus(item, delegation);
    const status = this.delegationStatusLabel(effective);
    return h('div', { class: `ui-hub__conv-director is-${effective}` },
      h('div', { class: 'ui-hub__conv-director-copy' },
        h('strong', { text: `${tr('Diretoria')} · ${director.name}` }),
        h('span', { text: `${status}${delegation.projectName ? ` · ${delegation.projectName}` : ''}` })),
      h('button', {
        class: 'ui-hub__conv-director-open', type: 'button', text: tr('Abrir na Diretoria'),
        title: tr('Abrir o chat de {0} na Diretoria', [director.name]),
        on: { click: () => this.openDirector(director.id) },
      }));
  }

  private itemProject(item: HubItem, openProjects = this.currentOpenProjects()): { pc: string; path: string; name: string; key: string } | undefined {
    if (item.kind === 'director') return undefined;
    const pc = item.kind === 'local' ? 'local' : item.worker.id;
    const path = item.kind === 'local' ? item.agent.roomId : item.task.project;
    if (!path) return undefined;
    const name = resolveProjectLabel(pc, path, { rooms: this.ctx.store.snapshot?.rooms, openProjects });
    return { pc, path, name, key: projectKey(pc, path) };
  }

  private loadProjectOpen(): void {
    try {
      const raw = JSON.parse(localStorage.getItem('fx:hub-project-open:v1') ?? '{}') as Record<string, unknown>;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      for (const [key, value] of Object.entries(raw)) if (typeof value === 'boolean') this.projectOpen.set(key, value);
    } catch { /* preferência opcional */ }
  }

  private saveDirectorsOpen(): void {
    try { localStorage.setItem('fx:hub-directors-open:v1', String(this.directorsOpen)); } catch { /* preferência opcional */ }
  }

  private saveProjectOpen(): void {
    try {
      const data: Record<string, boolean> = {};
      for (const [key, value] of this.projectOpen) data[key] = value;
      localStorage.setItem('fx:hub-project-open:v1', JSON.stringify(data));
    } catch { /* preferência opcional */ }
  }

  private loadVerified(): void {
    try {
      const raw = JSON.parse(localStorage.getItem('fx:hub-verified:v1') ?? 'null') as { initialized?: unknown; verified?: Record<string, unknown> } | null;
      if (!raw || typeof raw !== 'object') return;
      this.verifiedInitialized = raw.initialized === true;
      for (const [key, value] of Object.entries(raw.verified ?? {})) {
        if (typeof value === 'number' && Number.isFinite(value)) this.verifiedAt.set(key, value);
      }
    } catch { /* preferência opcional */ }
  }

  private saveVerified(): void {
    try {
      const verified: Record<string, number> = {};
      for (const [key, value] of this.verifiedAt) verified[key] = value;
      localStorage.setItem('fx:hub-verified:v1', JSON.stringify({ initialized: true, verified }));
      this.verifiedInitialized = true;
    } catch { /* preferência opcional */ }
  }

  private loadKeptInMain(): string[] {
    try {
      const parsed = JSON.parse(localStorage.getItem('fx:hub-kept-main:v1') ?? '[]') as unknown;
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
    } catch { return []; }
  }

  private saveKeptInMain(): void {
    try { localStorage.setItem('fx:hub-kept-main:v1', JSON.stringify([...this.keptInMain])); } catch { /* opcional */ }
  }

  /** Primeira execução: considera o que já existia como verificado para não acender avisos antigos. */
  private ensureVerifiedBaseline(): void {
    if (this.verifiedInitialized) return;
    for (const item of this.items) {
      if (!this.verifiedAt.has(item.key)) this.verifiedAt.set(item.key, this.lastReplyAt(item) ?? 0);
    }
    this.saveVerified();
  }

  private isFinishedUnverified(item: HubItem): boolean {
    if (item.kind !== 'director' && this.isEmptyItem(item)) return false;
    if (this.conversationState(item).key !== 'idle') return false;
    const last = this.lastReplyAt(item);
    if (!last) return false;
    const verified = this.verifiedAt.get(item.key);
    if (verified === undefined) return true;
    return last > verified;
  }

  private pendingVerificationCount(): number {
    let total = 0;
    for (const item of this.items) if (this.isFinishedUnverified(item)) total += 1;
    return total;
  }

  private verifyItem(key: string): void {
    const item = this.items.find((entry) => entry.key === key);
    if (!item) return;
    // Verificar só limpa o alerta: o agente continua na lista do PC e em "Abertos" (inclusive após F5).
    this.verifiedAt.set(key, this.lastReplyAt(item) ?? Date.now());
    this.saveVerified();
    this.keptInMain.add(key);
    this.saveKeptInMain();
    this.ctx.announce(tr('Conversa de {0} marcada como verificada.', [this.agentName(item)]));
    this.updateConversationsBadge(this.pendingVerificationCount());
    this.lastListSig = '';
    this.lastMainSig = '';
    this.renderList();
    this.renderMain();
  }

  /** Detecta conversas que acabaram de terminar e toca o sino de alerta (uma vez por resposta nova). */
  private trackFinished(): void {
    const current = new Set<string>();
    for (const item of this.items) {
      if (!this.isFinishedUnverified(item)) continue;
      current.add(`${item.key}@${this.lastReplyAt(item) ?? 0}`);
    }
    if (this.announcedFinished === null) {
      this.announcedFinished = current;
      return;
    }
    let fresh = false;
    for (const entry of current) if (!this.announcedFinished.has(entry)) fresh = true;
    this.announcedFinished = current;
    if (fresh && !this.nativeCompletionSound) this.finishChime.play();
  }

  private updateConversationsBadge(total: number): void {
    if (total > 0) {
      if (!this.badgeEl) {
        this.badgeEl = h('span', { class: 'ui-hub__button-badge', attrs: { 'aria-label': tr('{0} conversa(s) para verificar', [total]) } });
        this.button.append(this.badgeEl);
      }
      this.badgeEl.textContent = total > 99 ? '99+' : `⚠ ${total}`;
      this.badgeEl.hidden = false;
    } else if (this.badgeEl) {
      this.badgeEl.hidden = true;
    }
  }

  private loadFavorites(): string[] {
    try {
      const parsed = JSON.parse(localStorage.getItem('fx:hub-favorites') ?? '[]') as unknown;
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
    } catch { return []; }
  }

  private saveFavorites(): void {
    try { localStorage.setItem('fx:hub-favorites', JSON.stringify([...this.favorites])); } catch { /* opcional */ }
  }

  private toggleFavorite(key: string): void {
    if (this.favorites.has(key)) this.favorites.delete(key); else this.favorites.add(key);
    this.saveFavorites();
    this.renderList();
  }

  private isEmptyItem(item: HubItem): boolean {
    if (item.kind === 'director') return false;
    if (item.kind === 'local') return /^New session\b/i.test(item.agent.title ?? '') && item.agent.recent.length === 0;
    return item.task.events.length === 0 && /^New session\b/i.test(item.task.title ?? '');
  }

  /** Tarefa Worker ociosa cuja última resposta avisou que o processo continua em segundo plano. */
  private fxBackgroundRunning(task: FxTask): boolean {
    return workerTaskBackgroundRunning(task);
  }

  private isRunningItem(item: HubItem): boolean {
    if (item.kind === 'director') {
      return (item.director.delegations ?? []).some((d) => ['sent', 'working'].includes(d.status))
        || (this.directorQueues[item.director.id] ?? []).some((q) => q.status === 'sending');
    }
    return item.kind === 'local'
      ? ['starting', 'working', 'waiting', 'shell'].includes(item.agent.status)
        || localAgentBackgroundRunning(item.agent, this.ctx.store.snapshot?.agents ?? [])
      : ['starting', 'working', 'waiting'].includes(item.task.state) || this.fxBackgroundRunning(item.task);
  }

  private summaryOf(item: HubItem): string {
    if (item.kind === 'director') {
      return (item.director.thread ?? []).slice(-6).map((message) => message.text).filter(Boolean).join(' | ').slice(0, 1_500);
    }
    if (item.kind === 'local') {
      return [item.agent.title ?? item.agent.name, ...item.agent.recent.slice(-4).map((event) => event.text)].filter(Boolean).join(' | ').slice(0, 1_500);
    }
    const turns = this.buildTurns(item.task).slice(-2);
    return [item.task.title, ...turns.flatMap((turn) => [turn.user.text, ...turn.answers.map((answer) => answer.text)])].filter(Boolean).join(' | ').slice(0, 1_500);
  }

  private useAsContext(item: HubItem): void {
    const name = this.agentName(item);
    const task = this.taskTitle(item);
    const label = `${name} (${task})`;
    this.pendingContext = `Conversa anterior "${label}": ${this.summaryOf(item)}`;
    this.ctx.announce(tr('Contexto de “{0}” será usado na próxima mensagem.', [name]));
  }

  private async bulkArchive(path: string, items: HubItem[]): Promise<void> {
    const name = items[0] ? (this.itemProject(items[0])?.name ?? path) : path;
    if (!window.confirm(tr('Arquivar/remover as conversas antigas de “{0}”? O histórico local é arquivado; tarefas antigas de Worker são removidas da lista.', [name]))) return;
    const cutoff = Date.now() - 24 * 60 * 60_000;
    let changed = 0;
    for (const item of items) {
      if (this.favorites.has(item.key) || this.isRunningItem(item) || this.itemAt(item) >= cutoff) continue;
      try {
        if (item.kind === 'local' && item.agent.sessionId) {
          const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(item.agent.sessionId)}/archive`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
          if (res.ok) changed += 1;
        } else if (item.kind === 'fx') {
          const res = await fetch(`/api/fx-workers/${encodeURIComponent(item.worker.id)}/tasks/${encodeURIComponent(item.task.id)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}' });
          if (res.ok) changed += 1;
        }
      } catch { /* segue as outras */ }
    }
    this.ctx.announce(tr('{0} conversa(s) antiga(s) arquivada(s)/removida(s).', [changed]));
    await this.refresh();
  }

  /** Salva no master o índice por projeto que alimenta o contexto das conversas. */
  private async syncMemory(): Promise<void> {
    const needSummary = this.items
      .filter((item): item is Extract<HubItem, { kind: 'local' }> => item.kind === 'local' && !!item.agent.sessionId && !this.localSummaryCache.has(item.agent.id) && item.agent.recent.length === 0)
      .slice(0, 12);
    await Promise.all(needSummary.map(async (item) => {
      try {
        const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(item.agent.sessionId)}/messages?limit=12`, { cache: 'no-store' });
        if (!res.ok) return;
        const body = (await res.json().catch(() => ({}))) as { messages?: Array<{ content?: Array<{ type?: string; text?: string }> }> };
        const text = (body.messages ?? []).flatMap((message) => (message.content ?? []).flatMap((part) => part.type === 'text' && part.text ? [part.text] : [])).join(' | ').slice(0, 1_500);
        this.localSummaryCache.set(item.agent.id, text);
      } catch { /* sem mensagens: fica o título */ }
    }));
    const rows: Array<{ id: string; kind: 'local' | 'fx'; workerId?: string; taskId?: string; sessionId?: string; project: string; projectName: string; title: string; engine?: string; model?: string; updatedAt: number; summary: string }> = [];
    for (const item of this.items) {
      const project = this.itemProject(item);
      if (!project) continue;
      if (item.kind === 'local') {
        const agent = item.agent;
        rows.push({
          id: item.key, kind: 'local', sessionId: agent.sessionId,
          project: project.path, projectName: project.name,
          title: agent.title || agent.name, engine: agent.provider,
          ...(agent.model ? { model: agent.model } : {}),
          updatedAt: this.itemAt(item),
          summary: this.localSummaryCache.get(agent.id) ?? agent.recent.slice(-4).map((event) => event.text).join(' | ').slice(0, 1_500),
        });
      } else if (item.kind === 'fx') {
        const task = item.task;
        const turns = this.buildTurns(task).slice(-2);
        const summary = turns.flatMap((turn) => [`Você: ${turn.user.text}`, ...turn.answers.map((answer) => `Agente: ${answer.text}`)]).join(' | ').slice(0, 1_500);
        rows.push({
          id: item.key, kind: 'fx', workerId: item.worker.id, taskId: task.id,
          ...(task.sessionId ? { sessionId: task.sessionId } : {}),
          project: project.path, projectName: project.name, title: task.title,
          ...(task.engine ? { engine: task.engine } : {}), ...(task.model ? { model: task.model } : {}),
          updatedAt: this.itemAt(item), summary,
        });
      }
    }
    const signature = rows.map((row) => `${row.id}:${row.updatedAt}`).join('|');
    if (signature === this.memorySig) return;
    this.memorySig = signature;
    try {
      await fetch('/api/memory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversations: rows }) });
    } catch { /* memória é auxiliar: não impede a conversa */ }
  }


  /** Linha viva de atividade: contadores do turno + barra animada enquanto o agente roda. */
  private activityStrip(): HTMLElement {
    return h('div', { class: 'ui-hub__activity', hidden: true },
      h('span', { class: 'ui-hub__activity-dot', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'ui-hub__activity-text', role: 'status', attrs: { 'aria-live': 'polite' } }),
      h('span', { class: 'ui-hub__activity-bar', attrs: { 'aria-hidden': 'true' } }, h('i')));
  }

  private setActivity(el: HTMLElement, counts: ActivityCounts, running: boolean): void {
    const num = (value: number, one: string, many: string): string => value ? `${value} ${tr(value === 1 ? one : many)}` : '';
    const parts = [
      num(counts.commands, 'comando', 'comandos'),
      num(counts.edits, 'edição', 'edições'),
      num(counts.thoughts, 'pensamento', 'pensamentos'),
      num(counts.reads, 'leitura', 'leituras'),
    ].filter(Boolean);
    el.hidden = !running && !parts.length;
    el.classList.toggle('is-running', running);
    const text = el.querySelector<HTMLElement>('.ui-hub__activity-text');
    if (text) setText(text, parts.length ? parts.join(' · ') : (running ? tr('Trabalhando…') : ''));
  }

  private renderList(): void {
    const openProjects = this.currentOpenProjects();
    const rooms = this.ctx.store.snapshot?.rooms ?? [];
    const query = normalizeConversationSearch(this.searchInput.value);
    const matches = (text: string): boolean => !query || normalizeConversationSearch(text).includes(query);
    const pendingTotal = this.pendingVerificationCount();
    const itemName = (item: HubItem): string => this.agentName(item);
    const itemTask = (item: HubItem): string => this.taskTitle(item);
    const projectOf = (item: HubItem): { pc: string; path: string; name: string; key: string } => this.itemProject(item, openProjects) ?? {
      pc: item.kind === 'local' ? 'local' : item.kind === 'director' ? (item.director.pc ?? '') : item.worker.id,
      path: '',
      name: item.kind === 'director' ? tr('Diretoria') : tr('Sem projeto'),
      key: item.kind === 'director' ? item.key : `${item.kind === 'local' ? 'local' : item.worker.id}:__none`,
    };
    const itemText = (item: HubItem): string => {
      const project = projectOf(item);
      const pc = this.pcOf(item);
      const status = item.kind === 'local' ? item.agent.status : item.kind === 'director' ? (this.isRunningItem(item) ? 'working' : 'idle') : item.task.state;
      const found = this.delegationFor(item);
      const fixed = this.fixedAgentForItem(item);
      const directorText = found ? `Diretoria ${found.director.name} ${this.delegationStatusLabel(this.effectiveDelegationStatus(item, found.delegation))}` : item.kind === 'director' ? 'Diretoria Diretor' : '';
      return `${itemName(item)} ${itemTask(item)} ${project.name} ${project.path} ${pc.label} ${pc.full} ${status} ${directorText} ${fixed ? 'fixo' : ''}`;
    };
    const row = (item: HubItem): HTMLElement => {
      const active = item.key === this.selected;
      const name = itemName(item);
      const task = itemTask(item);
      const project = projectOf(item);
      const pc = this.pcOf(item);
      const found = this.delegationFor(item);
      const fixed = this.fixedAgentForItem(item);
      const isDirector = item.kind === 'director';
      const status = item.kind === 'local' ? item.agent.status : item.kind === 'director' ? (this.isRunningItem(item) ? 'working' : 'idle') : item.task.state;
      const mode = isDirector ? '' : item.kind === 'fx'
        ? (item.task.mode === 'plan' ? tr('Planejar') : tr('Executar'))
        : (item.agent.mode === 'plan' ? tr('Planejar') : item.agent.mode === 'build' ? tr('Executar') : '');
      const engine = isDirector
        ? (item.director.engine === 'claude' ? 'CLAUDE' : item.director.engine === 'codex' ? 'CODEX' : 'OPENCODE')
        : item.kind === 'local'
          ? (item.agent.provider === 'codex' ? 'CODEX' : item.agent.provider === 'opencode' ? 'OPENCODE' : '')
          : (item.task.engine === 'codex' || item.task.provider === 'codex' ? 'CODEX'
            : item.task.engine === 'claude' || item.task.provider === 'claude' ? 'CLAUDE' : 'OPENCODE');
      const cost = isDirector ? undefined : item.kind === 'local' ? item.agent.stats.costUSD : item.task.sessionCost ?? item.task.cost;
      const meta = [stateLabel(status), mode, engine, typeof cost === 'number' && cost > 0 ? `≈ ${formatUSD(cost)}` : ''].filter(Boolean).join(' · ');
      const effectiveDelegation = found ? this.effectiveDelegationStatus(item, found.delegation) : '';
      const delegationText = found ? `${tr('Diretoria')} · ${found.director.name} · ${this.delegationStatusLabel(effectiveDelegation)}` : isDirector ? tr('Diretor — abre a conversa com a Diretoria') : '';
      const favorite = this.favorites.has(item.key);
      const lastReply = this.lastReplyAt(item);
      const stateInfo = this.conversationState(item);
      const unverified = this.isFinishedUnverified(item);
      const preview = this.verifyOnly && unverified
        ? (plainPreviewText(this.lastReplyText(item)) || tr('Abra a conversa para ler a resposta.'))
        : '';
      return h('button', {
        class: `ui-hub__agent${active ? ' is-on' : ''}${stateInfo.key === 'waiting' ? ' is-waiting' : ''}${unverified ? ' is-unverified' : ''}`,
        type: 'button',
        attrs: { role: 'listitem', title: `${name} · ${stateInfo.label}\n${task}\n${meta}${delegationText ? `\n${delegationText}` : ''}` },
        on: { click: () => { this.select(item.key); this.renderList(); this.renderMain(); } },
      },
        h('span', { class: `ui-hub__dot is-${stateInfo.key}` }),
        h('span', { class: 'ui-hub__agent-copy' },
          h('span', { class: 'ui-hub__agent-top' },
            h('strong', { text: name }),
            fixed ? h('span', { class: 'ui-hub__agent-fixed', text: tr('Fixo'), title: tr('Agente fixo com contexto renovável') }) : null,
            lastReply
              ? h('span', {
                  class: 'ui-hub__agent-last',
                  text: this.replyClock(lastReply),
                  title: `${tr('Última resposta')}: ${stamp(lastReply)}`,
                })
              : null,
            isDirector
              ? h('span', { class: 'ui-hub__agent-director is-proposed', text: `♛ ${tr('Diretor')}`, title: delegationText })
              : found
                ? h('span', {
                    class: `ui-hub__agent-director is-${effectiveDelegation}`,
                    text: `♛ ${found.director.name} · ${this.delegationStatusLabel(effectiveDelegation)}`,
                    title: delegationText,
                  })
                : null),
          h('span', { class: 'ui-hub__agent-meta' },
            h('span', {
              class: `ui-hub__pc-tag is-${pc.tone}`,
              text: pc.label,
              title: `${tr('Computador')}: ${pc.full}`,
            }),
            h('span', {
              class: `ui-hub__state-tag is-${stateInfo.key}`,
              text: stateInfo.label,
              title: stateInfo.title,
            }),
            unverified
              ? h('span', {
                  class: 'ui-hub__attention-tag',
                  text: `⚠ ${tr('Terminou')}`,
                  title: tr('Resposta nova — aguardando sua verificação'),
                })
              : null),
          h('span', { class: 'ui-hub__agent-task', text: `${tr('Tarefa')}: ${task}`, title: task }),
          preview
            ? h('span', {
                class: 'ui-hub__agent-preview',
                text: preview.length > 260 ? `${preview.slice(0, 260)}…` : preview,
                title: preview,
              })
            : null,
          h('span', {
            class: 'ui-hub__agent-folder',
            text: `${tr('Pasta')}: ${isDirector ? tr('Diretoria') : project.path ? folderName(project.path) : tr('Sem pasta')}`,
            title: isDirector ? tr('Diretoria') : project.path || tr('Sem pasta'),
          })),
        h('span', {
          class: `ui-hub__star${favorite ? ' is-on' : ''}`, text: favorite ? '★' : '☆',
          attrs: { role: 'button', tabindex: '0', 'aria-label': favorite ? tr('Desafixar') : tr('Fixar na lista principal') },
          on: { click: (event: Event) => { event.stopPropagation(); this.toggleFavorite(item.key); } },
        }),
        this.view === 'history'
          ? h('span', {
              class: 'ui-hub__use', text: tr('Usar'),
              attrs: { role: 'button', tabindex: '0', 'aria-label': tr('Usar como contexto') },
              on: { click: (event: Event) => { event.stopPropagation(); this.useAsContext(item); } },
            })
          : null);
    };
    const bar = h('div', { class: 'ui-hub__listbar' },
      h('button', {
        class: `ui-hub__viewbtn${this.view === 'main' ? ' is-on' : ''}`, type: 'button', text: tr('Abertos'),
        title: tr('Projetos abertos no Escritório (e agentes ativos/fixados fora deles)'),
        on: { click: () => { this.view = 'main'; this.renderList(); } },
      }),
      h('button', {
        class: `ui-hub__viewbtn${this.view === 'history' ? ' is-on' : ''}`, type: 'button', text: tr('Histórico'),
        title: tr('Todos os agentes e projetos recentes'),
        on: { click: () => { this.view = 'history'; this.renderList(); } },
      }),
      h('button', {
        class: `ui-hub__viewbtn ui-hub__viewbtn--director${this.directorOnly ? ' is-on' : ''}`, type: 'button',
        text: `♛ ${tr('Delegações')}`, title: tr('Mostrar somente agentes ligados a delegações da Diretoria'),
        attrs: { 'aria-pressed': String(this.directorOnly) },
        on: { click: () => { this.view = 'delegations'; this.renderList(); } },
      }),
      h('button', {
        class: `ui-hub__viewbtn ui-hub__viewbtn--verify${this.verifyOnly ? ' is-on' : ''}`, type: 'button',
        text: `⚠ ${tr('Para verificar')}${pendingTotal ? ` (${pendingTotal})` : ''}`,
        title: tr('Mostrar somente conversas terminadas que ainda aguardam sua verificação'),
        attrs: { 'aria-pressed': String(this.verifyOnly) },
        on: { click: () => { this.view = 'verify'; this.renderList(); } },
      }));
    const openKeys = new Set(openProjects.map((project) => projectKey(project.pc, project.path)));
    const inOpenProject = (item: HubItem): boolean => {
      const project = this.itemProject(item, openProjects);
      return !!project && openKeys.has(project.key);
    };
    // Em "Abertos": uma conversa que apareceu (ativa, projeto aberto, fixada ou selecionada) continua visível
    // depois de terminar; só sai da lista quando o usuário arquiva/apaga/fecha (controle manual).
    const showInMain = (item: HubItem): boolean => {
      if (this.keptInMain.has(item.key)) return true;
      const show = inOpenProject(item) || this.favorites.has(item.key) || this.isRunningItem(item) || item.key === this.selected;
      if (show) {
        this.keptInMain.add(item.key);
        this.saveKeptInMain();
      }
      return show;
    };
    const base = this.items.filter((item) => {
      if (item.kind === 'director' || this.isEmptyItem(item)) return false;
      return conversationVisible(this.view, {
        main: this.view === 'main' && showInMain(item),
        delegated: !!this.delegationFor(item),
        verify: this.isFinishedUnverified(item),
        selected: item.key === this.selected,
      });
    });
    const directorItems = this.directorOnly
      ? []
      : this.items.filter((item): item is Extract<HubItem, { kind: 'director' }> => item.kind === 'director'
        && (!this.verifyOnly || this.isFinishedUnverified(item) || item.key === this.selected)
        && (!query || matches(itemText(item))));
    if (this.directorOnly && !base.length) {
      this.list.replaceChildren(bar, h('p', { class: 'ui-hub__empty', text: tr('Nenhuma delegação da Diretoria no momento.') }));
      return;
    }
    if (this.verifyOnly && !base.length && !directorItems.length) {
      this.list.replaceChildren(bar, h('p', { class: 'ui-hub__empty', text: tr('Nenhuma conversa aguardando verificação.') }));
      return;
    }
    const pcList: Array<{ id: string; name: string; online: boolean; raw?: string }> = [
      { id: 'local', name: 'NOTEBOOK', online: true },
      ...this.workers.map((worker) => ({ id: worker.id, name: pcDisplayName(worker.id, worker.name), online: worker.status === 'online', raw: worker.name })),
    ];
    interface ListGroup { path: string; name: string; items: HubItem[]; at: number; order: number; openOrder: number }
    const itemOrder = (item: HubItem): number => this.stableOrder.get(item.key) ?? Number.MAX_SAFE_INTEGER;
    directorItems.sort((a, b) => itemOrder(a) - itemOrder(b));
    const alertTag = (count: number, title: string): HTMLElement | null => count > 0
      ? h('span', { class: 'ui-hub__pc-alert', text: `⚠ ${count}`, title })
      : null;
    const nodes: HTMLElement[] = [bar];
    if (directorItems.length) {
      const pendingDirectors = directorItems.filter((item) => this.isFinishedUnverified(item)).length;
      const directorsBody = h('div', { class: 'ui-hub__director-list' }, ...directorItems.map(row));
      const directorsShown = this.directorsOpen || this.verifyOnly || (!!query && directorItems.length > 0);
      directorsBody.hidden = !directorsShown;
      const directorsCaret = h('span', { class: `ui-hub__caret${directorsShown ? ' is-open' : ''}`, text: '▸', attrs: { 'aria-hidden': 'true' } });
      const directorsHead = h('button', {
        class: 'ui-hub__pc-head ui-hub__pc-toggle is-director',
        type: 'button',
        attrs: { 'aria-expanded': String(directorsShown), title: tr('Mostrar/ocultar diretores') },
        on: {
          click: () => {
            this.directorsOpen = directorsBody.hidden === true;
            this.saveDirectorsOpen();
            directorsBody.hidden = !this.directorsOpen;
            section.classList.toggle('is-open', this.directorsOpen);
            directorsCaret.classList.toggle('is-open', this.directorsOpen);
            directorsHead.setAttribute('aria-expanded', String(this.directorsOpen));
          },
        },
      },
        directorsCaret,
        h('span', { class: 'ui-hub__pc-dot is-online', attrs: { 'aria-hidden': 'true' } }),
        h('span', { class: 'ui-hub__pc-name', text: tr('Diretoria') }),
        alertTag(pendingDirectors, tr('Conversas terminadas aguardando verificação')),
        h('span', { class: 'ui-hub__pc-count', text: `${directorItems.length} ${tr(directorItems.length === 1 ? 'diretor' : 'diretores')}` }));
      const section = h('section', { class: `ui-hub__directors${directorsShown ? ' is-open' : ''}` }, directorsHead, directorsBody);
      nodes.push(section);
    }
    for (const pc of pcList) {
      const pcItems = base.filter((item) => (item.kind === 'local' ? pc.id === 'local' : item.kind === 'fx' && item.worker.id === pc.id));
      const pcMatches = !query || matches(pc.name) || (!!pc.raw && matches(pc.raw));
      const groups = new Map<string, ListGroup>();
      const ensureGroup = (path: string, name: string, openOrder = Number.MAX_SAFE_INTEGER): ListGroup => {
        const gk = path ? projectKey(pc.id, path) : `${pc.id}:__none`;
        let group = groups.get(gk);
        if (!group) {
          group = { path, name, items: [], at: 0, order: Number.MAX_SAFE_INTEGER, openOrder };
          groups.set(gk, group);
        }
        return group;
      };
      for (const item of pcItems) {
        const project = projectOf(item);
        const projectMatches = pcMatches || matches(project.name) || matches(project.path);
        if (!projectMatches && !matches(itemText(item))) continue;
        const group = ensureGroup(project.path, project.name);
        group.items.push(item);
        group.order = Math.min(group.order, itemOrder(item));
        group.at = Math.max(group.at, this.itemAt(item));
      }
      // Na visão Abertos, mostra também os projetos abertos do Escritório ainda sem agentes.
      if (this.view === 'main' && !this.directorOnly) {
        openProjects.filter((project) => project.pc === pc.id).forEach((project, index) => {
          const name = resolveProjectLabel(pc.id, project.path, { rooms, openProjects });
          if (query && !pcMatches && !matches(name) && !matches(project.path)) return;
          const gk = projectKey(pc.id, project.path);
          const existing = groups.get(gk);
          if (existing) existing.openOrder = index;
          else ensureGroup(project.path, name, index);
        });
        for (const folder of conversationProjectFolders({ pc: pc.id, pcName: pc.name, candidates: this.projectFolders })) {
          const name = folder.name || folderName(folder.path);
          if (query && !pcMatches && !matches(name) && !matches(folder.path)) continue;
          ensureGroup(folder.path, name);
        }
      }
      const ordered = [...groups.values()].sort((a, b) => {
        if (this.view === 'main' && a.openOrder !== b.openOrder) return a.openOrder - b.openOrder;
        return a.order - b.order || a.name.localeCompare(b.name, 'pt-BR');
      });
      const shownCount = ordered.reduce((sum, group) => sum + group.items.length, 0);
      if (query && !ordered.length) continue;
      const pendingPc = pcItems.filter((item) => this.isFinishedUnverified(item)).length;
      const visual = pcVisual(pc.id, pc.raw ?? pc.name);
      nodes.push(h('div', { class: `ui-hub__pc-head is-${visual.tone}` },
        h('span', { class: `ui-hub__pc-dot${pc.online ? ' is-online' : ''}`, attrs: { 'aria-hidden': 'true' } }),
        h('span', { class: 'ui-hub__pc-name', text: visual.label, title: visual.full }),
        alertTag(pendingPc, tr('Conversas terminadas aguardando verificação')),
        h('span', { class: 'ui-hub__pc-count', text: `${shownCount} ${tr(shownCount === 1 ? 'agente' : 'agentes')}` })));
      if (!ordered.length) {
        nodes.push(h('p', {
          class: 'ui-hub__pc-empty',
          text: pc.online
            ? (this.view === 'main' ? tr('Nenhum projeto aberto com agentes. Abra um projeto no Escritório ou veja o Histórico.') : tr('Nenhum agente ativo. Use + para criar uma conversa.'))
            : tr('PC offline no momento.'),
        }));
        continue;
      }
      for (const group of ordered) {
        // Agente fixo do projeto sempre no topo do seu projeto; os demais mantêm a ordem estável.
        group.items.sort((a, b) => (this.fixedAgentForItem(a) ? 0 : 1) - (this.fixedAgentForItem(b) ? 0 : 1) || itemOrder(a) - itemOrder(b));
        const extra = this.view === 'main' && group.openOrder === Number.MAX_SAFE_INTEGER;
        const pendingGroup = group.items.filter((item) => this.isFinishedUnverified(item)).length;
        const pinned = group.items.some((item) => this.favorites.has(item.key));
        const badge = !group.items.length && group.openOrder === Number.MAX_SAFE_INTEGER ? tr('Pasta') : extra ? (pinned ? tr('fixado') : tr('fora dos abertos')) : '';
        const gkey = `${pc.id}\n${group.path || group.name}`;
        const reveal = this.revealKey !== null && group.items.some((item) => item.key === this.revealKey);
        const defaultOpen = !!query && group.items.length > 0;
        // Grupo com agente trabalhando/aguardando (ou recém-descoberto) abre sozinho e permanece
        // aberto: nenhum agente ativo ou novo pode ficar escondido dentro de um projeto recolhido.
        const runningGroup = group.items.some((item) => this.isRunningItem(item));
        const freshGroup = group.items.some((item) => this.freshItemKeys.has(item.key));
        if ((runningGroup || freshGroup || this.verifyOnly) && this.projectOpen.get(gkey) !== true) {
          this.projectOpen.set(gkey, true);
          this.saveProjectOpen();
        }
        if (freshGroup) for (const item of group.items) this.freshItemKeys.delete(item.key);
        const open = reveal || runningGroup || freshGroup || this.verifyOnly || defaultOpen || (this.projectOpen.get(gkey) ?? false);
        if (reveal) {
          this.revealKey = null;
          this.projectOpen.set(gkey, true);
          this.saveProjectOpen();
        }
        const body = h('div', { class: 'ui-hub__project-body', hidden: !open }, ...group.items.map(row));
        if (!group.items.length) body.append(h('p', { class: 'ui-hub__pc-empty', text: tr('Nenhum agente neste projeto ainda.') }));
        let section: HTMLElement;
        const toggle = h('button', {
          class: 'ui-hub__project-toggle', type: 'button',
          attrs: { 'aria-expanded': String(open) },
          on: {
            click: () => {
              const next = body.hidden === true || body.hidden === 'until-found';
              body.hidden = !next;
              toggle.setAttribute('aria-expanded', String(next));
              section.classList.toggle('is-open', next);
              this.projectOpen.set(gkey, next);
              this.saveProjectOpen();
            },
          },
        },
          h('span', { class: 'ui-hub__caret', text: '▸', attrs: { 'aria-hidden': 'true' } }),
          h('span', { class: 'ui-hub__project-name', text: group.name, title: group.path || group.name }),
          badge ? h('span', { class: 'ui-hub__pc-badge', text: badge }) : null,
          alertTag(pendingGroup, tr('Conversas terminadas aguardando verificação')),
          h('span', { class: 'ui-hub__pc-count', text: `${group.items.length}` }));
      const add = group.path
          ? h('button', {
              class: 'ui-hub__pc-add', type: 'button', text: '+', title: tr('Nova conversa em {0}', [group.name]),
              attrs: { 'aria-label': tr('Nova conversa em {0}', [group.name]), disabled: !pc.online },
              on: { click: () => this.openWizard(pc.id, group.path) },
            })
          : null;
        section = h('section', { class: `ui-hub__project${open ? ' is-open' : ''}${extra ? ' is-extra' : ''}` },
          h('div', { class: 'ui-hub__project-head' }, toggle, add),
          body);
        nodes.push(section);
      }
    }
    if (!nodes.some((node) => node.classList.contains('ui-hub__project') || node.classList.contains('ui-hub__directors'))) {
      this.list.replaceChildren(bar, h('p', { class: 'ui-hub__empty', text: query ? tr('Nenhuma conversa encontrada para esta busca.') : tr('Nenhuma conversa nesta visão.') }));
      return;
    }
    this.list.replaceChildren(...nodes);
  }

  private renderMain(): void {
    const previousKey = this.displayed;
    if (previousKey && !this.el.hidden) {
      const transcript = this.main.querySelector<HTMLElement>('.ui-hub__transcript');
      const composer = this.main.querySelector<HTMLTextAreaElement>('.ui-hub__composer');
      this.viewState.set(previousKey, {
        scrollTop: transcript?.scrollTop ?? 0,
        atLatest: transcript ? transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 48 : true,
        draft: composer?.value ?? '',
        focused: document.activeElement === composer,
        caret: composer?.selectionStart ?? 0,
      });
    }
    const item = this.selectedItem();
    this.displayed = item?.key ?? null;
    this.main.replaceChildren();
    if (this.tabs.length) {
      const tabs = h('div', { class: 'ui-hub__tabs', attrs: { role: 'tablist' } });
      for (const key of this.tabs) {
        const tabItem = this.items.find((entry) => entry.key === key);
        if (!tabItem) continue;
        const label = this.agentName(tabItem);
        const task = this.taskTitle(tabItem);
        const pc = this.pcOf(tabItem);
        const tabReply = this.lastReplyAt(tabItem);
        const tabState = this.headlineState(tabItem);
        const tab = h('button', {
          class: `ui-hub__tab${key === this.selected ? ' is-on' : ''}`,
          type: 'button',
          attrs: { role: 'tab', title: `${label} · ${tabState.label} · ${pc.label} · ${tr('Tarefa')}: ${task}${tabReply ? ` · ${tr('Última resposta')}: ${stamp(tabReply)}` : ''}` },
          on: { click: () => { this.selected = key; this.renderList(); this.renderMain(); } },
        },
          h('span', { class: 'ui-hub__tab-copy' },
            h('strong', { text: label }),
            h('small', {},
              h('span', { class: `ui-hub__tab-state is-${tabState.cls}`, text: tabState.label }),
              ` · ${pc.label} · ${tr('Tarefa')}: ${task}${tabReply ? ` · ${this.replyClock(tabReply)}` : ''}`)),
          h('span', {
            class: 'ui-hub__tab-x',
            text: '×',
            attrs: { role: 'button', 'aria-label': tr('Fechar aba') },
            on: { click: (event: Event) => { event.stopPropagation(); this.closeTab(key); } },
          }));
        tabs.append(tab);
      }
      this.main.append(tabs);
    }
    if (!item) {
      this.main.append(h('div', { class: 'ui-hub__placeholder' }, h('strong', { text: tr('Escolha uma conversa') }), h('p', { text: tr('Clique num agente ou crie uma nova conversa.') })));
      return;
    }
    if (item.kind === 'local') this.renderLocal(item.agent);
    else if (item.kind === 'fx') this.renderFx(item.worker, item.task);
    else this.renderDirector(item.director);
    const head = this.main.querySelector<HTMLElement>('.ui-hub__conv-head');
    if (head) {
      const pendingAlerts = this.pendingVerificationCount();
      const unverified = this.isFinishedUnverified(item);
      const nextAlert = unverified && pendingAlerts > 1 ? this.nextAlertKey(item.key) : (!unverified && pendingAlerts > 0 ? this.nextAlertKey(item.key) : null);
      const jumpAlert = nextAlert && nextAlert !== item.key
        ? h('button', {
            class: 'ui-hub__alert-next', type: 'button', text: `→ ${tr('Próximo alerta')}`,
            title: tr('Abrir o próximo alerta pendente'),
            on: {
              click: () => {
                this.select(nextAlert);
                this.view = 'verify';
                this.renderList();
                this.renderMain();
              },
            },
          })
        : null;
      const alertCenter = pendingAlerts > 0
        ? h('button', {
            class: 'ui-hub__alert-open', type: 'button', text: `⚠ ${tr('Ver todos os alertas')} (${pendingAlerts})`,
            title: tr('Abrir a lista de conversas terminadas aguardando verificação'),
            on: { click: () => { this.view = 'verify'; this.renderList(); } },
          })
        : null;
      const headline = this.headlineState(item);
      const stateBadge = h('span', {
        class: `ui-hub__head-state is-${headline.cls}`,
        text: headline.label,
        title: this.conversationState(item).title,
      });
      const actions: HTMLElement[] = [stateBadge];
      if (unverified) {
        head.classList.add('is-unverified');
        actions.push(h('button', {
          class: 'ui-hub__verify-btn', type: 'button', text: `✓ ${tr('Marcar como verificado')}`,
          title: tr('A grade de verificação: a conversa terminou e você já conferiu a resposta'),
          on: { click: () => this.verifyItem(item.key) },
        }));
      } else if (this.lastReplyAt(item) && this.verifiedAt.has(item.key)) {
        actions.push(h('span', { class: 'ui-hub__verified-tag', text: `✓ ${tr('Verificado')}` }));
      }
      if (jumpAlert) actions.push(jumpAlert);
      if (alertCenter) actions.push(alertCenter);
      let actionsHost = head.querySelector<HTMLElement>(':scope > .ui-hub__conv-head-actions');
      if (!actionsHost) {
        actionsHost = h('div', { class: 'ui-hub__conv-head-actions' });
        head.append(actionsHost);
      }
      actionsHost.append(...actions);
    }
    this.lastMainSig = this.mainSignature(item);
  }

  /** Conversa com o diretor dentro da Tela Conversas (mesmo thread e mesmo fluxo do painel Diretoria). */
  private renderDirector(director: HubDirector): void {
    const pc = this.dirPc(director);
    const engine = director.engine === 'claude' ? 'Claude' : director.engine === 'codex' ? 'Codex' : 'OpenCode';
    const transcript = h('div', { class: 'ui-hub__transcript' });
    const messages = director.thread ?? [];
    for (const message of messages) {
      const at = message.at;
      if (message.role === 'system') {
        transcript.append(h('div', { class: 'ui-hub__event' }, at ? h('small', { text: stamp(at) }) : null, directorSystemMessage(message.text)));
        continue;
      }
      const label = message.role === 'ceo'
        ? tr('Você')
        : message.role === 'director'
          ? director.name
          : `${message.author || tr('Agente')} · ${tr('retorno')}`;
      transcript.append(this.messageBlock(message.role === 'ceo' ? 'user' : 'assistant', label, message.text, at));
      const queued = message.role === 'ceo' ? (this.directorQueues[director.id] ?? [])
        .find(item => message.delegationId === 'inbox:' + item.id) : undefined;
      if (queued) {
        const notice = h('div', { class: 'ui-directors__msg-queue' });
        if (queued.status === 'failed') {
          notice.append(h('span', { class: 'ui-directors__msg-status is-failed',
            text: tr('Falhou') + (queued.error ? ': ' + repairUtf8Mojibake(queued.error) : '') }));
          if (!queued.dispatchStarted) notice.append(h('button', {
            class: 'ui-directors__ghost', type: 'button', text: tr('Tentar novamente'),
            on: { click: () => retryDirectorMessage(director.id, queued.id) },
          }));
        } else {
          notice.append(h('span', { class: 'ui-directors__msg-status is-sending',
            text: queued.status === 'sending' ? tr('Aguardando resposta') : tr('Aguardando processamento') }));
        }
        transcript.append(notice);
      }
    }
    if (!messages.length) transcript.append(h('p', { class: 'ui-hub__empty', text: tr('Nenhuma mensagem ainda. Envie a primeira mensagem ao diretor.') }));
    const composer = this.composer(async (text, files, clear) => {
      const result = await sendDirectorMessage(director.id, text, clear, files);
      if (!result.ok) throw new Error(result.error);
      await this.refresh();
      this.lastMainSig = '';
      this.renderList();
      this.renderMain();
    });
    composer.querySelector('.ui-hub__composer-left')?.prepend(directorExecutionModeControl(director.id));
    const delegations = director.delegations ?? [];
    const summary = directorDelegationSummary(delegations);
    const proposals = delegations.filter((delegation) => delegation.status === 'proposed');
    const queued = delegations.find((delegation) => delegation.status === 'queued');
    const waitingProposal = proposals.find((delegation) => delegation.waitingFor);
    const autoProposal = proposals.find((delegation) => delegation.auto && delegation.mode && !delegation.error);
    const pendingConfirmation = proposals.some((delegation) => !(delegation.auto && delegation.mode && !delegation.error) && !delegation.waitingFor);
    const stripText = summary.running
      ? tr('{0} delegação(ões) em andamento', [summary.running])
      : queued ? (queued.targetName || tr('Agente')) + ': ' + queuedDelegationLabel(queued.resumeAt)
      : waitingProposal ? (waitingProposal.targetName || tr('Agente')) + ': ' + tr('aguardando o agente ficar livre')
      : autoProposal ? (autoProposal.targetName || tr('Agente')) + ': ' + tr('na fila do agente')
      : pendingConfirmation
        ? tr('Aguardando você confirmar uma delegação')
        : tr('O diretor planeja e coordena; a execução é dos agentes.');
    const strip = h('div', { class: `ui-hub__conv-director${(pendingConfirmation || waitingProposal) && !summary.running ? ' is-proposed' : ''}` },
      h('div', { class: 'ui-hub__conv-director-copy' },
        h('strong', { text: `♛ ${tr('Diretoria')} · ${director.name}` }),
        h('span', { text: stripText })),
      h('button', {
        class: 'ui-hub__conv-director-open', type: 'button', text: tr('Abrir na Diretoria'),
        title: tr('Abrir o painel completo da Diretoria'),
        on: { click: () => this.openDirector(director.id) },
      }));
    const proposalSection = proposals.length ? h('div', { class: 'ui-hub__director-proposals' },
      ...proposals.map((delegation) => {
        const feedback = this.proposalFeedback.get(delegation.id);
        const waiting = delegation.status === 'proposed' && !delegation.error ? delegation.waitingFor : undefined;
        const auto = !!delegation.auto && !!delegation.mode && !delegation.error;
        return h('div', { class: 'ui-directors__dlg is-proposed' },
          h('div', { class: 'ui-directors__dlg-head' },
            h('strong', { text: delegation.targetName || tr('Agente') }),
            h('span', {
              class: 'ui-directors__dlg-state is-proposed',
              text: delegation.error ? tr('Envio incerto')
                : waiting ? tr('Aguardando o agente ficar livre')
                : delegation.auto && delegation.mode ? tr('Na fila do agente')
                : tr('aguardando confirmação'),
            })),
          h('small', { class: 'ui-directors__dlg-meta', text: delegation.projectName || delegation.project || '' }),
          delegation.instruction ? h('p', { class: 'ui-directors__dlg-instruction', text: delegation.instruction }) : null,
          waiting ? h('p', { class: 'ui-directors__dlg-wait', text: waiting }) : null,
          feedback ? h('p', { class: 'ui-directors__error', text: feedback }) : null,
          h('div', { class: 'ui-directors__actions' },
            ...(auto ? [] : [h('button', {
              class: 'ui-directors__primary', type: 'button',
              text: delegation.error ? tr('Tentar novamente') : tr('Enviar ao agente'),
              on: { click: () => void this.confirmDirectorProposal(director.id, delegation.id) },
            })]),
            h('button', {
              class: 'ui-directors__ghost', type: 'button', text: tr('Cancelar'),
              on: { click: () => void this.cancelDirectorProposal(director.id, delegation.id) },
            }),
            h('button', {
              class: 'ui-directors__ghost', type: 'button', text: tr('Abrir na Diretoria'),
              on: { click: () => this.openDirector(director.id) },
            })));
      })) : null;
    const editor = directorModelEditor(director.id, () => {
      void this.refresh().then(() => { this.lastMainSig = ''; this.renderList(); this.renderMain(); });
    });
    if (!editor) strip.append(h('button', {
      class: 'ui-hub__conv-director-open', type: 'button', text: tr('Modelo e nível'),
      on: { click: () => this.openDirector(director.id, true) },
    }));
    const model = `${director.modelID ? friendlyModelLabel(director.modelID) : tr('Padrão do Codex')}${director.effort ? ` · ${director.effort}` : ''}${director.mode === 'build' ? ` · ${tr('Executar')}` : ` · ${tr('Planejar')}`}`;
    const head = this.header(
      director.name,
      this.taskTitle({ key: `director:${director.id}`, kind: 'director', director }),
      `${pc.label} · ${tr('Diretoria')}`,
      '',
      engine,
      model || undefined,
      `${pc.label} · ${pc.full} · ${tr('Diretoria')}`,
      this.lastReplyAt({ key: `director:${director.id}`, kind: 'director', director }),
    );
    this.main.append(head, strip, ...(proposalSection ? [proposalSection] : []), this.viewWithLatest(transcript), editor ? this.embedConversationControls(composer, editor) : composer);
    this.restoreView(`director:${director.id}`);
    if (director.id) void fetch(`/api/directors/${encodeURIComponent(director.id)}/read`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => undefined);
  }

  private header(
    name: string, task: string, context: string, status: string, mode?: string, model?: string,
    contextTitle?: string, lastReplyAt?: number,
    extra?: { badge?: HTMLElement | null; actions?: HTMLElement[]; spend?: HTMLElement | null },
  ): HTMLElement {
    const statusLine = [status ? stateLabel(status) : '', mode ?? '', model ?? ''].filter(Boolean).join(' · ');
    const left = h('div', { class: 'ui-hub__conv-head-main' },
      h('h3', {},
        h('span', { text: name }),
        extra?.badge ?? null,
        lastReplyAt
          ? h('small', {
              class: 'ui-hub__conv-last',
              text: this.replyClock(lastReplyAt),
              title: `${tr('Última resposta')}: ${stamp(lastReplyAt)}`,
            })
          : null),
      h('div', { class: 'ui-hub__conv-meta' },
        h('p', { class: 'ui-hub__conv-task' }, h('span', { class: 'ui-hub__conv-task-label', text: tr('Tarefa') }), h('span', { text: task })),
        h('p', { class: 'ui-hub__conv-context', text: context, title: contextTitle ?? context }),
        statusLine ? h('small', { class: 'ui-hub__conv-statusline', text: statusLine }) : null),
      extra?.spend ?? null);
    const right = h('div', { class: 'ui-hub__conv-head-actions' }, ...(extra?.actions ?? []));
    return h('header', { class: 'ui-hub__conv-head' }, left, right);
  }

  private isLongAnswer(text: string): boolean {
    return text.length > 600 || text.split(/\r?\n/).length > 10;
  }

  private messageBlock(role: 'user' | 'assistant', label: string, text: string, at?: number, expanded = false): HTMLElement {
    // Respostas longas do assistente nascem recolhidas (resumo + "Ver resposta completa").
    if (role === 'assistant' && !expanded && this.isLongAnswer(text)) return this.answerBlock(label, text, at);
    const body = h('div', { class: 'ui-hub__msg-body' });
    if (role === 'assistant') body.append(this.renderAssistantResponse(text));
    else body.append(h('p', { text }));
    return h('div', { class: `ui-hub__msg is-${role}` },
      h('div', { class: 'ui-hub__msg-head' }, h('strong', { text: label }), at ? h('small', { text: stamp(at) }) : null),
      body);
  }

  /** Uma etapa do turno: ferramenta, estado, consumo ou aviso. */
  private stepRow(event: FxEvent): HTMLElement {
    const text = event.text.trim();
    const label = /^Ferramenta:\s*(.+)$/i.exec(text)?.[1]?.trim() ?? '';
    // Aceita tanto "shell — comando" (travessão) quanto "shell - comando" (hífen).
    const sep = /^(.*?)\s+[—–-]\s+(.*)$/.exec(label);
    const tool = (sep ? sep[1] : label).trim() || undefined;
    const toolDetail = sep ? sep[2].trim() : '';
    const hint = tool && /^shell$/i.test(tool) ? this.explicarShell(toolDetail) : '';
    const failed = /falha|erro|failed|negad|recusad/i.test(text);
    const done = /conclu|finaliz|pronto/i.test(text);
    const tone = tool ? 'is-tool' : event.kind === 'usage' ? 'is-usage' : failed ? 'is-error' : done ? 'is-done' : event.kind === 'state' ? 'is-state' : 'is-note';
    const kind = tool ? tr('Ferramenta') : event.kind === 'usage' ? tr('Consumo') : event.kind === 'state' ? tr('Estado') : event.kind === 'permission' ? tr('Permissão') : tr('Etapa');
    return h('div', { class: `ui-hub__step ${tone}` },
      h('span', { class: 'ui-hub__step-mark', attrs: { 'aria-hidden': 'true' } }),
      h('div', { class: 'ui-hub__step-main' },
        h('div', { class: 'ui-hub__step-head' },
          h('span', { class: 'ui-hub__step-kind', text: kind }),
          tool ? h('span', { class: 'ui-hub__step-tool', text: tool }) : null,
          h('small', { text: stamp(event.at) })),
        tool ? (toolDetail ? h('p', { class: 'ui-hub__step-cmd', text: toolDetail }) : null) : h('p', { text: event.kind === 'state' ? stateLabel(text) : text }),
        hint ? h('p', { class: 'ui-hub__step-hint', text: `→ ${hint}` }) : null));
  }

  /** Explica em uma linha o que a chamada de shell está fazendo. */
  private explicarShell(cmd: string): string {
    const c = cmd.trim();
    if (!c) return '';
    const regras: Array<[RegExp, string]> = [
      [/\b(Get-ScheduledTask|Register-ScheduledTask|Unregister-ScheduledTask|schtasks)\b/i, 'Consulta ou altera tarefas agendadas do Windows'],
      [/\b(Get-Process|Stop-Process|Start-Process|tasklist|taskkill)\b/i, 'Consulta ou controla processos do Windows'],
      [/\b(Select-String|findstr|grep)\b/i, 'Procura texto dentro de arquivos'],
      [/\b(Get-Content|Set-Content|Add-Content|\bcat\b|\btype\b)\b/i, 'Lê ou grava o conteúdo de um arquivo'],
      [/\b(Get-ChildItem|\bgci\b|\bdir\b|\bls\b)\b/i, 'Lista arquivos e pastas'],
      [/\b(Test-Path)\b/i, 'Verifica se um caminho existe'],
      [/\b(python|py)(\.exe)?\b/i, 'Executa um script Python'],
      [/\bpip\b/i, 'Gerencia pacotes Python'],
      [/\bgit\b/i, 'Executa um comando do Git'],
      [/\b(npm|npx|node)\b/i, 'Executa Node/npm'],
      [/\b(Invoke-WebRequest|Invoke-RestMethod|curl|wget)\b/i, 'Faz uma requisição HTTP'],
      [/\b(Copy-Item|robocopy|\bcopy\b|Move-Item|\bmove\b)\b/i, 'Copia ou move arquivos'],
      [/\b(New-Item|mkdir|\bmd\b)\b/i, 'Cria pasta ou arquivo'],
      [/\b(Remove-Item|\bdel\b|\brm\b|rmdir)\b/i, 'Remove arquivo ou pasta'],
      [/\b(Get-Service|\bsc\b)\b/i, 'Consulta serviços do Windows'],
      [/\bnet\s+(use|view)\b/i, 'Consulta compartilhamentos de rede'],
      [/\b(whoami|hostname|Get-Location|pwd)\b/i, 'Consulta informações do sistema'],
      [/\bcd\b/i, 'Muda a pasta de trabalho'],
      [/\b(echo|Write-Output|Write-Host)\b/i, 'Escreve uma saída'],
      [/\b(Get-Item|Get-ItemProperty)\b/i, 'Consulta um arquivo, pasta ou chave'],
    ];
    for (const [re, texto] of regras) if (re.test(c)) return texto;
    return 'Executa um comando no PowerShell';
  }

  private loadPolicy(key: string, fallback: ModelPolicy = 'auto'): ModelPolicy {
    const hit = this.policy.get(key);
    if (hit) return hit;
    try {
      const raw = JSON.parse(localStorage.getItem('fx:model-policy:v1') ?? '{}') as Record<string, unknown>;
      const value = raw[key];
      if (value === 'auto' || value === 'paid' || value === 'free') { this.policy.set(key, value); return value; }
    } catch { /* preferência opcional */ }
    this.policy.set(key, fallback);
    return fallback;
  }

  private savePolicy(key: string, value: ModelPolicy): void {
    this.policy.set(key, value);
    try {
      const raw = JSON.parse(localStorage.getItem('fx:model-policy:v1') ?? '{}') as Record<string, unknown>;
      raw[key] = value;
      localStorage.setItem('fx:model-policy:v1', JSON.stringify(raw));
    } catch { /* preferência opcional */ }
  }

  private async setTaskPolicy(worker: FxWorker, task: FxTask, value: ModelPolicy): Promise<void> {
    const live = this.items.find((item): item is Extract<HubItem, { kind: 'fx' }> => item.kind === 'fx' && item.task.id === task.id)?.task ?? task;
    this.savePolicy(`fx:${worker.id}:${task.id}`, value);
    live.modelPolicy = value;
    try {
      await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/tasks/${encodeURIComponent(task.id)}/policy`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ policy: value }),
      });
    } catch { /* preferência local continua valendo */ }
    this.ctx.announce(value === 'auto' ? tr('Política: econômico automático (grátis escolhida → outra grátis; paga só com autorização).')
      : value === 'paid' ? tr('Política: pago direto.') : tr('Política: somente grátis.'));
    this.renderMain();
  }

  private taskPolicy(worker: FxWorker, task: FxTask): ModelPolicy {
    if (task.modelPolicy === 'auto' || task.modelPolicy === 'paid' || task.modelPolicy === 'free') return task.modelPolicy;
    return this.loadPolicy(`fx:${worker.id}:${task.id}`);
  }

  /** Último erro real da tarefa (campo do servidor ou evento novo do Worker). */
  private lastProviderError(task: FxTask): FxProviderError | undefined {
    if (task.providerError) return task.providerError;
    for (const event of [...task.events].reverse()) {
      if (event.kind === 'provider_error') return { type: 'provider.error', message: event.text, at: event.at };
      if (event.kind === 'answer' || event.kind === 'user') break;
    }
    return undefined;
  }

  /** O último turno do usuário ficou sem resposta (falhou, limitou ou ficou pendente). */
  private pendingTurn(task: FxTask): { user: string; steps: string[] } | undefined {
    const turns = this.buildTurns(task);
    const last = turns.at(-1);
    if (!last || !last.user.text.trim() || last.answers.length) return undefined;
    if (['starting', 'working', 'waiting'].includes(task.state)) return undefined;
    const steps = last.steps
      .filter((event) => event.kind === 'activity' && /^Ferramenta:/i.test(event.text.trim()))
      .map((event) => event.text.trim())
      .slice(-12);
    return { user: last.user.text.trim(), steps };
  }

  private resumeInstruction(task: FxTask, reason: string): string {
    const pending = this.pendingTurn(task);
    if (!pending) return '';
    const lines = [
      '[RETOMADA AUTOMÁTICA]',
      `Continue o turno pendente de onde parou (${reason}).`,
      'Não repita ações/ferramentas que já foram concluídas; se a ação anterior já produziu o resultado, apenas conclua a resposta.',
      `Mensagem original do usuário:\n${pending.user}`,
    ];
    if (pending.steps.length) lines.push(`Etapas já executadas:\n${pending.steps.map((step) => `- ${step}`).join('\n')}`);
    lines.push('Conclua a tarefa ou explique objetivamente o que ainda falta.');
    return lines.join('\n\n');
  }

  private buildTurns(task: FxTask): TurnData[] {
    const turns: TurnData[] = [{ user: { text: task.prompt }, steps: [], answers: [] }];
    for (const event of task.events) {
      if (event.kind === 'user') {
        turns.push({ user: { text: event.text, at: event.at }, steps: [], answers: [] });
      } else if (event.kind === 'answer') {
        const text = decodeAnswer(event.text);
        if (text) turns[turns.length - 1].answers.push({ text, at: event.at });
      } else {
        turns[turns.length - 1].steps.push(event);
      }
    }
    return turns;
  }

  private turnCard(task: FxTask, agent: string, turn: TurnData, index: number): HTMLElement {
    const key = `${task.id}:${index}`;
    const open = this.turnOpen.get(key) ?? true;
    const time = turn.user.at ?? turn.steps[0]?.at ?? turn.answers[0]?.at;
    const lastAnswer = turn.answers.at(-1)?.at;
    const body = h('div', { class: 'ui-hub__turn-body', hidden: !open });
    body.append(h('div', { class: 'ui-hub__turn-user' }, h('strong', { text: tr('Você') }), h('p', { text: turn.user.text })));
    const steps = turn.steps.length ? this.stepsBlock(turn.steps) : null;
    if (steps) body.append(steps.el);
    for (const answer of turn.answers) body.append(this.answerBlock(agent, answer.text, answer.at));
    if (!turn.steps.length && !turn.answers.length) body.append(h('p', { class: 'ui-hub__turn-empty', text: tr('Aguardando o agente…') }));
    const toggle = h('button', {
      class: 'ui-hub__turn-toggle', type: 'button',
      text: open ? tr('Recolher') : tr('Abrir'),
      attrs: { 'aria-expanded': String(open) },
      on: {
        click: () => {
          const next = body.hidden === true;
          body.hidden = !next;
          toggle.setAttribute('aria-expanded', String(next));
          toggle.textContent = next ? tr('Recolher') : tr('Abrir');
          this.turnOpen.set(key, next);
        },
      },
    });
    const stepsBtn = steps ? h('button', {
      class: 'ui-hub__turn-steps', type: 'button',
      text: tr('Etapas ({0})', [steps.count]),
      title: tr('Ver o que o agente executou neste turno'),
      on: {
        click: () => {
          if (body.hidden) {
            body.hidden = false;
            toggle.setAttribute('aria-expanded', 'true');
            toggle.textContent = tr('Recolher');
            this.turnOpen.set(key, true);
          }
          steps.open();
        },
      },
    }) : null;
    return h('section', { class: `ui-hub__turn${open ? ' is-open' : ''}` },
      h('header', { class: 'ui-hub__turn-head' },
        h('span', { class: 'ui-hub__turn-no', text: tr('Turno {0}', [index + 1]) }),
        h('span', { class: 'ui-hub__turn-who', text: `${tr('Você')} → ${agent}` }),
        h('span', { class: 'ui-hub__turn-preview', text: turn.user.text.replace(/\s+/g, ' ').slice(0, 90) }),
        time || lastAnswer
          ? h('small', { text: `${time ? stamp(time) : ''}${lastAnswer ? `${time ? ' · ' : ''}${tr('última resposta')} ${stamp(lastAnswer)}` : ''}` })
          : null,
        stepsBtn,
        toggle),
      body);
  }

  private stepsBlock(events: FxEvent[]): { el: HTMLElement; open: () => void; count: number } {
    // Mostra só as chamadas de shell e os eventos que não são de ferramenta
    // (estado, consumo, aviso). Leitura/busca de arquivo não poluem a lista.
    const visiveis = events.filter((event) => {
      const t = event.text.trim();
      return !/^Ferramenta:/i.test(t) || /^Ferramenta:\s*shell\b/i.test(t);
    });
    const counts = new Map<string, number>();
    for (const event of visiveis) {
      const tool = /^Ferramenta:\s*(.+)$/i.exec(event.text.trim())?.[1]?.split(' — ')[0]?.trim();
      if (tool) counts.set(tool, (counts.get(tool) ?? 0) + 1);
    }
    const summary = counts.size
      ? [...counts].map(([name, count]) => count > 1 ? `${name} ×${count}` : name).join(' · ')
      : tr('{0} etapas', [visiveis.length]);
    const details = h('div', { class: 'ui-hub__steps-details', hidden: true }, ...visiveis.map((event) => this.stepRow(event)));
    const toggle = h('button', {
      class: 'ui-hub__steps-toggle', type: 'button', text: tr('Ver etapas'),
      on: {
        click: () => {
          details.hidden = !details.hidden;
          toggle.textContent = details.hidden ? tr('Ver etapas') : tr('Ocultar etapas');
        },
      },
    });
    const abrir = (): void => {
      details.hidden = false;
      toggle.textContent = tr('Ocultar etapas');
    };
    const lastAt = visiveis.at(-1)?.at;
    return {
      count: visiveis.length,
      el: h('div', { class: 'ui-hub__steps' },
        h('div', { class: 'ui-hub__steps-head' },
          h('span', { text: tr('Execução do agente') }),
          h('small', { text: lastAt ? `${summary} · ${tr('última resposta')} ${stamp(lastAt)}` : summary }),
          toggle),
        details),
      open: abrir,
    };
  }

  private answerBlock(agent: string, text: string, at?: number): HTMLElement {
    const long = this.isLongAnswer(text);
    const full = h('div', { class: 'ui-hub__msg-body', hidden: long });
    full.append(this.renderAssistantResponse(text));
    this.collapseCode(full);
    const summary = long ? h('div', { class: 'ui-hub__answer-summary' }, ...this.answerSummaryNodes(text)) : null;
    const toggle = long ? h('button', {
      class: 'ui-hub__answer-toggle', type: 'button', text: tr('Ver resposta completa'),
      on: {
        click: () => {
          const collapsing = full.hidden === false;
          full.hidden = collapsing;
          if (summary) summary.hidden = !collapsing;
          toggle!.textContent = collapsing ? tr('Ver resposta completa') : tr('Recolher');
        },
      },
    }) : null;
    return h('div', { class: 'ui-hub__answer' },
      h('div', { class: 'ui-hub__answer-head' }, h('strong', { text: agent }), at ? h('small', { text: stamp(at) }) : null),
      summary,
      full,
      toggle);
  }

  /** Remove ruído técnico (logs, listas de colunas, traceback, comandos) preservando a prosa e seções estruturais. */
  private proseLines(text: string): string[] {
    const semCerca = text.replace(/```[\s\S]*?```/g, '\n');
    return semCerca.split(/\r?\n/).map((line) => line.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).filter((t) => {
      if (!t) return false;
      if (/^(Read file|Edited |Created file|Wrote |Deleted |Ferramenta:|\[|Traceback\b|File\s+".+",\s+line\s+\d+|>>\s|at\s+\S+)/i.test(t)) return false;
      if (/cols:/i.test(t) || /\b(SessionId|MainWindowHandle|MainWindowTitle|StartTime)\b/i.test(t)) return false;
      if (/^\[.*\]$/.test(t) && t.length > 40) return false;
      if (/^['"`]/.test(t) && /['"`\],]$/.test(t)) return false;
      if ((t.match(/['"]/g) ?? []).length >= 2) return false;
      if (/^[-\s|+]+$/.test(t) || /^[\d\s.,:;-]+$/.test(t)) return false;
      if (/^\d+\s+\d+/.test(t) || t.split(/\s{2,}/).length >= 3) return false;
      if ((t.match(/[\[\]{}]/g) ?? []).length > 2 && !/[.!?]$/.test(t)) return false;
      if (t.length > 240) return false;
      if (/^(Traceback|During handling|The above exception)/i.test(t)) return false;
      if (/^\w+(\.\w+)+\(.*\)\s*$/.test(t)) return false;
      if (/^\d+:\s/.test(t)) return false;
      if (/^(def |class |import |from\s+\S+\s+import|select |insert |update |delete |where |join |return |if |for |while |with |elif |else:|try:|except|print\()/i.test(t)) return false;
      if (/[{};]$/.test(t) && !/[.!?]$/.test(t)) return false;
      if ((t.match(/[=<>]/g) ?? []).length > 4) return false;
      if ((t.match(/[A-Za-zÀ-ÿ]/g) ?? []).length < 3) return false;
      return true;
    });
  }

  private trimSummaryText(value: string, max: number): string {
    const clean = value.replace(/[#*_>`]/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean.length <= max) return clean;
    const cut = clean.slice(0, max - 1);
    const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    return `${(lastStop > max * 0.45 ? cut.slice(0, lastStop + 1) : cut).trimEnd()}…`;
  }

  private answerSummaryNodes(text: string): HTMLElement[] {
    const rawLines = text.replace(/```[\s\S]*?```/g, '\n').split(/\r?\n/).filter((line) => line.trim()).length;
    const lines = this.proseLines(text);
    const technicalOnly = () => [h('p', {
      text: tr('Resposta extensa ({0} linhas) com logs/saída técnica — abra para ver o conteúdo completo.', [rawLines]),
    })];
    const headings = /^(Resumo(?:\s+executivo)?|Entregas(?:\s*\/\s*arquivos)?|Riscos(?:\s+e\s+pend[êe]ncias)?|Pr[óo]ximo passo|Conclus[ãa]o|Resultado)\s*:\s*(.*)$/i;
    const sections: Array<{ label: string; lines: string[] }> = [];
    for (const line of lines) {
      const match = headings.exec(line);
      if (match) {
        sections.push({ label: match[1], lines: match[2] ? [match[2]] : [] });
      } else if (sections.length) {
        sections[sections.length - 1].lines.push(line);
      }
    }
    if (sections.length) {
      const nodes: HTMLElement[] = [];
      for (const section of sections.slice(0, 4)) {
        const body = this.trimSummaryText(section.lines.join(' '), 300);
        if (!body) continue;
        nodes.push(h('div', { class: 'ui-hub__summary-block' },
          h('strong', { text: `${section.label}:` }),
          h('p', { text: body })));
      }
      if (nodes.length) return nodes;
    }
    if (rawLines > 18 && lines.length < rawLines * 0.35) return technicalOnly();
    const plain = this.trimSummaryText(lines.join(' '), 420);
    if (!plain) return technicalOnly();
    return [h('p', { text: plain })];
  }

  private collapseCode(body: HTMLElement): void {
    for (const block of body.querySelectorAll<HTMLElement>('.ui-md__block')) {
      const lines = block.querySelector('pre')?.textContent?.split('\n').length ?? 0;
      if (lines <= 15) continue;
      const details = document.createElement('details');
      details.className = 'ui-hub__code';
      const summary = document.createElement('summary');
      const lang = block.querySelector('.ui-md__lang')?.textContent ?? 'código';
      summary.textContent = `${lang} · ${lines} linhas`;
      block.replaceWith(details);
      details.append(summary, block);
    }
  }

  private async renderLocal(agent: AgentInfo): Promise<void> {
    const localProvider = agent.provider ?? 'claude';
    const codexOpenSession = localProvider === 'codex' && agent.canMessage === true;
    const modeValue = (localProvider === 'codex' ? getCodexPrefs(agent.sessionId)?.mode ?? agent.mode
      : localProvider === 'claude' ? getClaudePrefs(agent.sessionId)?.mode ?? agent.mode ?? 'build'
      : agent.mode) === 'plan' ? 'plan' : 'build';
    const mode = codexOpenSession ? tr('Modo do thread Codex')
      : modeValue === 'plan' ? tr('Planejar') : tr('Executar');
    const model = modelLabel(agent.model, agent.provider);
    const transcript = h('div', { class: 'ui-hub__transcript' });
    const activity = this.activityStrip();
    const canMode = (localProvider === 'opencode' || localProvider === 'codex' || localProvider === 'claude') && !!agent.sessionId && !codexOpenSession;
    const composer = this.composer(async (text, files, _clear, reportStatus) => {
      if (agent.provider === 'opencode' && agent.sessionId) {
        const auto = await this.ragContext(agent.roomId, text);
        const prefix = [auto, this.pendingContext].filter(Boolean).join('\n\n');
        const styled = this.promptWithStyle(text);
        const body = prefix ? `[CONTEXTO DA CONVERSA ANTERIOR]\n${prefix}\n[FIM DO CONTEXTO]\n\n${styled}` : styled;
        const sendPrompt = () => fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId)}/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: body, ...(this.localEffort.get(agent.id) ? { variant: this.localEffort.get(agent.id) } : {}), ...(files.length ? { files } : {}) }) });
        const readFailure = async (response: Response): Promise<{ message: string; status?: number; providerError?: { kind?: string; status?: number } }> => {
          const data = (await response.json().catch(() => ({}))) as { error?: string; providerError?: { kind?: string; status?: number } };
          return { message: data.error ?? `HTTP ${response.status}`, status: data.providerError?.status ?? response.status, ...(data.providerError ? { providerError: data.providerError } : {}) };
        };
        const isLimit = (failure: { message: string; providerError?: { kind?: string; status?: number } }): boolean =>
          failure.providerError?.kind === 'rate-limit' || failure.providerError?.status === 429 || this.isLimitError(failure.message);
        await this.restoreLocalFreeModel(agent);
        let res = await sendPrompt();
        if (!res.ok) {
          let failure = await readFailure(res);
          const key = `local:${agent.id}`;
          const policy = this.loadPolicy(key);
          const currentAgent = this.items.find((item): item is Extract<HubItem, { kind: 'local' }> => item.kind === 'local' && item.agent.id === agent.id)?.agent ?? agent;
          if (failure.status === 429) {
            const models = await this.loadLocalModels(currentAgent).catch(() => [] as ModelOption[]);
            let current = models.find((model) => model.id === currentAgent.model && model.providerID === currentAgent.provider)
              ?? models.find((model) => model.id === currentAgent.model);
            // Limite em modelo gratuito: tenta primeiro alternativas gratuitas (priorizando outro provedor, ex.: OpenRouter).
            for (let attempt = 0; attempt < 3 && failure.status === 429 && policy !== 'paid'; attempt++) {
              const fingerprint = `${failure.providerError?.kind ?? '429'}:${failure.providerError?.status ?? ''}:${failure.message}`;
              const next = claimFreeFallback(models, current, this.freeFallbackAttempts, key, fingerprint);
              if (!next) break;
              const applied = await fetch(`/api/opencode/sessions/${encodeURIComponent(currentAgent.sessionId)}/model`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ providerID: next.providerID, modelID: next.id, paidApproved: false }),
              });
              if (!applied.ok) { const error = await readFailure(applied); failure = { message: error.message }; break; }
              currentAgent.model = next.id;
              currentAgent.provider = next.providerID as typeof currentAgent.provider;
              current = next;
              res = await sendPrompt();
              if (res.ok) { this.ctx.announce(tr('Limite atingido; continuei em {0}.', [next.name])); break; }
              failure = await readFailure(res);
            }
            // Uma autorização anterior vale apenas para esta conversa e é consumida antes do envio.
            if (!res.ok && failure.status === 429 && current && priceStateOf(current) === 'free'
              && !pickDiverseFreeFallback(models, current, this.freeFallbackAttempts.excluded(key))) {
              const api = this.spendAuthorizations.claim(key, models, { status: failure.status, fingerprint: failure.message }, policy);
              if (api) {
                  this.freeModelRestorations.remember(key, current);
                  const applied = await fetch(`/api/opencode/sessions/${encodeURIComponent(currentAgent.sessionId)}/model`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ providerID: api.providerID, modelID: api.id, paidApproved: true }),
                  });
                  if (applied.ok) {
                    currentAgent.model = api.id;
                    currentAgent.provider = api.providerID as typeof currentAgent.provider;
                    res = await sendPrompt();
                    if (res.ok) this.ctx.announce(tr('Limite atingido; continuei em {0}.', [api.name]));
                    else failure = await readFailure(res);
                  } else {
                    failure = await readFailure(applied);
                  }
              }
            }
          }
          if (!res.ok) {
            if (isLimit(failure)) {
              const state = this.freeFallbackAttempts.status(key);
              this.ctx.announce(tr('Limite informado pelo provedor {0}. Contingências tentadas: {1}. Confira o modelo antes de reenviar.', [currentAgent.provider ?? '—', String(state.attempts)]));
            }
            throw new Error(failure.message);
          }
        }
        this.pendingContext = '';
      } else if (agent.provider === 'codex' && agent.sessionId) {
        const auto = await this.ragContext(agent.roomId, text);
        const prefix = [auto, this.pendingContext].filter(Boolean).join('\n\n');
        const prefs = getCodexPrefs(agent.sessionId);
        const prompt = prefix ? `[CONTEXTO DA CONVERSA ANTERIOR]\n${prefix}\n[FIM DO CONTEXTO]\n\n${this.promptWithStyle(text)}` : this.promptWithStyle(text);
        if (agent.canMessage) {
          await this.sendCodexQueued(agent, prompt, transcript, text, reportStatus, files);
          return;
        }
        const res = await fetch('/api/codex/prompt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            threadId: agent.sessionId,
            directory: agent.roomId,
            prompt,
            ...(prefs?.model ? { model: prefs.model } : {}),
            ...(prefs?.effort ? { effort: prefs.effort } : {}),
            mode: modeValue,
            ...(files.length ? { files } : {}),
          }),
        });
        const body = (await res.json().catch(() => ({}))) as { answer?: string; error?: string; code?: string };
        if (res.status === 409 && body.code === 'codex-live') {
          await this.sendCodexQueued(agent, prompt, transcript, text, reportStatus, files);
          return;
        }
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        this.pendingContext = '';
        transcript.append(this.messageBlock('user', tr('Você'), text));
        if (body.answer) transcript.append(this.messageBlock('assistant', agent.name, body.answer));
        transcript.scrollTop = transcript.scrollHeight;
        this.ctx.announce(body.answer ? tr('Codex local respondeu.') : tr('Codex local concluiu sem texto.'));
        return;
      } else if (localProvider === 'claude' && agent.sessionId) {
        const auto = await this.ragContext(agent.roomId, text);
        const prefix = [auto, this.pendingContext].filter(Boolean).join('\n\n');
        const prefs = getClaudePrefs(agent.sessionId);
        const prompt = prefix ? `[CONTEXTO DA CONVERSA ANTERIOR]\n${prefix}\n[FIM DO CONTEXTO]\n\n${this.promptWithStyle(text)}` : this.promptWithStyle(text);
        const res = await fetch('/api/claude/prompt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            threadId: agent.sessionId,
            directory: this.ctx.store.room(agent.roomId)?.path ?? agent.roomId,
            prompt,
            ...(prefs?.model ? { model: prefs.model } : {}),
            ...(prefs?.effort ? { effort: prefs.effort } : {}),
            mode: modeValue,
            ...(files.length ? { files } : {}),
          }),
        });
        const body = (await res.json().catch(() => ({}))) as { answer?: string; error?: string; threadId?: string };
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        this.pendingContext = '';
        transcript.append(this.messageBlock('user', tr('Você'), text));
        if (body.answer) transcript.append(this.messageBlock('assistant', agent.name, body.answer));
        transcript.scrollTop = transcript.scrollHeight;
        this.ctx.announce(body.answer ? tr('Claude local respondeu.') : tr('Claude local concluiu sem texto.'));
        return;
      } else {
        const attachmentIds = await this.uploadMessageFiles(files);
        const r = await this.ctx.store.sendMessage(agent.id, text, attachmentIds);
        if ('error' in r) throw new Error(r.error);
      }
      await this.loadLocal(agent, transcript);
    }, canMode ? {
      current: modeValue,
      label: modeValue === 'plan' ? tr('Planejar') : tr('Executar'),
      toggle: () => void this.switchLocalMode(agent, modeValue === 'plan' ? 'build' : 'plan'),
    } : undefined, activity);
    const controls = h('div', { class: 'ui-hub__controls' });
    const localPolicyKey = `local:${agent.id}`;
    const localPolicy = this.loadPolicy(localPolicyKey);
    if (agent.provider === 'opencode') {
      const policySelect = h('select', { class: 'ui-hub__model ui-hub__policy', attrs: { 'aria-label': tr('Política de modelo'), title: tr('Econômico automático: usa a grátis escolhida e, ao limitar, tenta outra grátis; nunca troca para paga sem sua autorização. Pago direto: usa a paga. Só grátis: não gasta.') } }) as HTMLSelectElement;
      policySelect.append(new Option(tr('Automático'), 'auto'), new Option(tr('Pago direto'), 'paid'), new Option(tr('Só grátis'), 'free'));
      policySelect.value = localPolicy;
      policySelect.addEventListener('change', () => {
        this.savePolicy(localPolicyKey, policySelect.value as ModelPolicy);
        this.ctx.announce(policySelect.value === 'auto' ? tr('Política: econômico automático (grátis escolhida → outra grátis; paga só com autorização).')
          : policySelect.value === 'paid' ? tr('Política: pago direto.') : tr('Política: somente grátis.'));
        this.renderMain();
      });
      controls.append(policySelect);
      if (localPolicy === 'auto') controls.append(spendAuthorizationControl(localPolicyKey, this.spendAuthorizations,
        () => this.loadLocalModels(agent), (message) => this.ctx.announce(message)));
    }
    const canModel = (localProvider === 'opencode' || localProvider === 'claude') && !!agent.sessionId;
    if (localProvider === 'opencode' && agent.sessionId) {
      controls.append(this.modelSelect({
        currentId: agent.model,
        currentEffort: this.localEffort.get(agent.id),
        load: () => this.loadLocalModels(agent),
        onEffort: (value) => this.localEffort.set(agent.id, value),
        apply: async (choice, paidApproved, effort) => {
          const current = this.items.find((item): item is Extract<HubItem, { kind: 'local' }> => item.kind === 'local' && item.agent.id === agent.id)?.agent ?? agent;
          if (!current.sessionId) throw new Error(tr('A sessão ainda não iniciou.'));
          const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(current.sessionId)}/model`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ providerID: choice.providerID, modelID: choice.id, paidApproved }) });
          if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
          current.model = choice.id;
          this.freeModelRestorations.clear(localPolicyKey);
          this.localEffort.set(agent.id, effort);
          this.ctx.announce(tr('Modelo alterado para {0}{1}.', [choice.name, effort ? ` · ${effort}` : '']));
          this.renderMain();
          this.focusComposer();
          if (priceStateOf(choice) === 'paid') await this.recoverLocal(current, `troca para ${choice.name}`, { switchModel: false, allowPaid: true });
        },
      }));
    } else if (localProvider === 'codex') {
      controls.append(this.localCodexControl(agent));
    } else if (localProvider === 'claude' && agent.sessionId) {
      controls.append(this.localClaudeControl(agent));
    } else {
      controls.append(h('span', { class: 'ui-hub__chip is-unknown', text: model, title: model }));
    }
    // Motor/provedor da conversa local: Claude, Codex e OpenCode em todas; trocar recria a sessão com contexto.
    if (agent.kind === 'main' && agent.sessionId && (localProvider === 'opencode' || localProvider === 'codex' || localProvider === 'claude')) {
      const engine = h('select', { class: 'ui-hub__model', attrs: { 'aria-label': tr('Provedor da conversa') } }) as HTMLSelectElement;
      engine.append(new Option('Claude', 'claude'), new Option('Codex', 'codex'), new Option('OpenCode', 'opencode'));
      engine.value = localProvider;
      engine.title = tr('Trocar de motor recria a sessão e leva o histórico disponível como contexto.');
      engine.addEventListener('change', () => {
        const target = engine.value === 'codex' ? 'codex' : engine.value === 'claude' ? 'claude' : 'opencode';
        if (target === localProvider) return;
        void this.switchLocalEngine(agent, target).finally(() => this.renderMain());
      });
      const engineField = h('label', { class: 'ui-hub__model-field' }, h('span', { text: tr('Provedor') }), engine);
      const wrap = controls.lastElementChild;
      if (wrap && wrap.classList.contains('ui-hub__codex-models')) wrap.prepend(engineField);
      else controls.append(engineField);
    }
    controls.append(h('span', { class: 'ui-hub__chip', text: tr('NOTEBOOK') }));
    controls.append(h('button', {
      class: 'ui-hub__rename', type: 'button', text: tr('Renomear agente'),
      title: tr('Renomear no servidor: o novo nome vale no Escritório, na Diretoria, aqui e na cena'),
      on: { click: () => void this.renameLocal(agent) },
    }));
    controls.append(h('button', {
      class: 'ui-hub__rename', type: 'button', text: tr('Renomear tarefa'),
      title: tr('Alterar o nome da tarefa em todas as telas (vazio restaura o título original)'),
      on: { click: () => void this.renameLocalTask(agent) },
    }));
    if (agent.provider === 'opencode' && agent.sessionId) {
      if (['starting', 'working', 'waiting'].includes(agent.status)) {
        controls.append(h('button', {
          class: 'ui-hub__rename', type: 'button', text: tr('Parar'),
          title: tr('Interrompe o turno em execução sem apagar o histórico'),
          on: { click: () => void this.stopLocal(agent) },
        }));
      }
      controls.append(h('button', {
        class: 'ui-hub__rename', type: 'button', text: tr('Arquivar'),
        title: tr('Arquiva a sessão no OpenCode: sai do painel sem apagar o histórico'),
        on: { click: () => void this.archiveLocal(agent) },
      }));
      controls.append(h('button', {
        class: 'ui-hub__delete', type: 'button', text: tr('Apagar agente'),
        title: tr('Apaga a sessão e todo o histórico dela no OpenCode'),
        on: { click: () => void this.deleteLocal(agent) },
      }));
    }
    const projectLabel = resolveProjectLabel('local', agent.roomId, { rooms: this.ctx.store.snapshot?.rooms, openProjects: this.currentOpenProjects() });
    const pc = pcVisual('local', 'NOTEBOOK');
    const fixed = this.fixedAgentForLocal(agent);
    const hubItem: HubItem = { key: `local:${agent.id}`, kind: 'local', agent };
    const spend = this.spendStrip(hubItem, fixed);
    const headerActions: HTMLElement[] = [];
    if (fixed) {
      headerActions.push(h('button', {
        class: 'ui-hub__renew', type: 'button', text: tr('Renovar contexto'),
        title: tr('Arquiva a sessão atual e inicia outra com resumo de passagem, mantendo o mesmo agente e o total gasto'),
        on: { click: () => void this.renewFixed(fixed) },
      }));
      headerActions.push(h('button', {
        class: 'ui-hub__head-btn', type: 'button', text: tr('Desafixar'),
        title: tr('Remove o vínculo de agente fixo sem apagar sessão, histórico ou custo'),
        on: { click: () => void this.unfixAgent(fixed) },
      }));
    } else if (agent.provider === 'opencode' && agent.sessionId) {
      headerActions.push(h('button', {
        class: 'ui-hub__head-btn', type: 'button', text: tr('Fixar agente'),
        title: tr('Torna este agente o titular fixo deste projeto neste PC'),
        on: { click: () => void this.fixAgent(hubItem) },
      }));
    }
    const strip = this.directorStrip(`local:${agent.id}`);
    const bannerHost = h('div');
    const headerStatus = localAgentBackgroundRunning(agent, this.ctx.store.snapshot?.agents ?? []) && !['working', 'starting', 'shell'].includes(agent.status)
      ? 'working'
      : agent.status;
    const head = this.header(agent.name, localAgentTask(agent), `${pc.label} · ${projectLabel}`, headerStatus, mode, canModel ? undefined : model, `${pc.label} · ${projectLabel} · ${agent.roomId}`, this.lastReplyAt({ key: `local:${agent.id}`, kind: 'local', agent }), {
      badge: fixed ? h('span', { class: 'ui-hub__fixed-tag', text: tr('Agente fixo') }) : null,
      actions: headerActions, spend,
    });
    this.compactConversationActions(controls);
    const composerEl = this.embedConversationControls(composer, controls);
    this.main.append(
      head,
      ...(strip ? [strip] : []),
      bannerHost,
      this.viewWithLatest(transcript), composerEl);
    await this.loadLocal(agent, transcript, activity, bannerHost);
    this.restoreView(`local:${agent.id}`);
  }

  /** Sobe anexos do compositor (data URL) para o depósito de mensagens e devolve os ids. */
  private async uploadMessageFiles(files: PromptFile[]): Promise<string[]> {
    const ids: string[] = [];
    for (const file of files) {
      const comma = file.uri.indexOf(',');
      const meta = comma > 0 ? file.uri.slice(0, comma) : '';
      const mime = /^data:([\w.+-]+\/[\w.+-]+);base64$/i.exec(meta)?.[1] ?? 'application/octet-stream';
      const data = comma >= 0 ? file.uri.slice(comma + 1) : file.uri;
      const name = file.name || 'arquivo';
      const up = await this.ctx.store.uploadMessageAttachment(name, mime, data);
      if ('error' in up) throw new Error(`${name}: ${up.error}`);
      ids.push(up.id);
    }
    return ids;
  }

  /** Sessão Codex aberta: entra pela fila da sessão (POST /api/messages → codex queue), sem exec resume concorrente. */
  private async sendCodexQueued(
    agent: AgentInfo, prompt: string, transcript: HTMLElement, visibleText: string,
    reportStatus: (value: string) => void, files: PromptFile[] = [],
  ): Promise<void> {
    const attachmentIds = await this.uploadMessageFiles(files);
    const sent = await this.ctx.store.sendMessage(agent.id, prompt, attachmentIds);
    if ('error' in sent) throw new Error(sent.error);
    this.pendingContext = '';
    transcript.append(this.messageBlock('user', tr('Você'), visibleText));
    transcript.scrollTop = transcript.scrollHeight;
    reportStatus(tr('Na fila do Codex: aguardando a sessão…'));
    void this.trackCodexQueueMessage(sent.message, reportStatus);
  }

  /** Acompanha a fila sem bloquear a resposta: entrega confirmada ou erro aparecem no estado do compositor. */
  private async trackCodexQueueMessage(message: OutboxMessage, reportStatus: (value: string) => void): Promise<void> {
    const started = Date.now();
    let delay = 600;
    while (Date.now() - started < 125_000) {
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
      delay = Math.min(3_000, Math.round(delay * 1.4));
      let current: OutboxMessage | null | undefined;
      try {
        current = await this.ctx.store.messageStatus(message.id);
      } catch {
        continue;
      }
      if (current === null) return;
      if (!current) continue;
      if (current.status === 'failed') {
        const text = tr('Não foi entregue ao Codex: {0}', [current.error ?? tr('erro desconhecido')]);
        reportStatus(text);
        this.ctx.announce(text);
        return;
      }
      if (current.status === 'delivered') {
        reportStatus(tr('Entregue à fila do Codex; a resposta aparece quando a sessão concluir.'));
        void this.refresh().then(() => {
          this.lastMainSig = '';
          this.renderList();
          this.renderMain();
        });
        return;
      }
      if (current.status === 'sent') reportStatus(tr('Entregando à sessão do Codex…'));
    }
    reportStatus(tr('Ainda sem confirmação do Codex; confira a sessão.'));
  }

  private async loadLocal(agent: AgentInfo, transcript: HTMLElement, activity?: HTMLElement, bannerHost?: HTMLElement): Promise<void> {
    const running = ['starting', 'working', 'waiting'].includes(agent.status);
    if (agent.provider !== 'opencode' || !agent.sessionId) {
      try {
        const history = await readConversationTranscript(agent.id);
        const rows: HTMLElement[] = [];
        for (const turn of conversationTurns(history.entries)) {
          for (const message of turn.messages) {
            if (message.kind === 'user' || message.kind === 'assistant') {
              rows.push(this.messageBlock(message.kind, message.kind === 'user' ? tr('Você') : agent.name, message.text, message.at, true));
            }
          }
          if (turn.activity.length) {
            const details = h('details', { class: 'ui-hub__analysis' }, h('summary', { text: tr('Ver etapas') }));
            for (const entry of turn.activity) {
              const text = entry.kind === 'tool' ? entry.title : entry.kind === 'thinking' ? tr('Análise') : 'text' in entry ? entry.text : '';
              if (text) details.append(h('p', { text }));
            }
            rows.push(details);
          }
        }
        if (history.truncated) rows.unshift(h('p', { class: 'ui-hub__empty', text: tr('Histórico anterior não carregado.') }));
        transcript.replaceChildren(...(rows.length ? rows : [h('p', { class: 'ui-hub__empty', text: tr('Sem mensagens de texto ainda.') })]));
      } catch {
        // Sem acesso ao histórico local, mantém as atividades disponíveis e mostra a limitação.
        transcript.replaceChildren(h('p', { class: 'ui-hub__empty', text: tr('Não foi possível ler a conversa.') }),
          ...agent.recent.slice(-30).map((act) => h('div', { class: 'ui-hub__event' }, h('small', { text: stamp(act.at) }), h('p', { text: act.kind === 'respond' && act.detail ? act.detail : act.text }))));
      }
      if (activity) this.setActivity(activity, emptyCounts(), running);
      return;
    }
    try {
      const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId)}/messages?limit=200`, { cache: 'no-store' });
      const body = (await res.json().catch(() => ({}))) as { messages?: unknown[]; error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      const rows: HTMLElement[] = [];
      const counts = emptyCounts();
      let lastError: (FxProviderError & { at: number }) | undefined;
      // A API devolve da mais nova para a mais antiga; a tela mostra do começo para o fim.
      for (const raw of (body.messages ?? []).slice().reverse()) {
        const m = raw as { id?: string; type?: string; text?: string; content?: unknown[]; finish?: string; error?: { type?: string; message?: string; status?: number; retryAfterMs?: number }; time?: { created?: number; completed?: number } };
        const at = m.time?.completed ?? m.time?.created;
        if (m.error) {
          lastError = {
            type: m.error.type || 'provider.error',
            message: m.error.message || '',
            ...(typeof m.error.status === 'number' ? { status: m.error.status } : {}),
            ...(typeof m.error.retryAfterMs === 'number' ? { retryAfterMs: m.error.retryAfterMs } : {}),
            at: at ?? Date.now(),
          };
        } else if (m.type === 'user' || (m.type === 'assistant' && m.finish && !/error/i.test(m.finish))) {
          lastError = undefined;
        }
        if (m.type === 'user') {
          // Cada mensagem do usuário começa um turno: o resumo de atividade conta só o turno atual.
          counts.commands = 0; counts.edits = 0; counts.thoughts = 0; counts.reads = 0;
          // A mensagem do usuário vem no campo `text` (fora de `content`).
          const fromParts = (m.content ?? []).flatMap((part) => {
            const p = part as { type?: string; text?: string };
            return p.type === 'text' && p.text ? [p.text] : [];
          }).join('\n').trim();
          const text = this.stripStyleDirective((typeof m.text === 'string' ? m.text : fromParts).trim());
          if (text) rows.push(this.messageBlock('user', tr('Você'), text, at));
          continue;
        }
        if (m.type !== 'assistant') continue;
        const messageKey = m.id ?? String(at ?? rows.length);
        (m.content ?? []).forEach((part, index) => {
          const p = part as {
            type?: string; text?: string; name?: string;
            time?: { created?: number; completed?: number };
            state?: { status?: string };
          };
          const partAt = p.time?.completed ?? p.time?.created ?? at;
          if (!p.text?.trim() && p.type !== 'tool') return;
          if (p.type === 'reasoning') {
            counts.thoughts += 1;
            rows.push(this.analysisBlock(`${messageKey}:${index}`, agent.name, p.text!.trim(), partAt));
          } else if (p.type === 'tool') {
            countTool(counts, p.name ?? '');
            rows.push(this.stepRow({ at: partAt ?? Date.now(), kind: 'tool', text: `Ferramenta: ${p.name ?? tr('ferramenta')}${p.state?.status ? ` — ${p.state.status}` : ''}` }));
          } else if (p.type === 'text') {
            rows.push(this.messageBlock('assistant', agent.name, p.text!.trim(), partAt));
          }
        });
      }
      const lastDiagnosis = lastError ? diagnoseProviderError(lastError) : undefined;
      if (lastError && lastDiagnosis?.kind === 'credits') {
        this.recordCreditNotice(`local:${agent.id}:${lastError.at}`, { agentId: agent.id, name: agent.name });
      }
      if (lastError && lastDiagnosis) rows.push(this.stepRow({ at: lastError.at, kind: 'error', text: lastDiagnosis.text }));
      transcript.replaceChildren(...(rows.length ? rows : [h('p', { class: 'ui-hub__empty', text: tr('Sem mensagens de texto ainda.') })]));
      if (activity) this.setActivity(activity, counts, running);
      if (bannerHost) {
        if (lastError && lastDiagnosis) {
          const policy = this.loadPolicy(`local:${agent.id}`);
          bannerHost.replaceChildren(this.providerBanner(
            lastDiagnosis.text,
            [
              { label: tr('Trocar para DeepSeek pago e retomar'), run: () => void this.recoverLocal(agent, 'troca manual para paga', { switchModel: true, allowPaid: true }) },
              { label: tr('Retomar agora'), run: () => void this.recoverLocal(agent, 'retomada manual') },
            ]));
          if (policy === 'auto' && !running && lastError.status === 429 && !this.recovering.has(`local:${agent.id}`)) {
            void this.recoverLocal(agent, 'limite do modelo grátis', { autoFailure: `${lastError.at}:${lastError.type}:${lastError.message}`, autoStatus: 429 });
          }
        } else {
          bannerHost.replaceChildren();
        }
      }
    } catch (error) {
      transcript.replaceChildren(h('p', { class: 'ui-hub__empty', text: error instanceof Error ? error.message : tr('Não foi possível ler a conversa.') }));
      if (activity) this.setActivity(activity, emptyCounts(), running);
    }
  }

  /** Análise intermediária do agente: fica recolhida, com a hora, e lembra se o usuário abriu. */
  private analysisBlock(key: string, agent: string, text: string, at?: number): HTMLElement {
    const open = this.partOpen.has(key);
    const body = h('div', { class: 'ui-hub__msg-body ui-hub__analysis-body' });
    body.append(renderMarkdown(text));
    const details = h('details', { class: 'ui-hub__analysis' },
      h('summary', {},
        h('strong', { text: `${agent} · ${tr('Análise')}` }),
        at ? h('small', { text: stamp(at) }) : null),
      body) as HTMLDetailsElement;
    details.open = open;
    details.addEventListener('toggle', () => {
      if (!details.isConnected) return;
      if (details.open) this.partOpen.add(key); else this.partOpen.delete(key);
    });
    return details;
  }

  private async switchLocalMode(agent: AgentInfo, mode: string): Promise<void> {
    if (!agent.sessionId) return;
    if ((agent.provider ?? 'claude') === 'claude') {
      const next = mode === 'plan' ? 'plan' : 'build';
      setClaudePrefs(agent.sessionId, { ...getClaudePrefs(agent.sessionId), mode: next });
      this.ctx.announce(next === 'plan' ? tr('Modo Planejar ativado.') : tr('Modo Executar ativado.'));
      this.renderMain();
      this.focusComposer();
      return;
    }
    if (agent.provider === 'codex') {
      const next = mode === 'plan' ? 'plan' : 'build';
      setCodexPrefs(agent.sessionId, { ...getCodexPrefs(agent.sessionId), mode: next });
      this.ctx.announce(next === 'plan' ? tr('Modo Planejar ativado.') : tr('Modo Executar ativado.'));
      this.renderMain();
      this.focusComposer();
      return;
    }
    const current = this.items.find((item): item is Extract<HubItem, { kind: 'local' }> => item.kind === 'local' && item.agent.id === agent.id)?.agent ?? agent;
    const next = mode === 'plan' ? 'plan' : 'build';
    const previous = current.mode;
    const seq = ++this.modeSeq;
    current.mode = next;
    this.renderMain();
    this.focusComposer();
    try {
      const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(current.sessionId)}/agent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent: next }) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      if (seq !== this.modeSeq) return;
      this.ctx.announce(next === 'plan' ? tr('Modo Planejar ativado.') : tr('Modo Executar ativado.'));
      this.ctx.invalidate();
    } catch (error) {
      if (seq !== this.modeSeq) return;
      current.mode = previous;
      this.renderMain();
      this.focusComposer();
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível trocar o modo.'));
    }
  }

  /** Histórico disponível do agente local para levar ao outro motor (mais recente, até 60k). */
  private async localHandoff(agent: AgentInfo): Promise<string> {
    if (agent.provider === 'opencode' && agent.sessionId) {
      try {
        const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId)}/messages?limit=400`, { cache: 'no-store' });
        if (res.ok) {
          const body = (await res.json().catch(() => ({}))) as { messages?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }> };
          const parts: string[] = [];
          let budget = 60_000;
          for (const raw of (body.messages ?? []).slice().reverse()) {
            const text = (raw.content ?? []).flatMap((part) => (part.type === 'text' && part.text ? [part.text] : [])).join('\n').trim();
            if (!text) continue;
            const block = `${raw.type === 'assistant' ? 'Agente' : 'Usuário'}: ${text}`;
            if (block.length > budget) {
              if (!parts.length) parts.unshift(block.slice(-budget));
              break;
            }
            parts.unshift(block);
            budget -= block.length;
          }
          if (parts.length) return parts.join('\n\n---\n\n');
        }
      } catch {
        // segue com o que o painel tem
      }
    }
    const parts: string[] = [];
    let budget = 60_000;
    for (const activity of agent.recent.slice().reverse()) {
      const block = `Agente: ${activity.text}`;
      if (block.length > budget) break;
      parts.unshift(block);
      budget -= block.length;
    }
    return parts.join('\n');
  }

  /** Troca o motor de um agente local, recriando a sessão com o histórico como contexto. */
  private async switchLocalEngine(agent: AgentInfo, target: 'codex' | 'opencode' | 'claude'): Promise<void> {
    const current = this.items.find((item): item is Extract<HubItem, { kind: 'local' }> => item.kind === 'local' && item.agent.id === agent.id)?.agent ?? agent;
    if (!current.sessionId) return;
    if (!window.confirm(tr('Trocar o motor recria a sessão e leva o histórico disponível como contexto. Continuar?'))) return;
    const directory = this.ctx.store.room(current.roomId)?.path ?? current.roomId;
    this.ctx.announce(tr('Preparando a conversa no {0}…', [target === 'codex' ? 'Codex' : target === 'claude' ? 'Claude' : 'OpenCode']));
    try {
      const context = await this.localHandoff(current);
      const prompt = `${context ? `[CONTEXTO DA CONVERSA ANTERIOR]\n${context}\n[FIM DO CONTEXTO]\n\n` : ''}${tr('Continue esta conversa de onde parou, sem repetir o que já foi feito.')}`;
      let createdClaudeSession = '';
      let createdCodexThread = '';
      if (target === 'claude') {
        const modelsRes = await fetch('/api/claude/models', { cache: 'no-store' });
        const modelsBody = (await modelsRes.json().catch(() => ({}))) as { models?: unknown[] };
        const list = normalizeCodexModels(modelsBody.models ?? []);
        const prefs = getClaudePrefs(current.sessionId) ?? getLastClaudePrefs();
        const selection = resolveCodexSelection(list, prefs?.model ?? 'sonnet', prefs?.effort ?? 'medium');
        const chosen = selection?.modelID ?? list[0]?.id ?? 'sonnet';
        const effort = selection?.effort ?? resolveModelEffort(list.find((item) => item.id === chosen), 'medium');
        const res = await fetch('/api/claude/prompt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            directory,
            prompt,
            model: chosen,
            ...(effort ? { effort } : {}),
            mode: current.mode === 'plan' ? 'plan' : 'build',
          }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string; threadId?: string };
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        createdClaudeSession = body.threadId ?? '';
        // A nova sessão já nasce com o modelo/nível escolhidos (inclusive o último nível usado no Claude).
        if (createdClaudeSession) setClaudePrefs(createdClaudeSession, { model: chosen, ...(effort ? { effort } : {}) });
        this.ctx.announce(tr('Conversa continuada no Claude ({0}{1}).', [friendlyModelLabel(chosen), effort ? ` · ${effort}` : '']));
      } else if (target === 'codex') {
        const prefs = getCodexPrefs(current.sessionId);
        const codexRes = await fetch('/api/codex/models', { cache: 'no-store' });
        const codexBody = (await codexRes.json().catch(() => ({}))) as { models?: unknown[] };
        const selection = resolveCodexSelection(normalizeCodexModels(codexBody.models ?? []), prefs?.model, prefs?.effort);
        const res = await fetch('/api/codex/prompt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            directory,
            prompt,
            ...(selection ? { model: selection.modelID, effort: selection.effort } : {}),
            mode: current.mode === 'plan' ? 'plan' : 'build',
          }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string; threadId?: string };
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        createdCodexThread = body.threadId ?? '';
        this.ctx.announce(tr('Conversa continuada no Codex.'));
      } else {
        const modelsRes = await fetch('/api/opencode/models?directory=' + encodeURIComponent(directory), { cache: 'no-store' });
        const modelsBody = (await modelsRes.json().catch(() => ({}))) as { models?: unknown[] };
        const free = normalizeOpenCodeModels(modelsBody.models ?? []).filter((model) => model.free);
        const chosen = free.find((model) => model.providerID === 'opencode' && /deepseek/i.test(`${model.id} ${model.name}`)) ?? free[0];
        if (!chosen) throw new Error(tr('Nenhum modelo gratuito confirmado para continuar no OpenCode.'));
        const res = await fetch('/api/conversations/local/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            directory,
            title: `${tr('Continuação')} · ${current.title ?? resolveProjectLabel('local', current.roomId, { rooms: this.ctx.store.snapshot?.rooms, openProjects: this.currentOpenProjects() })}`,
            prompt,
            model: { id: chosen.id, providerID: chosen.providerID },
          }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string; sessionId?: string };
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        this.ctx.announce(tr('Conversa continuada no OpenCode com {0}. Ajuste o modelo no seletor.', [chosen.name]));
        if (body.sessionId) window.dispatchEvent(new CustomEvent('hub:open-agent', { detail: { agentId: `opencode:${body.sessionId}` } }));
      }
      await this.refresh();
      if (createdClaudeSession || createdCodexThread) {
        // Abre sozinho a nova sessão (o agente novo pode levar um ciclo do observador para aparecer).
        const wanted = createdClaudeSession || createdCodexThread;
        const openNew = (): boolean => {
          const found = this.items.find((item) => item.kind === 'local' && item.agent.sessionId === wanted);
          if (!found || found.kind !== 'local') return false;
          window.dispatchEvent(new CustomEvent('hub:open-agent', { detail: { agentId: found.agent.id } }));
          return true;
        };
        if (!openNew()) {
          for (let attempt = 0; attempt < 4; attempt++) {
            await new Promise((resolve) => window.setTimeout(resolve, 1200));
            await this.refresh();
            if (openNew()) break;
          }
        }
      }
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível trocar o motor.'));
    }
  }

  private async renderFx(worker: FxWorker, task: FxTask): Promise<void> {
    const openProjects = this.currentOpenProjects();
    const project = resolveProjectLabel(worker.id, task.project, { rooms: this.ctx.store.snapshot?.rooms, openProjects });
    const agent = workerAgentName(task, worker.id);
    const fixed = this.fixedAgentForTask(worker, task);
    const hubItem: HubItem = { key: `fx:${worker.id}:${task.id}`, kind: 'fx', worker, task };
    const spend = this.spendStrip(hubItem, fixed);
    const headerActions: HTMLElement[] = [];
    if (fixed) {
      headerActions.push(h('button', {
        class: 'ui-hub__renew', type: 'button', text: tr('Renovar contexto'),
        title: tr('Arquiva a sessão atual e inicia outra com resumo de passagem, mantendo o mesmo agente e o total gasto'),
        on: { click: () => void this.renewFixed(fixed) },
      }));
      headerActions.push(h('button', {
        class: 'ui-hub__head-btn', type: 'button', text: tr('Desafixar'),
        title: tr('Remove o vínculo de agente fixo sem apagar sessão, histórico ou custo'),
        on: { click: () => void this.unfixAgent(fixed) },
      }));
    } else if (task.project) {
      headerActions.push(h('button', {
        class: 'ui-hub__head-btn', type: 'button', text: tr('Fixar agente'),
        title: tr('Torna este agente o titular fixo deste projeto neste PC'),
        on: { click: () => void this.fixAgent(hubItem) },
      }));
    }
    const mode = task.mode === 'plan' ? tr('Planejar') : tr('Executar');
    const transcript = h('div', { class: 'ui-hub__transcript' });
    const activity = this.activityStrip();
    const turns = this.buildTurns(task);
    const counts = emptyCounts();
    for (const event of turns.at(-1)?.steps ?? []) {
      const tool = /^Ferramenta:\s*([^—–-]+)/i.exec(event.text.trim())?.[1]?.trim();
      if (tool) countTool(counts, tool);
      else if (event.kind === 'note') counts.thoughts += 1;
    }
    this.setActivity(activity, counts, ['starting', 'working', 'waiting'].includes(task.state));
    turns.forEach((turn, index) => transcript.append(this.turnCard(task, agent, turn, index)));
    const canMode = task.engine === 'codex' || task.engine === 'claude' || (!!task.sessionId && (worker.version ?? '0.0.0').localeCompare('1.1.19', undefined, { numeric: true }) >= 0);
    const modeValue = task.mode === 'plan' ? 'plan' : 'build';
    const composer = this.composer(async (text, files) => {
      const live = this.selectedItem();
      const liveTask = live && live.kind === 'fx' && live.worker.id === worker.id && live.task.id === task.id ? live.task : task;
      if (['starting', 'working', 'waiting'].includes(liveTask.state)) {
        this.queueFxPrompt(worker.id, task.id, text, files);
        return;
      }
      const sendOnce = async (): Promise<void> => {
        const auto = await this.ragContext(task.project, text);
        const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId: task.id, sessionId: task.sessionId, prompt: this.promptWithStyle(text), userText: text, project: task.project, engine: task.engine, mode: task.mode, providerID: task.provider, modelID: task.model, effort: task.effort, context: [auto, this.pendingContext, task.context].filter(Boolean).join('\n\n'), ...(files.length ? { files } : {}) }),
        });
        if (!res.ok) {
          const failure = await res.json().catch(() => ({})) as { error?: string; code?: string; providerError?: { status?: number } };
          throw new PromptFailure(failure.error ?? `HTTP ${res.status}`, failure.providerError?.status ?? res.status, failure.code);
        }
        this.pendingContext = '';
        await this.refresh();
      };
      await this.restoreFxFreeModel(worker, task);
      try {
        await sendOnce();
      } catch (error) {
        if (error instanceof PromptFailure && error.code === 'turn-active') {
          this.queueFxPrompt(worker.id, task.id, text, files);
          return;
        }
        let message = error instanceof Error ? error.message : '';
        if (!(error instanceof PromptFailure) || error.status !== 429) throw error;
        const key = `fx:${worker.id}:${task.id}`;
        const policy = this.taskPolicy(worker, task);
        const models = await this.loadRemoteModels(worker, task.project).catch(() => [] as ModelOption[]);
        let current = models.find((model) => model.id === task.model && model.providerID === task.provider)
          ?? models.find((model) => model.id === task.model);
        let recoveryError: unknown = error;
        // Limite em modelo gratuito: tenta primeiro alternativas gratuitas (priorizando outro provedor, ex.: OpenRouter).
        for (let attempt = 0; attempt < 3 && policy !== 'paid'; attempt++) {
          const fingerprint = `429:${message}`;
          const next = claimFreeFallback(models, current, this.freeFallbackAttempts, key, fingerprint);
          if (!next) break;
          try {
            if (task.engine !== 'opencode') await this.switchEngine(worker, task, 'opencode', next, '', '', { autoResume: false });
            else await this.applyFxModel(worker, task, next, false, task.effort ?? '');
            current = next;
            await sendOnce();
            this.ctx.announce(tr('Limite atingido; continuei em {0}.', [next.name]));
            return;
          } catch (retryError) {
            recoveryError = retryError;
            message = retryError instanceof Error ? retryError.message : '';
            if (!(retryError instanceof PromptFailure) || retryError.status !== 429) throw retryError;
          }
        }
        // A autorização é consumida antes de uma única tentativa paga.
        if (recoveryError instanceof PromptFailure && recoveryError.status === 429
          && current && priceStateOf(current) === 'free'
          && !pickDiverseFreeFallback(models, current, this.freeFallbackAttempts.excluded(key))) {
          const paid = this.spendAuthorizations.claim(key, models, { status: 429, fingerprint: recoveryError.message }, policy);
          if (paid) {
            this.freeModelRestorations.remember(key, current);
            if (task.engine !== 'opencode') await this.switchEngine(worker, task, 'opencode', paid, '', '', { autoResume: false });
            else await this.applyFxModel(worker, task, paid, true, task.effort ?? '');
            await sendOnce();
            this.ctx.announce(tr('Limite atingido; continuei em {0}.', [paid.name]));
            return;
          }
        }
        const state = this.freeFallbackAttempts.status(key);
        this.ctx.announce(tr('Limite informado pelo provedor {0}. Contingências tentadas: {1}. Confira o modelo antes de reenviar.', [current?.providerID ?? task.provider ?? '—', String(state.attempts)]));
        throw recoveryError instanceof Error ? recoveryError : error;
      }
    }, canMode ? {
      current: modeValue,
      label: modeValue === 'plan' ? tr('Planejar') : tr('Executar'),
      toggle: () => void this.switchFxMode(worker, task, modeValue === 'plan' ? 'build' : 'plan'),
    } : undefined, activity);
    const controls = h('div', { class: 'ui-hub__controls' });
    const model = modelLabel(task.model, task.provider, task.free, task.effort);
    const policy = this.taskPolicy(worker, task);
    const policySelect = h('select', { class: 'ui-hub__model ui-hub__policy', attrs: { 'aria-label': tr('Política de modelo'), title: tr('Econômico automático: usa a grátis escolhida e, ao limitar, tenta outra grátis; nunca troca para paga sem sua autorização. Pago direto: usa a paga. Só grátis: não gasta.') } }) as HTMLSelectElement;
    policySelect.append(new Option(tr('Automático'), 'auto'), new Option(tr('Pago direto'), 'paid'), new Option(tr('Só grátis'), 'free'));
    policySelect.value = policy;
    policySelect.addEventListener('change', () => void this.setTaskPolicy(worker, task, policySelect.value as ModelPolicy));
    controls.append(policySelect);
    if (policy === 'auto' && task.engine === 'opencode') controls.append(spendAuthorizationControl(
      `fx:${worker.id}:${task.id}`, this.spendAuthorizations,
      () => this.loadRemoteModels(worker, task.project), (message) => this.ctx.announce(message)));
    const providerError = this.lastProviderError(task);
    const pending = this.pendingTurn(task);
    const canModel = task.engine !== 'codex' && task.engine !== 'claude' && !!task.sessionId;
    const codexReady = (worker.version ?? '0.0.0').localeCompare('1.1.44', undefined, { numeric: true }) >= 0;
    const codexModelReady = task.engine === 'codex' && codexReady;
    const claudeReady = (worker.version ?? '0.0.0').localeCompare(FX_WORKER_CLAUDE_MIN_VERSION, undefined, { numeric: true }) >= 0;
    const claudeModelReady = task.engine === 'claude' && (claudeReady || !!worker.claude);
    const showEngineModel = canModel || codexModelReady || claudeModelReady;
    if (showEngineModel) {
      controls.append(this.engineModelControl(worker, task));
    } else if (task.engine === 'codex') {
      controls.append(this.engineSwitch(worker.id, task.project));
      controls.append(h('span', { class: 'ui-hub__chip is-warning', text: tr('Atualize o Worker para trocar modelo no Codex'), title: tr('A troca de modelo no mesmo thread exige Worker 1.1.44 ou maior') }));
    } else if (task.engine === 'claude') {
      controls.append(h('span', { class: 'ui-hub__chip is-warning', text: tr('Atualize o Worker para usar Claude'), title: tr('O motor Claude no Worker exige a versão {0} ou maior', [FX_WORKER_CLAUDE_MIN_VERSION]) }));
    } else {
      controls.append(h('span', { class: `ui-hub__chip ${modelTone(task.free)}`, text: model, title: model }));
    }
    controls.append(h('span', { class: 'ui-hub__chip', text: worker.name }));
    if (worker.desktop === false) controls.append(h('span', { class: 'ui-hub__chip is-warning', text: tr('sem desktop'), title: tr('Worker sem desktop: automacao de tela indisponivel') }));
    const pc = pcVisual(worker.id, worker.name);
    const headerStatus = workerTaskBackgroundRunning(task) ? 'working' : task.state;
    const head = this.header(agent, workerAgentTask(task), `${pc.label} · ${project}`, headerStatus, mode, canModel ? undefined : model, `${pc.label} · ${project} · ${task.project}`, this.lastReplyAt({ key: `fx:${worker.id}:${task.id}`, kind: 'fx', worker, task }), {
      badge: fixed ? h('span', { class: 'ui-hub__fixed-tag', text: tr('Agente fixo') }) : null,
      actions: headerActions, spend,
    });
    controls.append(h('button', {
      class: 'ui-hub__rename', type: 'button', text: tr('Renomear agente'),
      title: tr('Renomear no servidor: o novo nome vale no Escritório, na Diretoria, aqui e na cena'),
      on: { click: () => void this.renameTask(worker, task) },
    }));
    controls.append(h('button', {
      class: 'ui-hub__rename', type: 'button', text: tr('Renomear tarefa'),
      title: tr('Alterar o nome da tarefa no Worker: vale no Escritório, na Diretoria, aqui e na cena'),
      on: { click: () => void this.renameFxTaskTitle(worker, task) },
    }));
    const activeTask = task.state === 'starting' || task.state === 'working' || task.state === 'waiting';
    if (activeTask && task.sessionId) {
      controls.append(h('button', {
        class: 'ui-hub__rename', type: 'button', text: tr('Parar'),
        title: tr('Interrompe a tarefa no Worker sem remover a conversa'),
        on: { click: () => void this.stopTask(worker, task) },
      }));
    }
    controls.append(h('button', {
      class: 'ui-hub__rename', type: 'button', text: tr('Arquivar'),
      title: tr('Tira do painel sem apagar a tarefa nem o histórico no Worker'),
      on: { click: () => void this.archiveTask(worker, task) },
    }));
    if (!activeTask) {
      controls.append(h('button', {
        class: 'ui-hub__delete', type: 'button', text: tr('Apagar agente'),
        title: tr('Remove esta tarefa e o histórico dela desta tela'),
        on: { click: () => void this.removeTask(worker, task) },
      }));
    }
    const strip = this.directorStrip(`fx:${worker.id}:${task.id}`);
    const providerDiagnosis = providerError ? diagnoseProviderError(providerError) : undefined;
    const approvalBlocked = task.engine === 'codex' && reportedApprovalFailure(this.buildTurns(task).at(-1)?.answers.at(-1)?.text ?? '');
    const banner = approvalBlocked
      ? this.providerBanner(tr('O Codex relatou falha de aprovação. Confira o resultado antes de retomar. Você pode selecionar OpenCode no campo Motor.'), [], tr('Falha de aprovação'))
      : task.failureKind === 'path' && task.state === 'failed' && pending
      ? this.providerBanner(
        repairUtf8Mojibake(task.error || tr('Escolha a pasta específica do projeto.')),
        [{ label: tr('Retomar agora'), run: () => void this.resumePersisted(worker, task, 'retomada manual') }],
        tr('Falha na pasta do projeto'),
      )
      : providerError || (pending && task.state === 'failed')
      ? this.providerBanner(
        providerDiagnosis
          ? providerDiagnosis.text
          : repairUtf8Mojibake(task.error || tr('O turno ficou sem resposta.')),
        providerDiagnosis?.kind === 'credits' && task.free === false
          ? [{ label: tr('Trocar para modelo gratuito'), run: () => void this.recoverFxTask(worker, task, 'troca para gratuito', { switchFree: true }) }]
          : [
          { label: tr('Trocar para DeepSeek pago e retomar'), run: () => void this.recoverFxTask(worker, task, 'troca manual para paga', { switchModel: true, allowPaid: true }) },
          ...(pending ? [{ label: tr('Retomar agora'), run: () => void this.resumePersisted(worker, task, 'retomada manual') }] : []),
        ])
      : pending && policy !== 'free'
        ? this.providerBanner(tr('Último turno sem resposta.'), [{ label: tr('Retomar agora'), run: () => void this.resumePersisted(worker, task, 'retomada manual') }])
        : null;
    if (providerError && providerError.status === 429 && policy === 'auto' && task.free === true && pending && !this.recovering.has(`fx:${worker.id}:${task.id}`)) {
      void this.recoverFxTask(worker, task, 'limite do modelo grátis', { autoFailure: `${providerError.at ?? ''}:${providerError.type}:${providerError.message}`, autoStatus: 429 });
    }
    this.compactConversationActions(controls);
    const composerEl = this.embedConversationControls(composer, controls);
    const queued = this.fxPromptQueue.get(`fx:${worker.id}:${task.id}`) ?? [];
    const queueNote = queued.length
      ? h('div', { class: 'ui-hub__queue-note' },
        h('span', { class: 'ui-hub__chip is-warning', text: tr('{0} mensagem(ns) na fila', [queued.length]) }),
        h('span', { class: 'ui-hub__queue-preview', text: queued[0].text.replace(/\s+/g, ' ').trim().slice(0, 140) }))
      : null;
    this.main.append(head, ...(strip ? [strip] : []), ...(banner ? [banner] : []), ...(queueNote ? [queueNote] : []), this.viewWithLatest(transcript), composerEl);
    this.restoreView(`fx:${worker.id}:${task.id}`);
  }

  /** Mantém modelo, nível e interrupção acessíveis; organiza ações secundárias. */
  private compactConversationActions(controls: HTMLElement): void {
    const actions = [...controls.querySelectorAll<HTMLButtonElement>(':scope > button.ui-hub__rename, :scope > button.ui-hub__delete')]
      .filter((button) => button.textContent !== tr('Parar'));
    if (!actions.length) return;
    const menu = h('details', { class: 'ui-hub__actions' },
      h('summary', { text: tr('Ações') }),
      h('div', { class: 'ui-hub__actions-list' }, ...actions));
    controls.append(menu);
  }

  /** Mantém as opções da conversa junto ao campo de mensagem, como antes. */
  private embedConversationControls(composer: HTMLElement, controls: HTMLElement): HTMLElement {
    controls.classList.add('ui-hub__composer-controls');
    const model = controls.querySelector<HTMLElement>(':scope > .ui-hub__codex-models');
    if (model) controls.prepend(model);
    const policy = controls.querySelector<HTMLSelectElement>(':scope > .ui-hub__policy');
    if (policy) {
      const cost = h('details', { class: 'ui-hub__cost-menu' },
        h('summary', { text: `${tr('Custo')} · ${policy.selectedOptions[0]?.textContent ?? ''}` }),
        h('div', { class: 'ui-hub__cost-options' },
          h('small', { text: tr('Automático tenta outras opções gratuitas. A contingência paga é opcional.') })));
      policy.replaceWith(cost);
      cost.querySelector('.ui-hub__cost-options')?.prepend(policy);
      const paid = controls.querySelector<HTMLElement>(':scope > .ui-hub__actions');
      const options = cost.querySelector('.ui-hub__cost-options');
      if (paid && options) options.append(paid);
    }
    const box = h('div', { class: 'ui-hub__input-box' });
    const children = [...composer.childNodes];
    const actions = composer.querySelector('.ui-hub__composer-actions');
    const buttons = actions?.querySelector('.ui-hub__composer-buttons');
    const left = actions?.querySelector('.ui-hub__composer-left');
    const attach = buttons?.querySelector<HTMLButtonElement>('.ui-hub__attach');
    const send = buttons?.querySelector<HTMLButtonElement>('.ui-hub__send');
    if (attach && left) {
      attach.textContent = '+';
      attach.title = tr('Anexar arquivo');
      left.prepend(attach);
    }
    if (send) {
      send.setAttribute('aria-label', tr('Enviar'));
      send.title = tr('Enviar');
      send.textContent = '↑';
    }
    if (buttons) buttons.prepend(controls);
    // Cada controle mantém seu seletor e seu rótulo acessível na barra do campo.
    for (const select of controls.querySelectorAll<HTMLSelectElement>('select')) {
      const updateTitle = () => {
        if (select.selectedOptions[0]) select.title = select.selectedOptions[0].textContent ?? '';
      };
      updateTitle();
      select.addEventListener('change', updateTitle);
    }
    for (const child of children) {
      box.append(child);
    }
    composer.replaceChildren(box);
    return composer;
  }

  /** Envolve o transcript com o botão flutuante "Ir para o mais recente". */
  private viewWithLatest(transcript: HTMLElement): HTMLElement {
    const latest = h('button', {
      class: 'ui-hub__latest',
      type: 'button',
      attrs: { 'aria-label': tr('Ir para o mais recente') },
      on: {
        click: () => {
          transcript.scrollTo({ top: transcript.scrollHeight, behavior: 'smooth' });
          latest.hidden = true;
        },
      },
    }, h('span', { text: '↓', attrs: { 'aria-hidden': 'true' } }), h('span', { text: tr('Ir para o mais recente') }));
    latest.hidden = true;
    const update = (): void => {
      latest.hidden = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 48;
    };
    transcript.addEventListener('scroll', update, { passive: true });
    requestAnimationFrame(update);
    return h('div', { class: 'ui-hub__view' }, transcript, latest);
  }

  private closeRelay(): void {
    this.relayEl?.remove();
    this.relayEl = null;
  }

  /** Envia uma mensagem a outro agente (local ou de outro PC) e mostra a resposta. */
  private async openRelay(): Promise<void> {
    this.closeRelay();
    const status = h('p', { class: 'ui-hub__relay-status', text: '' });
    const text = h('textarea', {
      class: 'ui-hub__relay-text',
      attrs: { placeholder: tr('Mensagem para o outro agente...') },
    }) as HTMLTextAreaElement;
    const select = h('select', { class: 'ui-hub__relay-target' }) as HTMLSelectElement;
    select.append(h('option', { attrs: { value: '' }, text: tr('Carregando agentes...') }));
    const reply = h('div', { class: 'ui-hub__relay-reply' });
    reply.hidden = true;
    const send = h('button', { class: 'ui-hub__relay-send', type: 'button', text: tr('Enviar') }) as HTMLButtonElement;
    send.disabled = true;
    const close = h('button', { class: 'ui-hub__relay-close', type: 'button', text: '✕', attrs: { 'aria-label': tr('Fechar') }, on: { click: () => this.closeRelay() } });
    const card = h('div', { class: 'ui-hub__relay-card' },
      h('h3', { text: tr('Falar com outro agente') }),
      h('p', { class: 'ui-hub__relay-hint', text: tr('Escolha o agente, escreva a mensagem e veja a resposta aqui.') }),
      select,
      text,
      status,
      h('div', { class: 'ui-hub__relay-actions' }, send, close),
      reply);
    const backdrop = h('div', { class: 'ui-hub__relay-backdrop' }, card);
    backdrop.addEventListener('click', (event) => { if (event.target === backdrop) this.closeRelay(); });
    this.relayEl = backdrop;
    this.el.append(backdrop);
    text.focus();

    type RelayTarget =
      | { kind: 'local'; agent: AgentInfo }
      | { kind: 'director'; director: HubDirector }
      | { kind: 'fx'; worker: FxWorker; task: FxTask };
    const options: Array<{ value: string; label: string }> = [];
    const targets = new Map<string, RelayTarget>();
    for (const item of this.items) {
      if (item.kind === 'local' && item.agent.sessionId && item.agent.provider === 'opencode') {
        const value = `l:${item.agent.id}`;
        options.push({ value, label: `${tr('Notebook')} — ${item.agent.name} · ${localAgentTask(item.agent)}` });
        targets.set(value, { kind: 'local', agent: item.agent });
      } else if (item.kind === 'director') {
        const value = `d:${item.director.id}`;
        options.push({ value, label: `♛ ${tr('Diretoria')} — ${item.director.name} · ${item.director.pcName ?? ''}` });
        targets.set(value, { kind: 'director', director: item.director });
      }
    }
    try {
      const res = await fetch('/api/fx-workers', { cache: 'no-store' });
      const body = (await res.json()) as { workers?: FxWorker[] };
      const workers = (body.workers ?? []).filter((worker) => worker.status === 'online');
      const groups = await Promise.all(workers.map(async (worker) => {
        try {
          const tasksRes = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/tasks`, { cache: 'no-store' });
          const tasks = (await tasksRes.json()) as { tasks?: FxTask[] };
          const pcName = pcDisplayName(worker.id, worker.name);
          return (tasks.tasks ?? []).map((task) => ({ worker, task, label: `${pcName} — ${workerAgentName(task, worker.id)} · ${workerAgentTask(task)}` }));
        } catch { return []; }
      }));
      for (const row of groups.flat()) {
        const value = `r:${row.worker.id}:${row.task.id}`;
        options.push({ value, label: row.label });
        targets.set(value, { kind: 'fx', worker: row.worker, task: row.task });
      }
    } catch { /* sem gateway: só locais */ }
    if (!this.relayEl) return;
    select.replaceChildren(...(options.length
      ? options.map((option) => h('option', { attrs: { value: option.value }, text: option.label }))
      : [h('option', { attrs: { value: '' }, text: tr('Nenhum agente disponível.') })]));
    send.disabled = !options.length;

    send.addEventListener('click', async () => {
      const value = select.value;
      const message = text.value.trim();
      const target = targets.get(value);
      if (!value || !message || !target) { status.textContent = tr('Escolha o agente e escreva a mensagem.'); return; }
      send.disabled = true; select.disabled = true; text.disabled = true;
      status.textContent = tr('Enviando mensagem...');
      reply.hidden = true;
      try {
        if (target.kind === 'local') {
          const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(target.agent.sessionId ?? '')}/prompt`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: message }),
          });
          if (!res.ok) {
            const err = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(err.error ?? `HTTP ${res.status}`);
          }
          this.pendingContext = '';
          const key = `local:${target.agent.id}`;
          this.select(key);
          this.closeRelay();
          this.lastListSig = ''; this.lastMainSig = '';
          this.renderList(); this.renderMain();
          void this.refresh().then(() => { this.lastListSig = ''; this.lastMainSig = ''; this.renderList(); this.renderMain(); });
          this.ctx.announce(tr('Mensagem enviada para {0}.', [target.agent.name]));
        } else if (target.kind === 'fx') {
          const task = target.task;
          const res = await fetch(`/api/fx-workers/${encodeURIComponent(target.worker.id)}/prompt`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              taskId: task.id, sessionId: task.sessionId, prompt: message, userText: message,
              project: task.project, engine: task.engine, mode: task.mode,
              providerID: task.provider, modelID: task.model, effort: task.effort, context: task.context,
            }),
          });
          if (!res.ok) {
            const err = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(err.error ?? `HTTP ${res.status}`);
          }
          const key = `fx:${target.worker.id}:${task.id}`;
          this.select(key);
          this.closeRelay();
          this.lastListSig = ''; this.lastMainSig = '';
          this.renderList(); this.renderMain();
          void this.refresh().then(() => { this.lastListSig = ''; this.lastMainSig = ''; this.renderList(); this.renderMain(); });
          this.ctx.announce(tr('Mensagem enviada para {0}.', [workerAgentName(task, target.worker.id)]));
        } else {
          // Diretor: o fluxo completo (resposta/delegação) roda em segundo plano; a conversa já abre com a mensagem.
          const key = `director:${target.director.id}`;
          this.select(key);
          this.closeRelay();
          this.lastListSig = ''; this.lastMainSig = '';
          this.renderList(); this.renderMain();
          void sendDirectorMessage(target.director.id, message).then(async (result) => {
            if (!result.ok) this.ctx.announce(result.error);
            await this.refresh();
            this.lastListSig = ''; this.lastMainSig = '';
            this.renderList(); this.renderMain();
          }).catch((error) => {
            this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível entregar.'));
          });
          setTimeout(() => {
            void this.refresh().then(() => { this.lastListSig = ''; this.lastMainSig = ''; this.renderList(); this.renderMain(); });
          }, 900);
        }
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : tr('Não foi possível entregar.');
      } finally {
        send.disabled = false; select.disabled = false; text.disabled = false;
      }
    });
  }

  private restoreView(key: string): void {
    const state = this.viewState.get(key);
    const transcript = this.main.querySelector<HTMLElement>('.ui-hub__transcript');
    const apply = (): void => {
      if (!transcript) return;
      transcript.scrollTop = !state || state.atLatest ? transcript.scrollHeight : state.scrollTop;
    };
    if (transcript) {
      apply();
      // O markdown, as etapas e as imagens podem crescer depois do primeiro layout; reaplica em dois quadros.
      requestAnimationFrame(() => { apply(); requestAnimationFrame(apply); });
    }
    const composer = this.main.querySelector<HTMLTextAreaElement>('.ui-hub__composer');
    if (composer && state?.draft && !composer.value) {
      composer.value = state.draft;
      try { composer.setSelectionRange(state.caret, state.caret); } catch { /* campo ainda não montado */ }
    }
    if (composer && state?.focused) composer.focus();
  }

  private focusComposer(): void {
    requestAnimationFrame(() => this.main.querySelector<HTMLTextAreaElement>('.ui-hub__composer')?.focus());
  }

  private async switchFxMode(worker: FxWorker, task: FxTask, mode: string): Promise<void> {
    const current = this.items.find((item): item is Extract<HubItem, { kind: 'fx' }> => item.kind === 'fx' && item.task.id === task.id)?.task ?? task;
    const next = mode === 'plan' ? 'plan' : 'build';
    const previous = current.mode;
    const seq = ++this.modeSeq;
    current.mode = next;
    this.renderMain();
    this.focusComposer();
    try {
      const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: current.id, sessionId: current.sessionId, engine: current.engine, mode: next }),
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      if (seq !== this.modeSeq) return;
      this.ctx.announce(next === 'plan' ? tr('Modo Planejar ativado.') : tr('Modo Executar ativado.'));
      await this.refresh();
    } catch (error) {
      if (seq !== this.modeSeq) return;
      current.mode = previous;
      this.renderMain();
      this.focusComposer();
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível trocar o modo.'));
    }
  }

  private async loadCodexModels(worker: FxWorker): Promise<CodexModelOption[]> {
    const cached = this.codexModelCache.get(worker.id);
    if (cached) return cached;
    const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/codex-models`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const data = (await res.json().catch(() => ({}))) as { models?: unknown[]; error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    const models = normalizeCodexModels(data.models ?? []);
    this.codexModelCache.set(worker.id, models);
    return models;
  }

  private async loadClaudeModels(worker: FxWorker): Promise<CodexModelOption[]> {
    const cached = this.claudeModelCache.get(worker.id);
    if (cached) return cached;
    const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/claude-models`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const data = (await res.json().catch(() => ({}))) as { models?: unknown[]; error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    const models = normalizeCodexModels(data.models ?? []);
    this.claudeModelCache.set(worker.id, models);
    return models;
  }

  /** Busca o histórico do projeto e devolve contexto só quando a correspondência é alta. */
  private async ragContext(project: string, query: string): Promise<string> {
    if (!project || !query.trim()) return '';
    try {
      const res = await fetch(`/api/memory/rag?project=${encodeURIComponent(project)}&q=${encodeURIComponent(query.slice(0, 2_000))}&limit=3`, { cache: 'no-store' });
      if (!res.ok) return '';
      const body = (await res.json().catch(() => ({}))) as { decision?: string; text?: string };
      if (body.decision === 'medium' && !this.ragNotified.has(project)) {
        this.ragNotified.add(project);
        this.ctx.announce(tr('Há conversas relacionadas no Histórico deste projeto. Use “Usar” para incluí-las.'));
      }
      return body.decision === 'high' && typeof body.text === 'string' ? body.text : '';
    } catch { return ''; }
  }

  private isLimitError(message: string): boolean {
    return /(limite|limit|quota|429|rate.?limit|esgot|exceed|usage|sem cr[eé]dito)/i.test(message);
  }

  private paidDeepSeek(models: ModelOption[], current?: ModelOption): ModelOption | undefined {
    return pickPaidDeepSeek(models, current);
  }

  private async restoreLocalFreeModel(agent: AgentInfo): Promise<void> {
    const key = `local:${agent.id}`;
    const previous = this.freeModelRestorations.get(key);
    if (!previous) return;
    const model = (await this.loadLocalModels(agent)).find((m) => m.id === previous.id && m.providerID === previous.providerID && priceStateOf(m) === 'free');
    if (!model || !agent.sessionId) throw new Error(tr('Não foi possível restaurar o modelo gratuito.'));
    const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId)}/model`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerID: model.providerID, modelID: model.id, paidApproved: false }),
    });
    if (!res.ok) throw new Error(tr('Não foi possível restaurar o modelo gratuito.'));
    agent.model = model.id;
    agent.provider = model.providerID as typeof agent.provider;
    this.freeModelRestorations.clear(key);
  }

  private async restoreFxFreeModel(worker: FxWorker, task: FxTask): Promise<void> {
    const key = `fx:${worker.id}:${task.id}`;
    const previous = this.freeModelRestorations.get(key);
    if (!previous) return;
    const model = (await this.loadRemoteModels(worker, task.project)).find((m) => m.id === previous.id && m.providerID === previous.providerID && priceStateOf(m) === 'free');
    if (!model) throw new Error(tr('Não foi possível restaurar o modelo gratuito.'));
    await this.applyFxModel(worker, task, model, false);
    this.freeModelRestorations.clear(key);
  }

  /** Aplica o modelo na sessão OpenCode do Worker (mesma sessão, mantém contexto). */
  private async applyFxModel(worker: FxWorker, task: FxTask, choice: ModelOption, paidApproved: boolean, variant = ''): Promise<void> {
    if (!task.sessionId) throw new Error(tr('A sessão ainda não iniciou.'));
    const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/model`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId: task.id, sessionId: task.sessionId, project: task.project, mode: task.mode, providerID: choice.providerID, modelID: choice.id, paidApproved, ...(variant ? { effort: variant } : {}) }),
    });
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
    task.model = choice.id;
    task.provider = choice.providerID;
    task.free = priceStateOf(choice) === 'free';
    if (variant) task.effort = variant;
  }

  /** Reenvia a retomada do turno pendente na tarefa do Worker. */
  private async resumeFxTask(worker: FxWorker, task: FxTask, reason: string): Promise<boolean> {
    const prompt = this.resumeInstruction(task, reason);
    if (!prompt) return false;
    const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/prompt`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: task.id, sessionId: task.sessionId, prompt, userText: `[retomada] ${reason}`,
        project: task.project, engine: task.engine, mode: task.mode, providerID: task.provider, modelID: task.model, effort: task.effort,
        context: this.conversationHandoff(task).slice(-30_000),
      }),
    });
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
    await this.refresh();
    return true;
  }

  /**
   * Retoma o turno pendente. Sem autorização explícita (botão do banner ou política "Pago direto"),
   * só troca para outra gratuita; nunca faz fallback automático para modelo pago.
   */
  private async recoverFxTask(worker: FxWorker, task: FxTask, reason: string, options: { switchModel?: boolean; switchFree?: boolean; allowPaid?: boolean; autoFailure?: string; autoStatus?: number } = {}): Promise<void> {
    const key = `fx:${worker.id}:${task.id}`;
    if (this.recovering.has(key)) return;
    this.recovering.add(key);
    const live = this.items.find((item): item is Extract<HubItem, { kind: 'fx' }> => item.kind === 'fx' && item.task.id === task.id)?.task ?? task;
    try {
      const models = await this.loadRemoteModels(worker, live.project).catch(() => [] as ModelOption[]);
      const current = models.find((model) => model.id === live.model && model.providerID === live.provider)
        ?? models.find((model) => model.id === live.model);
      if (options.switchFree) {
        const free = pickFreeFallback(models, current);
        if (!free) throw new Error(tr('Nenhum modelo gratuito confirmado disponível neste computador.'));
        await this.applyFxModel(worker, live, free, false);
        await this.refresh();
        this.ctx.announce(tr('Modelo gratuito selecionado. Confira o resultado antes de enviar novamente.'));
        return;
      }
      if (options.autoFailure && (!current || priceStateOf(current) !== 'free' || !this.freeFallbackAttempts.claim(key, options.autoFailure, current))) return;
      const paidAuthorized = !options.autoFailure && (options.allowPaid === true || this.taskPolicy(worker, live) === 'paid');
      let choice: ModelOption | undefined;
      if (live.engine !== 'opencode') {
        if (!paidAuthorized) throw new Error(tr('A troca para modelo pago exige sua autorização explícita.'));
        choice = this.paidDeepSeek(models, current);
        if (!choice) throw new Error(tr('Nenhum modelo DeepSeek pago disponível no catálogo deste PC.'));
        await this.switchEngine(worker, live, 'opencode', choice, '', '', { autoResume: false });
      } else if (options.switchModel === true) {
        if (!paidAuthorized) throw new Error(tr('A troca para modelo pago exige sua autorização explícita.'));
        choice = this.paidDeepSeek(models, current);
        if (!choice) throw new Error(tr('Nenhum modelo DeepSeek pago disponível no catálogo deste PC.'));
        await this.applyFxModel(worker, live, choice, true, live.effort ?? '');
      } else if (live.free === true || (current && priceStateOf(current) !== 'paid')) {
        if (paidAuthorized) {
          choice = this.paidDeepSeek(models, current);
          if (choice) await this.applyFxModel(worker, live, choice, true, live.effort ?? '');
        }
        if (!choice) {
          choice = options.autoFailure
            ? pickDiverseFreeFallback(models, current, this.freeFallbackAttempts.excluded(key))
            : pickFreeFallback(models, current);
          if (!choice && options.autoFailure && options.autoStatus === 429) {
            choice = this.spendAuthorizations.claim(key, models, { status: options.autoStatus, fingerprint: options.autoFailure }, this.taskPolicy(worker, live));
            if (choice && current) {
              this.freeModelRestorations.remember(key, current);
              await this.applyFxModel(worker, live, choice, true, live.effort ?? '');
            }
          }
          if (!choice) {
            this.ctx.announce(tr('Nenhum outro modelo gratuito disponível. Use o botão de troca para modelo pago para autorizar o custo.'));
            return;
          }
          if (priceStateOf(choice) !== 'paid') await this.applyFxModel(worker, live, choice, false, live.effort ?? '');
        }
      }
      this.ctx.announce(tr('Retomando turno pendente em {0}…', [choice?.name || live.model || 'DeepSeek']));
      await this.resumeFxTask(worker, live, reason);
      this.ctx.announce(tr('Retomada enviada; aguardando resposta do agente.'));
      this.lastMainSig = '';
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível retomar a tarefa.'));
    } finally {
      this.recovering.delete(key);
      this.renderMain();
    }
  }

  /** Instrução de retomada para agente local OpenCode (usa a última mensagem sem resposta). */
  private async localResumeInstruction(agent: AgentInfo, reason: string): Promise<string> {
    if (!agent.sessionId) return '';
    let userText = '';
    const steps: string[] = [];
    let hasAnswer = false;
    try {
      const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(agent.sessionId)}/messages?limit=40`, { cache: 'no-store' });
      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { messages?: Array<{ type?: string; text?: string; time?: { created?: number }; content?: Array<{ type?: string; text?: string; name?: string }> }> };
        for (const raw of (body.messages ?? []).slice().reverse()) {
          if (raw.type === 'user') { userText = (raw.text ?? (raw.content ?? []).flatMap((part) => part.type === 'text' && part.text ? [part.text] : []).join('\n')).trim(); hasAnswer = false; steps.length = 0; }
          else if (raw.type === 'assistant') {
            const texts = (raw.content ?? []).flatMap((part) => part.type === 'text' && part.text ? [part.text.trim()] : []).filter(Boolean);
            if (texts.length && userText) hasAnswer = true;
            for (const part of raw.content ?? []) if (part.type === 'tool' && part.name) steps.push(`Ferramenta: ${part.name}`);
          }
        }
      }
    } catch { /* usa o que tiver */ }
    if (!userText) return '';
    if (hasAnswer) return '';
    const lines = [
      '[RETOMADA AUTOMÁTICA]',
      `Continue o turno pendente de onde parou (${reason}).`,
      'Não repita ações/ferramentas que já foram concluídas; se a ação anterior já produziu o resultado, apenas conclua a resposta.',
      `Mensagem original do usuário:\n${userText}`,
    ];
    if (steps.length) lines.push(`Etapas já executadas:\n${steps.slice(-12).map((step) => `- ${step}`).join('\n')}`);
    lines.push('Conclua a tarefa ou explique objetivamente o que ainda falta.');
    return lines.join('\n\n');
  }

  /** Retoma o agente local; fallback automático só para outra gratuita, paga só com autorização explícita. */
  private async recoverLocal(agent: AgentInfo, reason: string, options: { switchModel?: boolean; allowPaid?: boolean; autoFailure?: string; autoStatus?: number } = {}): Promise<void> {
    const key = `local:${agent.id}`;
    if (this.recovering.has(key) || !agent.sessionId) return;
    this.recovering.add(key);
    const live = this.items.find((item): item is Extract<HubItem, { kind: 'local' }> => item.kind === 'local' && item.agent.id === agent.id)?.agent ?? agent;
    try {
      const prompt = await this.localResumeInstruction(live, reason);
      if (!prompt) { this.ctx.announce(tr('Não há turno pendente para retomar.')); return; }
      const models = await this.loadLocalModels(live).catch(() => [] as ModelOption[]);
      const current = models.find((m) => m.id === live.model && m.providerID === live.provider)
        ?? models.find((m) => m.id === live.model);
      if (options.autoFailure && (!current || priceStateOf(current) !== 'free' || !this.freeFallbackAttempts.claim(key, options.autoFailure, current))) return;
      const currentPrice = current ? priceStateOf(current) : undefined;
      const needSwitch = options.switchModel === true || !current || currentPrice !== 'paid' || current.providerID !== 'deepseek';
      if (needSwitch) {
        const paidAuthorized = !options.autoFailure && (options.allowPaid === true || this.loadPolicy(`local:${agent.id}`) === 'paid');
        let choice: ModelOption | undefined;
        if (paidAuthorized) {
          choice = this.paidDeepSeek(models, current);
          if (!choice) throw new Error(tr('Nenhum modelo DeepSeek pago disponível no catálogo local.'));
        } else {
          choice = options.autoFailure
            ? pickDiverseFreeFallback(models, current, this.freeFallbackAttempts.excluded(key))
            : pickFreeFallback(models, current);
          if (!choice && options.autoFailure && options.autoStatus === 429) {
            choice = this.spendAuthorizations.claim(key, models, { status: options.autoStatus, fingerprint: options.autoFailure }, this.loadPolicy(key));
          }
          if (!choice) {
            this.ctx.announce(tr('Nenhum outro modelo gratuito disponível. Use o botão de troca para modelo pago para autorizar o custo.'));
            return;
          }
        }
        const paid = priceStateOf(choice) === 'paid';
        if (paid && !paidAuthorized && !options.autoFailure) throw new Error(tr('A troca para modelo pago exige sua autorização explícita.'));
        if (paid && options.autoFailure && current) this.freeModelRestorations.remember(key, current);
        const applied = await fetch(`/api/opencode/sessions/${encodeURIComponent(live.sessionId)}/model`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ providerID: choice.providerID, modelID: choice.id, paidApproved: paid }),
        });
        if (!applied.ok) throw new Error(((await applied.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${applied.status}`);
        live.model = choice.id;
      live.provider = choice.providerID as typeof live.provider;
        this.ctx.announce(paid
          ? tr('Trocado para {0} (pago). Retomando o turno pendente…', [choice.name])
          : tr('Trocado para {0} (grátis). Retomando o turno pendente…', [choice.name]));
      }
      const res = await fetch(`/api/opencode/sessions/${encodeURIComponent(live.sessionId)}/prompt`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: prompt }),
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      this.ctx.announce(tr('Retomada enviada; aguardando resposta do agente.'));
      await this.refresh();
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível retomar a conversa.'));
    } finally {
      this.recovering.delete(key);
      this.renderMain();
    }
  }

  private providerBanner(message: string, actions: Array<{ label: string; run: () => void }>, title = tr('Falha do provedor')): HTMLElement {
    return h('div', { class: 'ui-hub__provider-banner', attrs: { role: 'alert' } },
      h('strong', { text: title }),
      h('span', { class: 'ui-hub__provider-msg', text: message }),
      ...actions.map((action) => h('button', { class: 'ui-hub__provider-btn', type: 'button', text: action.label, on: { click: action.run } })));
  }

  private async resumePersisted(worker: FxWorker, task: FxTask, reason: string): Promise<void> {
    const key = `fx:${worker.id}:${task.id}`;
    if (this.recovering.has(key)) return;
    this.recovering.add(key);
    try {
      if (task.failureKind === 'path') {
        // A pasta geral não pode ser usada como diretório de execução. Só escolhe
        // automaticamente um filho real citado de forma inequívoca no pedido.
        const base = `/api/fx-workers/${encodeURIComponent(worker.id)}`;
        const res = await fetch(`${base}/browse`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: task.project }),
        });
        const listing = await res.json().catch(() => ({})) as { ok?: boolean; entries?: Array<{ name?: string; path?: string }>; error?: string };
        const selected = (res.ok && listing.ok !== false ? explicitProjectChild(listing.entries ?? [], task.title, task.prompt) : undefined)
          ?? await this.pickRemoteProject(worker, task.project);
        if (!selected) return;
        if (normalizeConversationFolder(selected) === normalizeConversationFolder(task.project)) {
          throw new Error(tr('Escolha a pasta específica do projeto.'));
        }
        const updated = await fetch(`${base}/tasks/${encodeURIComponent(task.id)}/project`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: selected }),
        });
        const body = await updated.json().catch(() => ({})) as { error?: string; ok?: boolean };
        if (!updated.ok || body.ok === false) throw new Error(body.error ?? `HTTP ${updated.status}`);
        task.project = selected;
      }
      if (!await this.resumeFxTask(worker, task, reason)) {
        this.ctx.announce(tr('Não há turno pendente para retomar.'));
        return;
      }
      this.ctx.announce(tr('Retomada enviada; aguardando resposta do agente.'));
      this.lastMainSig = '';
    }
    catch (error) { this.ctx.announce(error instanceof Error ? repairUtf8Mojibake(error.message) : tr('Não foi possível retomar a tarefa.')); }
    finally { this.recovering.delete(key); this.renderMain(); }
  }

  /** Histórico completo da conversa para o handoff, limitado só pelo tamanho (o mais recente manda). */
  private conversationHandoff(task: FxTask): string {
    const blocks: string[] = [];
    let budget = 60_000;
    for (const turn of this.buildTurns(task).slice().reverse()) {
      const user = turn.user.text.trim();
      const answers = turn.answers.map((answer) => answer.text.trim()).filter(Boolean);
      const block = [`Usuário: ${user}`, ...answers.map((answer) => `Agente: ${answer}`)].join('\n\n');
      if (!block) continue;
      if (block.length > budget) {
        if (!blocks.length) blocks.unshift(block.slice(-budget));
        break;
      }
      blocks.unshift(block);
      budget -= block.length;
    }
    return blocks.join('\n\n---\n\n');
  }

  /** Troca o motor mantendo a mesma tarefa/conversa; o contexto vai na próxima mensagem. */
  private async switchEngine(worker: FxWorker, task: FxTask, target: 'codex' | 'opencode' | 'claude', choice?: ModelOption, codexModel = '', effort = '', options: { autoResume?: boolean } = {}): Promise<boolean> {
    const live = this.items.find((item): item is Extract<HubItem, { kind: 'fx' }> => item.kind === 'fx' && item.task.id === task.id)?.task ?? task;
    if (['starting', 'working', 'waiting'].includes(live.state)) {
      this.ctx.announce(tr('Há um turno ativo. Aguarde terminar para trocar o motor.'));
      this.renderMain();
      return false;
    }
    const projectBrief = await fetch(`/api/memory/brief?project=${encodeURIComponent(live.project)}&limit=5`, { cache: 'no-store' })
      .then((res) => res.ok ? res.json() as Promise<{ text?: string }> : { text: '' })
      .then((body) => typeof body.text === 'string' ? body.text.trim() : '')
      .catch(() => '');
    const lastUser = this.buildTurns(live).slice(-1)[0]?.user.text ?? live.prompt;
    const auto = await this.ragContext(live.project, lastUser);
    const context = [projectBrief, auto, this.conversationHandoff(live), this.pendingContext].filter(Boolean).join('\n\n').slice(-60_000);
    this.pendingContext = '';
    try {
      if (target === 'opencode' && choice && priceStateOf(choice) === 'unknown') {
        throw new Error(tr('Preço desconhecido: este modelo permanece bloqueado.'));
      }
      const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          taskId: live.id, sessionId: live.sessionId, project: live.project, mode: live.mode,
          engine: target, effort, context,
          ...(target === 'opencode' && choice
            ? { providerID: choice.providerID, modelID: choice.id, paidApproved: priceStateOf(choice) === 'paid' }
            : { modelID: codexModel }),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; sessionId?: string; model?: string; provider?: string; free?: boolean; effort?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      live.engine = target;
      live.sessionId = typeof body.sessionId === 'string' ? body.sessionId : live.sessionId;
      live.model = typeof body.model === 'string' ? body.model : (choice?.id ?? codexModel);
      live.provider = typeof body.provider === 'string' ? body.provider : (choice?.providerID ?? (target === 'claude' ? 'claude' : 'codex'));
      live.free = body.free === true ? true : choice?.free;
      live.effort = typeof body.effort === 'string' ? body.effort : effort;
      live.context = context;
      this.ctx.announce(tr('Motor alterado para {0}. A próxima mensagem continua nesta conversa.', [target === 'codex' ? 'Codex' : target === 'claude' ? 'Claude' : 'OpenCode']));
      this.renderMain();
      this.focusComposer();
      await this.refresh();
      if (options.autoResume !== false && this.pendingTurn(live)) {
        await this.resumeFxTask(worker, live, `troca para ${target === 'codex' ? 'Codex' : target === 'claude' ? 'Claude' : choice?.name || 'OpenCode'}`);
        this.ctx.announce(tr('Retomada automática enviada após a troca de motor.'));
        this.lastMainSig = '';
        this.renderMain();
      }
      return true;
    } catch (error) {
      this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível trocar o motor.'));
      this.renderMain();
      return false;
    }
  }

  /**
   * Motor, modelo e nível da conversa do Worker, no mesmo thread/tarefa.
   * - Mesmo motor: a troca vale no próximo turno.
   * - Outro motor: Claude/Codex trocam na hora com o modelo/nível escolhidos; OpenCode espera escolher o modelo.
   */
  private engineModelControl(worker: FxWorker, task: FxTask): HTMLElement {
    const currentEngine: 'codex' | 'opencode' | 'claude' = task.engine === 'codex' ? 'codex' : task.engine === 'claude' ? 'claude' : 'opencode';
    const engine = h('select', { class: 'ui-hub__model ui-hub__engine', attrs: { 'aria-label': tr('Motor') } }) as HTMLSelectElement;
    const claudeAvailable = !!worker.claude || currentEngine === 'claude';
    const claudeOption = new Option(claudeAvailable ? tr('Claude') : tr('Claude (não detectado neste PC)'), 'claude');
    claudeOption.disabled = !claudeAvailable;
    engine.append(new Option(tr('Codex'), 'codex'), claudeOption, new Option(tr('OpenCode'), 'opencode'));
    engine.value = currentEngine;
    engine.title = tr('Escolha o motor. A troca vale nesta mesma conversa; o contexto segue na próxima mensagem.');
    const providerFilter = h('select', { class: 'ui-hub__model ui-hub__provider', attrs: { 'aria-label': tr('Filtrar por provedor'), title: tr('Filtrar modelos por provedor') } }) as HTMLSelectElement;
    const model = h('select', { class: 'ui-hub__model', attrs: { 'aria-label': tr('Modelo') } }) as HTMLSelectElement;
    const effort = h('select', { class: 'ui-hub__model ui-hub__effort', attrs: { 'aria-label': tr('Nível de raciocínio') } }) as HTMLSelectElement;
    providerFilter.disabled = true;
    model.disabled = true;
    effort.disabled = true;
    model.title = tr('Modelos do Codex usam a assinatura ChatGPT; o nível controla o consumo. Modelos OpenCode mostram grátis, preço ou preço desconhecido.');
    effort.title = tr('Nível de raciocínio: low gasta menos; max usa mais. Vale na próxima mensagem.');
    model.append(new Option(tr('Carregando modelos…'), ''));
    effort.append(new Option(tr('Nível padrão'), ''));
    let codexList: CodexModelOption[] = [];
    let claudeList: CodexModelOption[] = [];
    let openList: ModelOption[] = [];
    const supportsVariant = (worker.version ?? '0.0.0').localeCompare('1.1.44', undefined, { numeric: true }) >= 0;
    const currentCodex = (): CodexModelOption | undefined => codexList.find((item) => item.id === realCodexModelId(model.value)) ?? codexList[0];
    const currentClaude = (): CodexModelOption | undefined => claudeList.find((item) => item.id === model.value) ?? claudeList[0];
    const effortHint: Record<string, string> = {
      minimal: tr('mínimo'), low: tr('mais econômico'), medium: tr('equilibrado'), high: tr('mais raciocínio'),
      xhigh: tr('extra alto'), max: tr('máximo'), ultra: tr('ultra'),
    };
    const fillEfforts = (selected?: string): void => {
      const found = currentCodex();
      const levels = found?.efforts ?? [];
      effort.replaceChildren(new Option(tr('Nível padrão'), ''));
      for (const level of levels) effort.append(new Option(`${level} · ${effortHint[level] ?? level}`, level));
      effort.value = resolveModelEffort(found, selected);
      effort.disabled = !levels.length;
    };
    const fillClaudeEfforts = (selected?: string): void => {
      const found = currentClaude();
      const levels = found?.efforts ?? [];
      effort.replaceChildren(new Option(tr('Nível padrão'), ''));
      for (const level of levels) effort.append(new Option(`${level} — ${effortHint[level] ?? level}`, level));
      effort.value = resolveModelEffort(found, selected);
      effort.disabled = !levels.length;
    };
    const fillOpenEfforts = (selected?: string): void => {
      const found = openList.find((item) => `oc:${item.providerID}\n${item.id}` === model.value);
      const levels = supportsVariant ? (found?.efforts ?? []) : [];
      effort.replaceChildren(new Option(tr('Nível padrão'), ''));
      for (const level of levels) effort.append(new Option(`${level} · ${effortHint[level] ?? level}`, level));
      effort.value = selected && levels.includes(selected) ? selected : '';
      effort.disabled = !levels.length;
    };
    const applyCodex = async (): Promise<void> => {
      const selection = resolveCodexSelection(codexList, model.value, effort.value)
        ?? (realCodexModelId(model.value) ? { modelID: realCodexModelId(model.value), effort: effort.value } : undefined);
      const chosen = codexList.find((item) => item.id === selection?.modelID) ?? currentCodex();
      const modelId = selection?.modelID ?? '';
      const level = selection?.effort ?? effort.value;
      model.disabled = true;
      effort.disabled = true;
      try {
        const live = this.items.find((item): item is Extract<HubItem, { kind: 'fx' }> => item.kind === 'fx' && item.task.id === task.id)?.task ?? task;
        if (['starting', 'working', 'waiting'].includes(live.state)) throw new Error(tr('Há um turno ativo. Aguarde terminar para trocar o modelo.'));
        const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/model`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId: live.id, sessionId: live.sessionId, project: live.project, mode: live.mode, engine: 'codex', modelID: modelId, effort: level }),
        });
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
        live.model = modelId;
        live.provider = 'codex';
        live.effort = level;
        this.ctx.announce(modelId
          ? tr('Codex: {0}{1}. Vale no próximo turno.', [chosen?.name || friendlyModelLabel(modelId), level ? ` · ${level}` : ''])
          : tr('Codex no padrão do computador ({0}{1}). Vale no próximo turno.', [chosen?.name || tr('automático'), level ? ` · ${level}` : '']));
        this.renderMain();
        this.focusComposer();
      } catch (error) {
        this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível trocar o modelo do Codex.'));
        model.disabled = false;
        effort.disabled = !effort.options.length;
      }
    };
    const applyClaude = async (modelId: string, level: string): Promise<void> => {
      model.disabled = true;
      effort.disabled = true;
      try {
        const live = this.items.find((item): item is Extract<HubItem, { kind: 'fx' }> => item.kind === 'fx' && item.task.id === task.id)?.task ?? task;
        if (['starting', 'working', 'waiting'].includes(live.state)) throw new Error(tr('Há um turno ativo. Aguarde terminar para trocar o modelo.'));
        const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/model`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId: live.id, sessionId: live.sessionId, project: live.project, mode: live.mode, engine: 'claude', modelID: modelId, effort: level }),
        });
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
        live.engine = 'claude';
        live.model = modelId;
        live.provider = 'claude';
        live.effort = level;
        const chosen = claudeList.find((item) => item.id === modelId);
        this.ctx.announce(modelId
          ? tr('Claude: {0}{1}. Vale no próximo turno.', [chosen?.name || modelId, level ? ` — ${level}` : ''])
          : tr('Claude no padrão do computador ({0}{1}). Vale no próximo turno.', [chosen?.name || 'Sonnet', level ? ` — ${level}` : '']));
        this.renderMain();
        this.focusComposer();
      } catch (error) {
        this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível trocar o modelo do Claude.'));
        model.disabled = false;
        effort.disabled = !effort.options.length;
      }
    };
    const applyOpenCode = async (choice: ModelOption, paidApproved: boolean, variant: string): Promise<void> => {
      const state = priceStateOf(choice);
      if (state === 'unknown') { this.ctx.announce(tr('Preço desconhecido: este modelo permanece bloqueado.')); return; }
      model.disabled = true;
      effort.disabled = true;
      try {
        const live = this.items.find((item): item is Extract<HubItem, { kind: 'fx' }> => item.kind === 'fx' && item.task.id === task.id)?.task ?? task;
        if (['starting', 'working', 'waiting'].includes(live.state)) throw new Error(tr('Há um turno ativo. Aguarde terminar para trocar o modelo.'));
        if (!live.sessionId) throw new Error(tr('A sessão ainda não iniciou.'));
        const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/model`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId: live.id, sessionId: live.sessionId, project: live.project, mode: live.mode, providerID: choice.providerID, modelID: choice.id, effort: variant, paidApproved: state === 'paid' && paidApproved }),
        });
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
        live.model = choice.id;
        live.provider = choice.providerID;
        live.free = state === 'free';
        live.effort = variant;
        this.ctx.announce(tr('OpenCode: modelo alterado para {0}{1}.', [choice.name, variant ? ` · ${variant}` : '']));
        this.renderMain();
        this.focusComposer();
        await this.refresh();
        if (state === 'paid' && this.pendingTurn(live)) {
          await this.resumeFxTask(worker, live, `troca para ${choice.name}`);
          this.ctx.announce(tr('Retomada automática enviada após trocar para a paga.'));
          this.lastMainSig = '';
          this.renderMain();
        }
      } catch (error) {
        this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível trocar o modelo.'));
        model.disabled = false;
        effort.disabled = !effort.options.length;
      }
    };
    const fillModels = (target: 'codex' | 'opencode' | 'claude', providerChanged = false): void => {
      model.replaceChildren();
      providerFilter.hidden = target !== 'opencode' || openList.length === 0;
      providerFilter.disabled = target !== 'opencode' || openList.length === 0;
      if (target === 'claude') {
        const group = document.createElement('optgroup');
        group.label = tr('Claude');
        const first = claudeList[0];
        const defaultLabel = first
          ? `${tr('Padrão do Claude')} (${first.name}${first.defaultEffort ? ` — ${first.defaultEffort}` : ''})`
          : tr('Padrão do Claude');
        group.append(new Option(defaultLabel, ''));
        for (const item of claudeList) group.append(new Option(`${item.name} (${item.id})`, item.id));
        if (!claudeList.length) group.append(new Option(tr('Nenhum modelo do Claude encontrado'), ''));
        model.append(group);
        const wanted = task.engine === 'claude' ? task.model ?? '' : '';
        model.value = wanted && claudeList.some((item) => item.id === wanted) ? wanted : '';
        fillClaudeEfforts(task.engine === 'claude' ? task.effort : undefined);
      } else if (target === 'codex') {
        const group = document.createElement('optgroup');
        group.label = tr('Codex');
        const first = codexList[0];
        const defaultLabel = first
          ? `${tr('Padrão do Codex')} (${first.name}${first.defaultEffort ? ` · ${first.defaultEffort}` : ''})`
          : tr('Padrão do Codex');
        group.append(new Option(defaultLabel, ''));
        for (const item of codexList) group.append(new Option(`${item.name} · ${item.id}`, item.id));
        if (!codexList.length) group.append(new Option(tr('Nenhum modelo do Codex encontrado'), ''));
        model.append(group);
        const wanted = realCodexModelId(task.model);
        model.value = wanted && codexList.some((item) => item.id === wanted) ? wanted : '';
        fillEfforts(task.effort);
      } else {
        model.append(new Option(tr('Escolha um modelo do OpenCode…'), ''));
        const add = (label: string, items: ModelOption[], disabled = false): void => {
          if (!items.length) return;
          const group = document.createElement('optgroup');
          group.label = label;
          for (const item of items) {
            const option = new Option(modelDisplayLabel(item), `oc:${item.providerID}\n${item.id}`);
            option.title = modelDisplayLabel(item);
            option.disabled = disabled;
            group.append(option);
          }
          model.append(group);
        };
        const filtered = filterModels(openList, providerFilter.value);
        const groups = groupModelsByPrice(filtered);
        add(tr('OpenCode · Gratuitos'), groups.free);
        add(tr('Pagos'), groups.paid);
        add(tr('OpenCode · Preço desconhecido (bloqueados)'), groups.unknown, true);
        if (providerChanged) {
          model.options[0]!.text = tr('Escolha um modelo.');
          model.value = '';
          model.title = tr('Escolha um modelo.');
        } else if (openList.length && task.model && !isModelAvailable(openList, task.model, task.provider)) {
          const missing = unavailableModelLabel(task.model);
          model.prepend(new Option(missing, ''));
          model.value = '';
          model.title = missing;
        } else {
          const current = findModelOption(openList, task.model, task.provider);
          const currentKey = current ? `oc:${current.providerID}\n${current.id}` : '';
          if (current && [...model.options].some((option) => option.value === currentKey)) {
            model.value = currentKey;
            model.title = modelDisplayLabel(current);
          } else {
            // O modelo atual pode pertencer a outro provedor. Não mostre esse nome
            // como opção selecionada enquanto o filtro aponta para um provedor diferente.
            if (providerFilter.value && model.options[0]) model.options[0].text = tr('Escolha um modelo.');
            model.value = '';
            model.title = providerFilter.value ? tr('Escolha um modelo.') : (current ? modelDisplayLabel(current) : model.title);
          }
        }
        fillOpenEfforts(task.effort);
      }
      model.disabled = false;
    };
    const selectedEngine = (): 'codex' | 'opencode' | 'claude' => engine.value === 'codex' ? 'codex' : engine.value === 'claude' ? 'claude' : 'opencode';
    const switchToEngine = async (target: 'claude' | 'codex'): Promise<void> => {
      const list = target === 'claude' ? claudeList : codexList;
      const selection = resolveCodexSelection(list, model.value, effort.value);
      const modelId = selection?.modelID ?? (target === 'claude' ? model.value : realCodexModelId(model.value));
      const level = selection?.effort ?? effort.value;
      engine.disabled = true;
      model.disabled = true;
      effort.disabled = true;
      const ok = await this.switchEngine(worker, task, target, undefined, modelId, level);
      if (!ok) {
        engine.disabled = false;
        model.disabled = !model.options.length;
        effort.disabled = !effort.options.length;
      }
    };
    engine.addEventListener('change', () => {
      const target = selectedEngine();
      fillModels(target);
      if (target === currentEngine || target === 'opencode') return;
      void switchToEngine(target);
    });
    providerFilter.addEventListener('change', () => fillModels('opencode', true));
    model.addEventListener('change', () => {
      if (engine.value !== currentEngine) {
        const target = selectedEngine();
        let choice: ModelOption | undefined;
        let codexModel = '';
        if (target === 'opencode') {
          if (!model.value.startsWith('oc:')) return;
          const [providerID, ...rest] = model.value.slice(3).split('\n');
          const id = rest.join('\n');
          choice = openList.find((item) => item.providerID === providerID && item.id === id);
          if (!choice) return;
          const choiceState = priceStateOf(choice);
          if (choiceState === 'unknown') {
            this.ctx.announce(tr('Preço desconhecido: este modelo permanece bloqueado.'));
            fillModels('opencode');
            return;
          }
        } else if (target === 'codex') {
          const selection = resolveCodexSelection(codexList, model.value, effort.value);
          codexModel = selection?.modelID ?? realCodexModelId(model.value);
          effort.value = selection?.effort ?? effort.value;
        } else {
          const selection = resolveCodexSelection(claudeList, model.value, effort.value);
          codexModel = selection?.modelID ?? model.value;
          effort.value = selection?.effort ?? effort.value;
        }
        void this.switchEngine(worker, task, target, choice, codexModel, effort.value);
        return;
      }
      if (currentEngine === 'claude') {
        fillClaudeEfforts(effort.value);
        void applyClaude(model.value, effort.value);
        return;
      }
      if (currentEngine === 'codex') {
        fillEfforts();
        void applyCodex();
        return;
      }
      const choice = openList.find((item) => `oc:${item.providerID}\n${item.id}` === model.value);
      if (!choice) return;
      fillOpenEfforts();
      const choiceState = priceStateOf(choice);
      if (choiceState === 'unknown') {
        this.ctx.announce(tr('Preço desconhecido: este modelo permanece bloqueado.'));
        fillModels('opencode');
        return;
      }
      void applyOpenCode(choice, choiceState === 'paid', effort.value);
    });
    effort.addEventListener('change', () => {
      // Outro motor: Claude/Codex já estão trocando pelo seletor de motor; OpenCode espera escolher o modelo.
      if (engine.value !== currentEngine) return;
      if (currentEngine === 'claude') {
        fillClaudeEfforts(effort.value);
        void applyClaude(model.value, effort.value);
        return;
      }
      if (currentEngine === 'opencode') {
        const live = this.items.find((item): item is Extract<HubItem, { kind: 'fx' }> => item.kind === 'fx' && item.task.id === task.id)?.task ?? task;
        live.effort = effort.value;
        this.ctx.announce(effort.value
          ? tr('Nível {0} será usado na próxima mensagem.', [effort.value])
          : tr('Nível padrão será usado na próxima mensagem.'));
        return;
      }
      void applyCodex();
    });
    void Promise.allSettled([this.loadCodexModels(worker), this.loadClaudeModels(worker), this.loadRemoteModels(worker, task.project)]).then(([codexRes, claudeRes, openRes]) => {
      codexList = codexRes.status === 'fulfilled' ? codexRes.value : [];
      claudeList = claudeRes.status === 'fulfilled' ? claudeRes.value : [];
      openList = openRes.status === 'fulfilled' ? openRes.value : [];
      providerFilter.replaceChildren(...providerFilterOptions(openList).map((option) => new Option(option.label, option.id)));
      providerFilter.value = '';
      fillModels(selectedEngine());
    });
    return h('div', { class: 'ui-hub__codex-models' },
      h('label', { class: 'ui-hub__model-field' }, h('span', { text: tr('Motor') }), engine),
      h('label', { class: 'ui-hub__model-field' }, h('span', { text: tr('Provedor') }), providerFilter),
      h('label', { class: 'ui-hub__model-field' }, h('span', { text: tr('Modelo') }), model),
      h('label', { class: 'ui-hub__model-field' }, h('span', { text: tr('Nível') }), effort));
  }

  /**
   * Seleção de modelo para conversas Codex. O Codex não expõe catálogo de
   * modelos nem troca de modelo no meio do thread, então o controle leva a uma
   * nova conversa OpenCode no mesmo PC/projeto, onde o catálogo real (gratuitos
   * e pagos) fica disponível com autorização explícita.
   */
  private engineSwitch(workerId: string, project: string): HTMLElement {
    const select = h('select', { class: 'ui-hub__model', attrs: { 'aria-label': tr('Trocar modelo ou motor') } }) as HTMLSelectElement;
    select.append(new Option(tr('Codex (ChatGPT) · atual'), ''));
    select.append(new Option(tr('Trocar para OpenCode e escolher modelo…'), 'switch'));
    select.title = tr('O Codex não permite trocar o modelo no meio do thread. Ao escolher, abre uma nova conversa OpenCode no mesmo PC e projeto.');
    select.addEventListener('change', () => {
      if (select.value !== 'switch') return;
      select.value = '';
      this.openWizard(workerId, project);
    });
    return select;
  }

  /** Claude Code local: modelo, nível e modo aplicados no próximo `claude -p --resume`. */
  private localClaudeControl(agent: AgentInfo): HTMLElement {
    const model = h('select', { class: 'ui-hub__model', attrs: { 'aria-label': tr('Modelo do Claude') } }) as HTMLSelectElement;
    const effort = h('select', { class: 'ui-hub__model ui-hub__effort', attrs: { 'aria-label': tr('Nível de raciocínio') } }) as HTMLSelectElement;
    model.disabled = true;
    effort.disabled = true;
    const effortHint: Record<string, string> = { low: tr('mais econômico'), medium: tr('equilibrado'), high: tr('mais raciocínio'), xhigh: tr('extra alto'), max: tr('máximo') };
    let list: CodexModelOption[] = this.localClaudeModels ?? [];
    const prefs = getClaudePrefs(agent.sessionId);
    const effective = (): CodexModelOption | undefined => list.find((item) => item.id === model.value) ?? list[0];
    const inferModel = (value?: string): string => {
      const text = String(value ?? '').toLowerCase();
      if (list.some((item) => item.id === text)) return text;
      if (/opus/.test(text)) return 'opus';
      if (/sonnet/.test(text)) return 'sonnet';
      if (/fable/.test(text)) return 'fable';
      return '';
    };
    const fillEfforts = (selected?: string): void => {
      const found = effective();
      const levels = found?.efforts ?? [];
      effort.replaceChildren(new Option(tr('Nível padrão'), ''));
      for (const level of levels) effort.append(new Option(`${level} · ${effortHint[level] ?? level}`, level));
      effort.value = resolveModelEffort(found, selected);
      effort.disabled = !levels.length;
    };
    const save = (): void => {
      const selection = resolveCodexSelection(list, model.value, effort.value);
      const modelId = selection?.modelID ?? model.value;
      const level = selection?.effort ?? effort.value;
      setClaudePrefs(agent.sessionId, { ...getClaudePrefs(agent.sessionId), ...(modelId ? { model: modelId } : {}), ...(level ? { effort: level } : {}) });
      if (modelId && [...model.options].some((option) => option.value === modelId)) model.value = modelId;
      if (level && [...effort.options].some((option) => option.value === level)) effort.value = level;
      this.ctx.announce(tr('Claude: {0}{1}. Vale na próxima mensagem.', [modelId ? friendlyModelLabel(modelId) : tr('padrão'), level ? ` · ${level}` : '']));
    };
    const fill = (): void => {
      model.replaceChildren(new Option(tr('Padrão do Claude'), ''));
      for (const item of list) model.append(new Option(`${item.name} · ${item.id}`, item.id));
      const wanted = prefs?.model || inferModel(agent.model);
      model.value = wanted && list.some((item) => item.id === wanted) ? wanted : '';
      fillEfforts(prefs?.effort);
      model.disabled = !list.length;
    };
    model.addEventListener('change', () => { fillEfforts(); save(); });
    effort.addEventListener('change', () => save());
    if (list.length) fill();
    else void fetch('/api/claude/models', { cache: 'no-store' }).then((res) => res.ok ? res.json() as Promise<{ models?: unknown[] }> : { models: [] }).then((body) => {
      list = normalizeCodexModels(body.models ?? []);
      this.localClaudeModels = list;
      fill();
      if (!list.length) model.replaceChildren(new Option(tr('Catálogo do Claude indisponível'), ''));
    }).catch(() => {
      model.replaceChildren(new Option(tr('Catálogo do Claude indisponível'), ''));
    });
    return h('div', { class: 'ui-hub__codex-models' },
      h('label', { class: 'ui-hub__model-field' }, h('span', { text: tr('Modelo') }), model),
      h('label', { class: 'ui-hub__model-field' }, h('span', { text: tr('Nível') }), effort));
  }

  /** Codex local: modelo e nível aplicados no próximo `codex exec resume`. */
  private localCodexControl(agent: AgentInfo): HTMLElement {
    const model = h('select', { class: 'ui-hub__model', attrs: { 'aria-label': tr('Modelo do Codex') } }) as HTMLSelectElement;
    const effort = h('select', { class: 'ui-hub__model ui-hub__effort', attrs: { 'aria-label': tr('Nível de raciocínio') } }) as HTMLSelectElement;
    const locked = agent.canMessage === true;
    const lockedTitle = locked ? tr('Sessão Codex aberta usa o modelo e o nível do próprio thread. Para escolher outros, inicie uma nova conversa.') : '';
    if (lockedTitle) { model.title = lockedTitle; effort.title = lockedTitle; }
    model.disabled = true;
    effort.disabled = true;
    const effortHint: Record<string, string> = { minimal: tr('mínimo'), low: tr('mais econômico'), medium: tr('equilibrado'), high: tr('mais raciocínio'), xhigh: tr('extra alto'), max: tr('máximo'), ultra: tr('ultra') };
    let list: CodexModelOption[] = this.localCodexModels ?? [];
    const prefs = getCodexPrefs(agent.sessionId);
    const effective = (): CodexModelOption | undefined => list.find((item) => item.id === realCodexModelId(model.value)) ?? list[0];
    const fillEfforts = (selected?: string): void => {
      const found = effective();
      const levels = found?.efforts ?? [];
      effort.replaceChildren(new Option(tr('Nível padrão'), ''));
      for (const level of levels) effort.append(new Option(`${level} · ${effortHint[level] ?? level}`, level));
      effort.value = resolveModelEffort(found, selected);
      effort.disabled = !levels.length || locked;
    };
    const save = (): void => {
      const selection = resolveCodexSelection(list, model.value, effort.value);
      const modelId = selection?.modelID ?? realCodexModelId(model.value);
      const level = selection?.effort ?? effort.value;
      setCodexPrefs(agent.sessionId, { ...(modelId ? { model: modelId } : {}), ...(level ? { effort: level } : {}) });
      if (modelId && [...model.options].some((option) => option.value === modelId)) model.value = modelId;
      if (level && [...effort.options].some((option) => option.value === level)) effort.value = level;
      this.ctx.announce(tr('Codex local: {0}{1}. Vale na próxima mensagem.', [modelId ? friendlyModelLabel(modelId) : tr('padrão'), level ? ` · ${level}` : '']));
    };
    const fill = (): void => {
      const first = list[0];
      model.replaceChildren(new Option(first ? `${tr('Padrão do Codex')} (${first.name}${first.defaultEffort ? ` · ${first.defaultEffort}` : ''})` : tr('Padrão do Codex'), ''));
      for (const item of list) model.append(new Option(`${item.name} · ${item.id}`, item.id));
      const wanted = realCodexModelId(prefs?.model ?? agent.model);
      model.value = wanted && list.some((item) => item.id === wanted) ? wanted : '';
      fillEfforts(prefs?.effort);
      model.disabled = !list.length || locked;
      if (locked) effort.disabled = true;
    };
    model.addEventListener('change', () => { fillEfforts(); save(); });
    effort.addEventListener('change', () => save());
    if (list.length) fill();
    else void fetch('/api/codex/models', { cache: 'no-store' }).then((res) => res.ok ? res.json() as Promise<{ models?: unknown[] }> : { models: [] }).then((body) => {
      list = normalizeCodexModels(body.models ?? []);
      this.localCodexModels = list;
      fill();
    }).catch(() => {
      model.replaceChildren(new Option(tr('Catálogo do Codex indisponível'), ''));
    });
    return h('div', { class: 'ui-hub__codex-models' },
      h('label', { class: 'ui-hub__model-field' }, h('span', { text: tr('Modelo') }), model),
      h('label', { class: 'ui-hub__model-field' }, h('span', { text: tr('Nível') }), effort));
  }

  /** Seletor compacto de modelo dentro da conversa, com filtro por provedor e confirmação para pagos. */
  private modelSelect(input: {
    currentId?: string;
    currentEffort?: string;
    load: () => Promise<ModelOption[]>;
    apply: (model: ModelOption, paidApproved: boolean, effort: string) => Promise<void>;
    onEffort?: (effort: string) => void;
  }): HTMLElement {
    const providerSelect = h('select', { class: 'ui-hub__model ui-hub__provider', attrs: { 'aria-label': tr('Filtrar por provedor'), title: tr('Filtrar modelos por provedor') } }) as HTMLSelectElement;
    const select = h('select', { class: 'ui-hub__model', attrs: { 'aria-label': tr('Modelo de IA') } }) as HTMLSelectElement;
    const effortSelect = h('select', { class: 'ui-hub__model ui-hub__effort', attrs: { 'aria-label': tr('Nível de raciocínio') } }) as HTMLSelectElement;
    effortSelect.append(new Option(tr('Nível padrão'), ''));
    effortSelect.disabled = true;
    providerSelect.disabled = true;
    const effortHint: Record<string, string> = { low: tr('mais econômico'), medium: tr('equilibrado'), high: tr('mais raciocínio'), xhigh: tr('extra alto'), max: tr('máximo'), ultra: tr('ultra') };
    const options = new Map<string, ModelOption>();
    let allModels: ModelOption[] = [];
    let lastValue = '';
    const currentLabel = input.currentId ?? tr('Modelo do OpenCode');
    select.append(new Option(tr('Carregando modelos…'), ''));
    select.disabled = true;
    const fillEfforts = (selected?: string): void => {
      const found = options.get(select.value);
      const levels = found?.efforts ?? [];
      effortSelect.replaceChildren(new Option(tr('Nível padrão'), ''));
      for (const level of levels) effortSelect.append(new Option(`${level} · ${effortHint[level] ?? level}`, level));
      effortSelect.value = selected && levels.includes(selected) ? selected : '';
      effortSelect.disabled = !levels.length;
    };
    const addGroup = (label: string, list: ModelOption[], disabled = false): void => {
      if (!list.length) return;
      const group = document.createElement('optgroup');
      group.label = label;
      for (const model of list) {
        const value = `${model.providerID}\n${model.id}`;
        if (options.has(value)) continue;
        options.set(value, model);
        const text = modelDisplayLabel(model);
        const option = new Option(text, value);
        option.title = text;
        option.disabled = disabled;
        group.append(option);
      }
      select.append(group);
    };
    const renderOptions = (filterChanged = false): void => {
      const filtered = filterModels(allModels, providerSelect.value);
      select.replaceChildren();
      options.clear();
      const groups = groupModelsByPrice(filtered);
      addGroup(tr('Gratuitos'), groups.free);
      addGroup(tr('Pagos'), groups.paid);
      addGroup(tr('Preço desconhecido - bloqueados'), groups.unknown, true);
      if (!allModels.length) {
        select.append(new Option(currentLabel, ''));
        select.value = '';
        lastValue = '';
        select.title = currentLabel;
        fillEfforts(input.currentEffort);
        return;
      }
      const current = input.currentId ? findModelOption(allModels, input.currentId) : undefined;
      const currentKey = current ? `${current.providerID}\n${current.id}` : '';
      if (filterChanged && providerSelect.value) {
        select.prepend(new Option(tr('Escolha um modelo.'), ''));
        select.value = '';
        select.title = tr('Escolha um modelo.');
      } else if (input.currentId && !current && !isModelAvailable(allModels, input.currentId)) {
        const missing = unavailableModelLabel(input.currentId);
        select.prepend(new Option(missing, ''));
        select.value = '';
        select.title = missing;
      } else if (current && !options.has(currentKey)) {
        const outside = `${modelDisplayLabel(current)} (${tr('fora do filtro')})`;
        select.prepend(new Option(outside, ''));
        select.value = '';
        select.title = outside;
      } else if (current) {
        select.value = currentKey;
        select.title = modelDisplayLabel(current);
      } else {
        select.value = '';
        select.title = currentLabel;
      }
      lastValue = select.value;
      fillEfforts(input.currentEffort);
    };
    const applySelection = async (): Promise<void> => {
      const model = options.get(select.value);
      if (!model) return;
      const previous = lastValue;
      const state = priceStateOf(model);
      if (state === 'unknown') {
        select.value = previous;
        this.ctx.announce(tr('Preço desconhecido: este modelo permanece bloqueado.'));
        return;
      }
      const paid = state === 'paid';
      select.disabled = true;
      try {
        await input.apply(model, paid, effortSelect.value);
        input.onEffort?.(effortSelect.value);
        lastValue = select.value;
      } catch (error) {
        select.value = previous;
        this.ctx.announce(error instanceof Error ? error.message : tr('Não foi possível trocar o modelo.'));
      } finally {
        select.disabled = false;
      }
    };
    select.addEventListener('change', () => { fillEfforts(input.currentEffort); void applySelection(); });
    effortSelect.addEventListener('change', () => input.onEffort?.(effortSelect.value));
    providerSelect.addEventListener('change', () => { renderOptions(true); });
    void input.load().then((models) => {
      allModels = models;
      providerSelect.replaceChildren(...providerFilterOptions(models).map((option) => new Option(option.label, option.id)));
      providerSelect.value = '';
      providerSelect.disabled = !models.length;
      renderOptions();
      select.disabled = false;
    }).catch((error) => {
      select.replaceChildren(new Option(currentLabel, ''));
      select.disabled = false;
      select.title = error instanceof Error ? error.message : tr('Não foi possível carregar os modelos.');
    });
    return h('div', { class: 'ui-hub__codex-models' },
      h('label', { class: 'ui-hub__model-field' }, h('span', { text: tr('Provedor') }), providerSelect),
      h('label', { class: 'ui-hub__model-field' }, h('span', { text: tr('Modelo') }), select),
      h('label', { class: 'ui-hub__model-field' }, h('span', { text: tr('Nível') }), effortSelect));
  }

  private cachedModels(key: string): ModelOption[] | undefined {
    const hit = this.modelCache.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.at > MODEL_CACHE_TTL_MS) { this.modelCache.delete(key); return undefined; }
    return hit.models;
  }

  private async loadLocalModels(agent: AgentInfo): Promise<ModelOption[]> {
    const key = `local:${agent.id}`;
    const cached = this.cachedModels(key);
    if (cached) return cached;
    const res = await fetch(`/api/opencode/models?agentId=${encodeURIComponent(agent.id)}`, { cache: 'no-store' });
    const data = (await res.json().catch(() => ({}))) as { models?: unknown[]; error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    const models = curateModels(normalizeOpenCodeModels(data.models ?? []).map((item) => ({
      id: item.id,
      providerID: item.providerID,
      name: item.name,
      ...(item.cost ? { cost: item.cost } : {}),
      free: item.free,
      price: item.price,
      ...(item.variants?.length ? { efforts: item.variants } : {}),
    })));
    this.modelCache.set(key, { models, at: Date.now() });
    return models;
  }

  private async loadRemoteModels(worker: FxWorker, project: string): Promise<ModelOption[]> {
    const key = `remote:${worker.id}:${project}`;
    const cached = this.cachedModels(key);
    if (cached) return cached;
    const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/models`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ directory: project }) });
    const data = (await res.json().catch(() => ({}))) as { models?: unknown[]; error?: string };
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    const models = curateModels(normalizeOpenCodeModels(data.models ?? []).map((item) => ({
      id: item.id,
      providerID: item.providerID,
      name: item.name,
      ...(item.cost ? { cost: item.cost } : {}),
      free: item.free,
      price: item.price,
      ...(item.variants?.length ? { efforts: item.variants } : {}),
    })));
    this.modelCache.set(key, { models, at: Date.now() });
    return models;
  }

  private composer(send: (text: string, files: PromptFile[], clear: () => void, reportStatus: (value: string) => void) => Promise<void>, mode?: ModeToggle, activity?: HTMLElement, allowAttachments = true): HTMLElement {
    const input = h('textarea', { class: 'ui-hub__composer', attrs: { rows: 3, placeholder: allowAttachments ? tr('Escreva uma mensagem. Cole ou arraste arquivos.') : tr('Escreva uma mensagem.'), 'aria-label': tr('Mensagem para o agente') } }) as HTMLTextAreaElement;
    const button = h('button', { class: 'ui-hub__send', type: 'button', text: tr('Enviar'), attrs: { disabled: true } }) as HTMLButtonElement;
    const status = h('p', { class: 'ui-hub__composer-status', role: 'status', attrs: { 'aria-live': 'polite' }, text: allowAttachments ? '' : tr('Anexos não disponíveis para diretores.') });
    const modeButton = mode
      ? h('button', {
          class: `ui-hub__mode is-${mode.current}`,
          type: 'button',
          title: tr('Shift+Tab alterna entre Planejar e Executar'),
          attrs: { 'aria-label': tr('Modo: {0}. Shift+Tab alterna.', [mode.label]), 'aria-keyshortcuts': 'Shift+Tab' },
          on: { click: () => mode.toggle() },
        }, h('span', { class: 'ui-hub__mode-dot', attrs: { 'aria-hidden': 'true' } }), h('span', { text: mode.label }), h('kbd', { text: 'Shift+Tab' }))
      : null;
    const attachments = h('div', { class: 'ui-hub__attachments' });
    attachments.hidden = true;
    const files: PromptFile[] = [];
    const attach = h('button', { class: 'ui-hub__attach', type: 'button', text: tr('Anexar arquivo'), attrs: { 'aria-label': tr('Anexar arquivo') } }) as HTMLButtonElement;
    attach.hidden = !allowAttachments;
    if (!allowAttachments) attach.title = tr('Anexos não disponíveis para diretores.');
    const picker = h('input', { type: 'file', hidden: true, attrs: { multiple: 'multiple', 'aria-hidden': 'true' } }) as HTMLInputElement;

    function renderFiles(): void {
      attachments.replaceChildren(...files.map((file, index) => h('div', { class: 'ui-hub__attachment' },
        file.uri.startsWith('data:image/') ? h('img', { attrs: { src: file.uri, alt: file.name ?? tr('Imagem anexada') } })
          : h('span', { class: 'ui-hub__attachment-name', text: file.name ?? tr('Arquivo') }),
        h('button', {
          class: 'ui-hub__attach-remove', type: 'button', text: '×', attrs: { 'aria-label': tr('Remover anexo') },
          on: { click: () => { files.splice(index, 1); renderFiles(); sync(); } },
        }))));
      attachments.hidden = !files.length;
    }
    async function addFiles(list: File[]): Promise<void> {
      const room = Math.max(0, 4 - files.length);
      if (!room) { setText(status, tr('Limite de 4 anexos por mensagem.')); return; }
      let rejected = false;
      for (const file of list.slice(0, room)) {
        setText(status, tr('Preparando anexo…'));
        const item = await conversationAttachment(file);
        if (!item || [...files, item].reduce((n, f) => n + f.uri.length, 0) > 7_500_000) {
          rejected = true;
        } else files.push(item);
      }
      renderFiles();
      sync();
      if (rejected) setText(status, tr('Anexo ignorado: limite de tamanho excedido ou arquivo ilegível.'));
      else if (files.length) setText(status, tr('{0} anexo(s) pronto(s) para enviar.', [files.length]));
    }
    function sync(): void { button.disabled = !input.value.trim() && !files.length; }

    input.addEventListener('input', sync);
    input.addEventListener('paste', (event) => {
      const data = event.clipboardData;
      if (!data) return;
      const images = [...data.items]
        .filter((item) => item.kind === 'file')
        .map((item) => item.getAsFile())
        .filter((file): file is File => !!file);
      if (!images.length) return;
      if (!data.getData('text/plain')) event.preventDefault();
      if (!allowAttachments) { setText(status, tr('Anexos não disponíveis para diretores.')); return; }
      void addFiles(images);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void submit(); }
    });
    attach.addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => { if (picker.files?.length) void addFiles([...picker.files]); picker.value = ''; });
    button.addEventListener('click', () => void submit());
    async function submit(): Promise<void> {
      const text = input.value.trim();
      if (!text && !files.length) return;
      button.disabled = true;
      input.disabled = true;
      attach.disabled = true;
      setText(status, tr('Enviando…'));
      let customStatus = false;
      const reportStatus = (value: string): void => {
        customStatus = true;
        setText(status, value);
      };
      try {
        await send(text || tr('Segue o arquivo anexado para análise.'), [...files], () => { input.value = ''; sync(); }, reportStatus);
        input.value = '';
        files.length = 0;
        renderFiles();
        if (!customStatus) setText(status, tr('Mensagem enviada.'));
      } catch (error) {
        setText(status, error instanceof Error ? error.message : tr('Não foi possível enviar.'));
      } finally {
        input.disabled = false;
        attach.disabled = false;
        sync();
      }
    }
    const wrap = h('div', { class: 'ui-hub__composer-wrap' },
      attachments,
      input,
      ...(activity ? [activity] : []),
      h('div', { class: 'ui-hub__composer-actions' },
        h('div', { class: 'ui-hub__composer-left' }, modeButton, status),
        h('div', { class: 'ui-hub__composer-buttons' }, allowAttachments ? attach : null, button),
        picker));
    wrap.addEventListener('dragover', (event) => { event.preventDefault(); wrap.classList.add('is-drop'); });
    wrap.addEventListener('dragleave', () => wrap.classList.remove('is-drop'));
    wrap.addEventListener('drop', (event) => {
      event.preventDefault();
      wrap.classList.remove('is-drop');
      const dropped = [...(event.dataTransfer?.files ?? [])];
      if (dropped.length && !allowAttachments) setText(status, tr('Anexos não disponíveis para diretores.'));
      else if (dropped.length) void addFiles(dropped);
    });
    return wrap;
  }

  /** Navegador de pastas do PC remoto ou do NOTEBOOK, usado pela Nova conversa. */
  private pickRemoteProject(worker: FxWorker | 'local', initialPath?: string): Promise<string | undefined> {
    return new Promise((resolve) => {
      const local = worker === 'local';
      const workerId = local ? 'local' : worker.id;
      const pcName = local ? 'NOTEBOOK' : pcDisplayName(worker.id, worker.name);
      const roots = preferredConversationRoots(pcName, workerId);
      const pathLabel = h('div', { class: 'ui-hub__folder-path', text: tr('Carregando pastas…') });
      const list = h('div', { class: 'ui-hub__folder-list' });
      const filter = h('input', { class: 'ui-hub__input', attrs: { type: 'search', placeholder: tr('Buscar projeto ou caminho neste PC'), 'aria-label': tr('Buscar projeto ou caminho neste PC') } }) as HTMLInputElement;
      let showAll = false;
      let entries: Array<{ name?: string; path?: string; kind?: string }> = [];
      const all = h('button', { class: 'ui-hub__ghost', type: 'button', text: tr('Todas as pastas') });
      const renderEntries = (): void => {
        const query = normalizeConversationSearch(filter.value);
        list.replaceChildren();
        for (const entry of entries) {
          if (!entry.path || (!showAll && !query && isTemporaryConversationFolder(entry.path))) continue;
          if (query && !normalizeConversationSearch(`${entry.name ?? ''} ${entry.path}`).includes(query)) continue;
          list.append(h('button', {
            class: 'ui-hub__folder-item', type: 'button', on: { click: () => void load(entry.path!, true) },
          },
            h('span', { text: entry.kind === 'drive' ? '▰' : entry.kind === 'home' ? '⌂' : '▸', attrs: { 'aria-hidden': 'true' } }),
            h('span', {}, h('strong', { text: entry.name ?? entry.path }), h('small', { text: entry.path }))));
        }
        if (!list.childElementCount) list.append(h('p', { class: 'ui-hub__pc-empty', text: tr('Nenhuma pasta encontrada.') }));
      };
      filter.addEventListener('input', renderEntries);
      all.addEventListener('click', () => {
        showAll = !showAll;
        all.textContent = showAll ? tr('Mostrar menos') : tr('Todas as pastas');
        renderEntries();
      });
      const error = h('p', { class: 'ui-hub__composer-status', role: 'status' });
      const back = h('button', { class: 'ui-hub__ghost', type: 'button', text: tr('Voltar'), attrs: { disabled: true } }) as HTMLButtonElement;
      const choose = h('button', { class: 'ui-hub__send', type: 'button', text: tr('Usar esta pasta'), attrs: { disabled: true } }) as HTMLButtonElement;
      let current = '';
      let backdrop: HTMLElement;
      const history: string[] = [];
      const close = (path?: string): void => { backdrop.remove(); resolve(path); };
      const load = async (path: string, push = true): Promise<void> => {
        const from = current;
        current = '';
        choose.disabled = true;
        back.disabled = true;
        setText(error, '');
        entries = [];
        list.replaceChildren();
        setText(pathLabel, tr('Carregando pastas…'));
        try {
          const res = local
            ? await fetch(`/api/local/browse?path=${encodeURIComponent(path || '@roots')}`, { cache: 'no-store' })
            : await fetch(`/api/fx-workers/${encodeURIComponent(workerId)}/browse`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: path || '@roots' }) });
          const body = (await res.json().catch(() => ({}))) as { path?: string; entries?: Array<{ name?: string; path?: string; kind?: string }>; error?: string };
          if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
          if (push && from) history.push(from);
          current = typeof body.path === 'string' ? body.path : '';
          setText(pathLabel, current || tr('Computadores disponíveis'));
          choose.disabled = !current;
          back.disabled = !history.length;
          entries = body.entries ?? [];
          filter.value = '';
          renderEntries();
        } catch (err) {
          setText(pathLabel, current || tr('Computadores disponíveis'));
          setText(error, err instanceof Error ? err.message : tr('Falha ao listar pastas.'));
        }
      };
      back.addEventListener('click', () => { const previous = history.pop(); if (previous !== undefined) void load(previous, false); });
      choose.addEventListener('click', () => { if (current) close(current); });
      backdrop = h('div', { class: 'ui-hub__folder-backdrop', on: { click: (event) => { if (event.target === backdrop) close(); } } },
        h('section', { class: 'ui-hub__folder', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': tr('Escolher pasta') } },
          h('header', {}, h('h3', { text: tr('Escolher pasta em {0}', [pcName]) }), h('button', { class: 'ui-hub__close', type: 'button', text: '×', attrs: { 'aria-label': tr('Fechar') }, on: { click: () => close() } })),
          h('div', { class: 'ui-hub__folder-actions' },
            ...roots.map((root) => h('button', { class: 'ui-hub__ghost', type: 'button', text: folderName(root), attrs: { title: root }, on: { click: () => void load(root) } })),
            h('button', { class: 'ui-hub__ghost', type: 'button', text: tr('Discos e pastas'), on: { click: () => void load('@roots') } })),
          pathLabel, filter, list, all, error,
          h('div', { class: 'ui-hub__folder-actions' },
            back,
            h('button', { class: 'ui-hub__ghost', type: 'button', text: tr('Cancelar'), on: { click: () => close() } }),
            choose)));
      this.el.append(backdrop);
      const start = initialPath || roots[0];
      if (start) {
        history.push('@roots');
        void load(start, false);
      } else void load('@roots', false);
    });
  }

  private openWizard(workerId?: string, presetProject?: string, presetModel?: { id: string; providerID: string }, presetEngine?: 'opencode' | 'codex' | 'claude'): void {
    if (this.wizard) return;
    const pc = h('select', { class: 'ui-hub__select', attrs: { 'aria-label': tr('PC') } }) as HTMLSelectElement;
    pc.append(new Option('NOTEBOOK', 'local'));
    for (const worker of this.workers) {
      const option = new Option(`${pcDisplayName(worker.id, worker.name)}${worker.status === 'online' ? '' : ` (${tr('offline')})`}`, worker.id);
      pc.append(option);
    }
    if (workerId && [...pc.options].some((option) => option.value === workerId && !option.disabled)) pc.value = workerId;
    const project = h('select', { class: 'ui-hub__select', attrs: { 'aria-label': tr('Projeto') } }) as HTMLSelectElement;
    const projectSearch = h('input', { class: 'ui-hub__input', attrs: { type: 'search', placeholder: tr('Buscar projeto ou caminho neste PC'), 'aria-label': tr('Buscar projeto ou caminho neste PC') } }) as HTMLInputElement;
    const projectNote = h('small', { class: 'ui-hub__pc', role: 'status' });
    const projectShortcuts = h('div', { class: 'ui-hub__folder-shortcuts' });
    const toggleFolders = h('button', { class: 'ui-hub__ghost', type: 'button', text: tr('Todas as pastas') }) as HTMLButtonElement;
    let showAllFolders = false;
    let searchSequence = 0;
    const searchSubfolders = h('button', { class: 'ui-hub__ghost', type: 'button', text: tr('Buscar nas subpastas'), hidden: true }) as HTMLButtonElement;
    let folderRequest = 0;
    let folderTarget = '';
    let availableFolders: ConversationFolderCandidate[] = [];
    const showProjectOptions = (preferred = project.value): void => {
      const query = normalizeConversationSearch(projectSearch.value);
      const matches = availableFolders.filter((item) => !query || normalizeConversationSearch(`${item.name ?? ''} ${item.path}`).includes(query));
      const worker = this.workers.find((item) => item.id === pc.value);
      const roots = preferredConversationRoots(pc.value === 'local' ? 'NOTEBOOK' : pcDisplayName(pc.value, worker?.name ?? pc.value), pc.value);
      const filtered = query || showAllFolders ? matches : commonConversationFolders(matches, roots, preferred);
      project.replaceChildren(new Option(tr('Selecione um projeto'), ''));
      for (const item of filtered) {
        const option = new Option(item.name || folderName(item.path), item.path);
        option.title = item.path;
        project.append(option);
      }
      project.append(new Option(tr('Procurar pasta…'), '__browse'));
      project.value = filtered.some((item) => normalizeConversationFolder(item.path) === normalizeConversationFolder(preferred))
        ? filtered.find((item) => normalizeConversationFolder(item.path) === normalizeConversationFolder(preferred))!.path : '';
      setText(projectNote, project.value || (query || showAllFolders ? tr('{0} pasta(s) encontrada(s)', [filtered.length]) : ''));
      projectShortcuts.querySelectorAll('button').forEach((button) => {
        const active = normalizeConversationFolder(button.title) === normalizeConversationFolder(project.value) && !!project.value;
        button.setAttribute('aria-pressed', String(active));
      });
    };
    const renderShortcuts = (): void => {
      const worker = this.workers.find((item) => item.id === pc.value);
      const roots = preferredConversationRoots(pc.value === 'local' ? 'NOTEBOOK' : pcDisplayName(pc.value, worker?.name ?? pc.value), pc.value);
      projectShortcuts.replaceChildren(...roots.map((path) => h('button', {
        class: 'ui-hub__ghost', type: 'button', text: folderName(path), attrs: { title: path },
        on: { click: () => {
          projectSearch.value = '';
          searchSubfolders.hidden = true;
          availableFolders = conversationProjectFolders({ pc: pc.value, candidates: [...availableFolders, { pc: pc.value, path }], preferredRoots: roots });
          showProjectOptions(path);
          void loadModels();
          sync();
        } },
      })));
      projectShortcuts.hidden = !roots.length;
    };
    toggleFolders.addEventListener('click', () => {
      showAllFolders = !showAllFolders;
      toggleFolders.textContent = showAllFolders ? tr('Mostrar menos') : tr('Todas as pastas');
      toggleFolders.setAttribute('aria-pressed', String(showAllFolders));
      showProjectOptions();
    });
    searchSubfolders.addEventListener('click', () => {
      const target = pc.value;
      const query = normalizeConversationSearch(projectSearch.value);
      const worker = this.workers.find((item) => item.id === target);
      if (!query || (target !== 'local' && worker?.status !== 'online')) return;
      const sequence = ++searchSequence;
      searchSubfolders.disabled = true;
      setText(projectNote, tr('Buscando subpastas…'));
      void (async () => {
        const roots = preferredConversationRoots(target === 'local' ? 'NOTEBOOK' : pcDisplayName(target, worker?.name ?? target), target);
        const queue = (roots.length ? roots : ['@roots']).map((path) => ({ path, depth: 0 }));
        const visited = new Set<string>();
        const found: ConversationFolderCandidate[] = [];
        let failed = false;
        while (queue.length && visited.size < 300 && sequence === searchSequence && this.wizard) {
          const batch = queue.splice(0, Math.min(4, 300 - visited.size));
          await Promise.all(batch.map(async ({ path, depth }) => {
            const key = normalizeConversationFolder(path);
            if (visited.has(key)) return;
            visited.add(key);
            try {
              const res = target === 'local'
                ? await fetch(`/api/local/browse?path=${encodeURIComponent(path)}`, { cache: 'no-store', signal: AbortSignal.timeout(12_000) })
                : await fetch(`/api/fx-workers/${encodeURIComponent(target)}/browse`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }), signal: AbortSignal.timeout(12_000) });
              if (!res.ok) { failed = true; return; }
              const body = await res.json() as { entries?: Array<{ path?: string; name?: string; kind?: string }> };
              for (const entry of body.entries ?? []) {
                if (!entry.path || entry.kind === 'file') continue;
                const name = entry.name || folderName(entry.path);
                if (normalizeConversationSearch(`${name} ${entry.path}`).includes(query)) found.push({ pc: target, path: entry.path, name });
                if (depth < 3 && !/^(node_modules|\.git|dist|build|\.venv|venv|__pycache__)$/i.test(name)) queue.push({ path: entry.path, depth: depth + 1 });
              }
            } catch { failed = true; }
          }));
        }
        if (sequence !== searchSequence || !this.wizard) return;
        availableFolders = conversationProjectFolders({ pc: target, pcName: target, candidates: [...availableFolders, ...found] });
        showProjectOptions();
        if (queue.length || failed) setText(projectNote, tr('Busca parcial em subpastas'));
        searchSubfolders.disabled = false;
      })();
    });
    const projectBrowse = h('button', { class: 'ui-hub__ghost ui-hub__browse', type: 'button', text: tr('Procurar pasta…') });
    const engine = h('select', { class: 'ui-hub__select', attrs: { 'aria-label': tr('Motor') } }) as HTMLSelectElement;
    engine.append(new Option('Claude', 'claude'), new Option('Codex', 'codex'), new Option('OpenCode', 'opencode'));
    engine.value = presetEngine ?? 'codex';
    const engineNote = h('small', { class: 'ui-hub__pc', hidden: true });
    const mode = h('select', { class: 'ui-hub__select', attrs: { 'aria-label': tr('Modo') } }) as HTMLSelectElement;
    mode.append(new Option(tr('Executar'), 'build'), new Option(tr('Planejar'), 'plan'));
    const name = h('input', { class: 'ui-hub__input', attrs: { type: 'text', placeholder: tr('Nome do agente (opcional; em branco = nome automático único)'), 'aria-label': tr('Nome do agente') } }) as HTMLInputElement;
    const modelProvider = h('select', { class: 'ui-hub__select', attrs: { 'aria-label': tr('Filtrar por provedor'), title: tr('Filtrar modelos por provedor') } }) as HTMLSelectElement;
    modelProvider.append(new Option(tr('Todos os provedores'), ''));
    modelProvider.disabled = true;
    const modelSelect = h('select', { class: 'ui-hub__select', attrs: { 'aria-label': tr('Modelo') } }) as HTMLSelectElement;
    modelSelect.append(new Option(tr('Selecione um projeto primeiro'), ''));
    modelSelect.disabled = true;
    const modelNote = h('small', { class: 'ui-hub__pc', text: tr('Selecione um projeto para carregar os modelos.') });
    const modelField = h('label', { class: 'ui-hub__field' }, h('span', { text: tr('Modelo') }), h('div', { class: 'ui-hub__row' }, modelProvider, modelSelect), modelNote);
    const codexModelSelect = h('select', { class: 'ui-hub__select', attrs: { 'aria-label': tr('Modelo do Codex') } }) as HTMLSelectElement;
    const codexEffortSelect = h('select', { class: 'ui-hub__select', attrs: { 'aria-label': tr('Nível de inteligência do Codex') } }) as HTMLSelectElement;
    const codexModelNote = h('small', { class: 'ui-hub__pc', text: tr('O catálogo do Codex é lido do CLI neste PC; o nível vale já na abertura.') });
    const codexModelField = h('label', { class: 'ui-hub__field', hidden: true }, h('span', { text: tr('Codex · modelo') }), codexModelSelect);
    const codexEffortField = h('label', { class: 'ui-hub__field', hidden: true }, h('span', { text: tr('Codex · nível de inteligência') }), codexEffortSelect, codexModelNote);
    const claudeModelSelect = h('select', { class: 'ui-hub__select', attrs: { 'aria-label': tr('Modelo do Claude') } }) as HTMLSelectElement;
    const claudeEffortSelect = h('select', { class: 'ui-hub__select', attrs: { 'aria-label': tr('Nível de inteligência do Claude') } }) as HTMLSelectElement;
    const claudeModelNote = h('small', { class: 'ui-hub__pc', text: tr('Modelos e níveis do Claude Code neste Worker; valem já na abertura.') });
    const claudeModelField = h('label', { class: 'ui-hub__field', hidden: true }, h('span', { text: tr('Claude · modelo') }), claudeModelSelect);
    const claudeEffortField = h('label', { class: 'ui-hub__field', hidden: true }, h('span', { text: tr('Claude · nível de inteligência') }), claudeEffortSelect, claudeModelNote);
    let claudeModels: CodexModelOption[] = [];
    const fillWizardClaudeEfforts = (preferred?: string): void => {
      const chosen = claudeModels.find((item) => item.id === claudeModelSelect.value) ?? claudeModels[0];
      claudeEffortSelect.replaceChildren(new Option(tr('Nível padrão'), ''));
      for (const level of chosen?.efforts ?? []) claudeEffortSelect.append(new Option(`${level} · ${codexEffortHints[level] ?? level}`, level));
      claudeEffortSelect.value = resolveModelEffort(chosen, preferred);
      claudeEffortSelect.disabled = !(chosen?.efforts?.length);
    };
    claudeModelSelect.addEventListener('change', () => fillWizardClaudeEfforts());
    const loadWizardClaudeModels = async (): Promise<void> => {
      claudeModelSelect.replaceChildren(new Option(tr('Carregando modelos do Claude.'), ''));
      claudeEffortSelect.replaceChildren(new Option(tr('-'), ''));
      claudeModelSelect.disabled = true;
      claudeEffortSelect.disabled = true;
      try {
        const res = pc.value === 'local'
          ? await fetch('/api/claude/models', { cache: 'no-store' })
          : await fetch(`/api/fx-workers/${encodeURIComponent(pc.value)}/claude-models`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const body = await res.json().catch(() => ({})) as { models?: unknown[]; error?: string };
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        claudeModels = normalizeCodexModels(body.models ?? []);
        const first = claudeModels[0];
        claudeModelSelect.replaceChildren(new Option(first ? `${tr('Padrão do Claude')} (${first.name}${first.defaultEffort ? ` · ${first.defaultEffort}` : ''})` : tr('Padrão do Claude'), ''));
        for (const item of claudeModels) claudeModelSelect.append(new Option(`${item.name} · ${item.id}`, item.id));
        claudeModelSelect.value = '';
        fillWizardClaudeEfforts();
        claudeModelSelect.disabled = !claudeModels.length;
      } catch (error) {
        claudeModels = [];
        claudeModelSelect.replaceChildren(new Option(tr('Catálogo do Claude indisponível'), ''));
        claudeEffortSelect.replaceChildren(new Option(tr('-'), ''));
        setText(claudeModelNote, error instanceof Error ? error.message : tr('Não foi possível carregar os modelos do Claude.'));
      }
    };
    const codexEffortHints: Record<string, string> = { minimal: tr('mínimo'), low: tr('mais econômico'), medium: tr('equilibrado'), high: tr('mais raciocínio'), xhigh: tr('extra alto'), max: tr('máximo'), ultra: tr('ultra') };
    let codexModels: CodexModelOption[] = [];
    const fillWizardCodexEfforts = (preferred?: string): void => {
      const chosen = codexModels.find((item) => item.id === realCodexModelId(codexModelSelect.value)) ?? codexModels[0];
      codexEffortSelect.replaceChildren(new Option(tr('Nível padrão'), ''));
      for (const level of chosen?.efforts ?? []) codexEffortSelect.append(new Option(`${level} · ${codexEffortHints[level] ?? level}`, level));
      codexEffortSelect.value = resolveModelEffort(chosen, preferred);
      codexEffortSelect.disabled = !(chosen?.efforts?.length);
    };
    codexModelSelect.addEventListener('change', () => fillWizardCodexEfforts());
    const loadWizardCodexModels = async (): Promise<void> => {
      codexModelSelect.replaceChildren(new Option(tr('Carregando modelos do Codex…'), ''));
      codexEffortSelect.replaceChildren(new Option(tr('—'), ''));
      codexModelSelect.disabled = true;
      codexEffortSelect.disabled = true;
      try {
        let raw: unknown[] = [];
        if (pc.value === 'local') {
          const res = await fetch('/api/codex/models', { cache: 'no-store' });
          const body = await res.json().catch(() => ({})) as { models?: unknown[]; error?: string };
          if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
          raw = body.models ?? [];
        } else {
          const res = await fetch(`/api/fx-workers/${encodeURIComponent(pc.value)}/codex-models`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
          const body = await res.json().catch(() => ({})) as { models?: unknown[]; error?: string };
          if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
          raw = body.models ?? [];
        }
        codexModels = normalizeCodexModels(raw);
        const first = codexModels[0];
        codexModelSelect.replaceChildren(new Option(first ? `${tr('Padrão do Codex')} (${first.name}${first.defaultEffort ? ` · ${first.defaultEffort}` : ''})` : tr('Padrão do Codex'), ''));
        for (const item of codexModels) codexModelSelect.append(new Option(`${item.name} · ${item.id}`, item.id));
        codexModelSelect.value = '';
        fillWizardCodexEfforts();
        codexModelSelect.disabled = !codexModels.length;
      } catch (error) {
        codexModels = [];
        codexModelSelect.replaceChildren(new Option(tr('Catálogo do Codex indisponível'), ''));
        codexEffortSelect.replaceChildren(new Option(tr('—'), ''));
        setText(codexModelNote, error instanceof Error ? error.message : tr('Não foi possível carregar os modelos do Codex.'));
      }
    };
    let models: Array<{ id: string; providerID: string; name: string; cost?: { input?: number; output?: number }; free: boolean; price?: 'free' | 'paid' | 'unknown' }> = [];
    const prompt = h('textarea', { class: 'ui-hub__composer', attrs: { rows: 4, placeholder: tr('Primeira mensagem / tarefa'), 'aria-label': tr('Primeira mensagem') } }) as HTMLTextAreaElement;
    const status = h('p', { class: 'ui-hub__composer-status', role: 'status' });
    const submit = h('button', { class: 'ui-hub__send', type: 'button', text: tr('Criar conversa'), attrs: { disabled: true } }) as HTMLButtonElement;
    const close = () => this.closeWizard();
    const selectedModel = () => {
      const [providerID, ...rest] = modelSelect.value.split('\n');
      const id = rest.join('\n');
      return models.find((model) => model.providerID === providerID && model.id === id);
    };
    const fillWizardModels = (preset?: { id: string; providerID: string }): void => {
      modelSelect.replaceChildren(new Option(tr('Modelo padrão do OpenCode'), ''));
      const filtered = filterModels(models, modelProvider.value);
      const groups = groupModelsByPrice(filtered);
      const add = (label: string, list: typeof models, disabled = false) => {
        if (!list.length) return;
        const group = document.createElement('optgroup');
        group.label = label;
        for (const model of list) {
          const option = new Option(modelDisplayLabel(model), `${model.providerID}\n${model.id}`);
          option.disabled = disabled;
          group.append(option);
        }
        modelSelect.append(group);
      };
      add(tr('Gratuitos'), groups.free);
      add(tr('Pagos'), groups.paid);
      add(tr('Preço desconhecido — bloqueados'), groups.unknown, true);
      if (preset) {
        const value = `${preset.providerID}\n${preset.id}`;
        if ([...modelSelect.options].some((option) => option.value === value)) modelSelect.value = value;
      }
    };
    const sync = () => {
      const model = selectedModel();
      const state = model ? priceStateOf(model) : undefined;
      const blocked = engine.value === 'opencode' && state === 'unknown';
      const online = pc.value === 'local' || this.workers.some((worker) => worker.id === pc.value && worker.status === 'online');
      submit.disabled = !online || !project.value.trim() || project.value === '__browse' || !prompt.value.trim() || blocked;
    };
    const loadModels = async () => {
      if (pc.value !== 'local' && this.workers.find((worker) => worker.id === pc.value)?.status !== 'online') {
        modelSelect.disabled = true;
        codexModelSelect.disabled = true;
        codexEffortSelect.disabled = true;
        claudeModelSelect.disabled = true;
        claudeEffortSelect.disabled = true;
        setText(modelNote, tr('PC offline no momento.'));
        sync();
        return;
      }
      const codex = engine.value === 'codex';
      const claude = engine.value === 'claude';
      modelField.hidden = codex || claude;
      codexModelField.hidden = !codex;
      codexEffortField.hidden = !codex;
      claudeModelField.hidden = !claude;
      claudeEffortField.hidden = !claude;
      if (codex) { void loadWizardCodexModels(); sync(); return; }
      if (claude) { void loadWizardClaudeModels(); sync(); return; }
      const dir = project.value.trim();
      if (!dir) {
        modelNote.textContent = tr('Selecione um projeto para carregar os modelos.');
        modelSelect.replaceChildren(new Option(tr('Selecione um projeto primeiro'), ''));
        modelSelect.disabled = true;
        modelProvider.disabled = true;
        models = [];
        sync();
        return;
      }
      modelNote.textContent = tr('Carregando modelos…');
      modelSelect.replaceChildren(new Option(tr('Carregando modelos…'), ''));
      modelSelect.disabled = true;
      modelProvider.disabled = true;
      try {
        let raw: Array<{ id?: unknown; providerID?: unknown; name?: unknown; cost?: unknown; free?: unknown; price?: unknown }> = [];
        if (pc.value === 'local') {
          const local = (this.ctx.store.snapshot?.agents ?? []).find((agent) => agent.provider === 'opencode');
          if (local) {
            const res = await fetch(`/api/opencode/models?agentId=${encodeURIComponent(local.id)}`);
            const data = (await res.json().catch(() => ({}))) as { models?: typeof raw };
            if (res.ok && Array.isArray(data.models)) raw = data.models;
          }
        } else {
          const res = await fetch(`/api/fx-workers/${encodeURIComponent(pc.value)}/models`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ directory: dir }) });
          const data = (await res.json().catch(() => ({}))) as { models?: typeof raw };
          if (res.ok && Array.isArray(data.models)) raw = data.models;
        }
        models = curateModels(raw.flatMap((item) => {
          const id = typeof item.id === 'string' ? item.id : '';
          const providerID = typeof item.providerID === 'string' ? item.providerID : '';
          if (!id || !providerID) return [];
          const cost = costOf(item.cost);
          const name = typeof item.name === 'string' ? item.name : id;
          const rawPrice = item.price === 'free' || item.price === 'paid' || item.price === 'unknown' ? item.price : undefined;
          const freeFlag = typeof item.free === 'boolean' ? item.free : undefined;
          const price = rawPrice ?? priceStateOf({ id, providerID, name, ...(cost ? { cost } : {}), ...(freeFlag === undefined ? {} : { free: freeFlag }) });
          return [{ id, providerID, name, ...(cost ? { cost } : {}), free: price === 'free', price }];
        }));
        modelProvider.replaceChildren(...providerFilterOptions(models).map((option) => new Option(option.label, option.id)));
        modelProvider.value = '';
        modelProvider.disabled = !models.length;
        fillWizardModels(presetModel);
        modelNote.textContent = models.length ? tr('{0} modelos; o padrão usa o modelo gratuito do projeto.', [models.length]) : tr('O projeto não retornou modelos; usa o padrão.');
      } catch (error) {
        modelSelect.replaceChildren(new Option(tr('Modelo padrão do OpenCode'), ''));
        modelNote.textContent = error instanceof Error ? error.message : tr('Não foi possível carregar os modelos.');
        models = [];
      } finally {
        modelSelect.disabled = false;
        sync();
      }
    };
    const fillProjects = async (presetProject?: string): Promise<void> => {
      const target = pc.value;
      const request = ++folderRequest;
      const previous = presetProject || (folderTarget === target ? project.value : '');
      folderTarget = target;
      showAllFolders = false;
      toggleFolders.textContent = tr('Todas as pastas');
      toggleFolders.setAttribute('aria-pressed', 'false');
      renderShortcuts();
      searchSequence++;
      searchSubfolders.hidden = true;
      searchSubfolders.disabled = false;
      projectSearch.value = '';
      availableFolders = [];
      showProjectOptions('');
      setText(projectNote, tr('Carregando pastas…'));
      const openProjects = this.currentOpenProjects();
      const worker = this.workers.find((item) => item.id === target);
      const pcName = target === 'local' ? 'NOTEBOOK' : pcDisplayName(target, worker?.name ?? target);
      const candidates: ConversationFolderCandidate[] = openProjects.filter((item) => item.pc === target)
        .map((item) => ({ pc: target, path: item.path }));
      if (target === 'local') {
        for (const agent of this.ctx.store.snapshot?.agents ?? []) if (agent.kind === 'main') candidates.push({ pc: target, path: agent.roomId });
        for (const item of loadWorkerProjects('local')) candidates.push({ pc: target, path: item.path });
        try {
          const res = await fetch('/api/spawn/folders', { cache: 'no-store' });
          if (res.ok) {
            const body = (await res.json()) as { folders?: Array<{ path?: unknown }> };
            for (const folder of body.folders ?? []) if (typeof folder.path === 'string') candidates.push({ pc: target, path: folder.path });
          }
        } catch { /* sem histórico local */ }
      } else {
        if (worker) {
          for (const item of loadWorkerProjects(worker.id)) candidates.push({ pc: target, path: item.path });
          for (const item of this.items) if (item.kind === 'fx' && item.worker.id === worker.id) candidates.push({ pc: target, path: item.task.project });
        }
      }
      if (previous && previous !== '__browse') candidates.push({ pc: target, path: previous });
      await this.loadProjectFolders();
      if (request !== folderRequest || pc.value !== target) return;
      const chosen = project.value && project.value !== '__browse' ? [{ pc: target, path: project.value }] : [];
      availableFolders = conversationProjectFolders({ pc: target, pcName, candidates: [...this.projectFolders, ...candidates, ...chosen] });
      const selected = project.value && project.value !== '__browse' ? project.value : previous;
      showProjectOptions(selected);
      modelNote.textContent = project.value
        ? tr('Modelo padrão do OpenCode')
        : (target === 'local' ? tr('Escolha um projeto do notebook ou use Procurar pasta.') : tr('Escolha um projeto ou use Procurar pasta.'));
      projectBrowse.disabled = false;
      sync();
      if (project.value) await loadModels();
    };
    const browseProject = async (): Promise<void> => {
      const target = pc.value;
      const worker = target === 'local' ? undefined : this.workers.find((item) => item.id === target);
      if (target !== 'local' && !worker) return;
      const key = target === 'local' ? 'local' : worker!.id;
      const picked = await this.pickRemoteProject(target === 'local' ? 'local' : worker!, project.value === '__browse' ? undefined : project.value || undefined);
      if (!picked) { project.value = project.options[0]?.value ?? ''; return; }
      rememberWorkerProject(key, picked);
      let option = [...project.options].find((item) => item.value === picked);
      if (!option) {
        option = new Option(resolveProjectLabel(target, picked, { rooms: this.ctx.store.snapshot?.rooms, openProjects: this.currentOpenProjects() }), picked);
        option.title = picked;
        project.insertBefore(option, project.lastElementChild);
      }
      project.value = picked;
      availableFolders = conversationProjectFolders({ pc: target, candidates: [...availableFolders, { pc: target, path: picked }] });
      setText(projectNote, picked);
      await loadModels();
      sync();
    };
    projectBrowse.addEventListener('click', () => void browseProject());
    projectSearch.addEventListener('input', () => {
      searchSequence++;
      searchSubfolders.disabled = false;
      searchSubfolders.hidden = !projectSearch.value.trim();
      const previous = project.value;
      showProjectOptions();
      if (previous !== project.value) void loadModels();
      sync();
    });
    project.addEventListener('change', () => {
      if (project.value === '__browse') { void browseProject(); return; }
      setText(projectNote, project.value);
      void loadModels();
      sync();
    });
    prompt.addEventListener('input', sync);
    const syncEngines = (): void => {
      const worker = this.workers.find((item) => item.id === pc.value);
      const isLocal = pc.value === 'local';
      const codexAvailable = isLocal || !!worker?.codex;
      const claudeAvailable = !isLocal && !!worker?.claude;
      const codexOption = [...engine.options].find((option) => option.value === 'codex');
      if (codexOption) codexOption.disabled = !codexAvailable;
      const claudeOption = [...engine.options].find((option) => option.value === 'claude');
      if (claudeOption) {
        claudeOption.disabled = !claudeAvailable;
        claudeOption.text = claudeAvailable ? 'Claude' : (isLocal ? tr('Claude (nos Workers)') : tr('Claude (não detectado neste PC)'));
      }
      if (!codexAvailable && engine.value === 'codex') engine.value = 'opencode';
      if (!claudeAvailable && engine.value === 'claude') engine.value = codexAvailable ? 'codex' : 'opencode';
      const missingCodex = engine.value === 'codex' && !codexAvailable;
      const missingClaude = engine.value === 'claude' && !claudeAvailable;
      engineNote.hidden = !missingCodex && !missingClaude;
      engineNote.textContent = missingCodex
        ? tr('Codex não detectado neste PC. Use OpenCode ou instale o Codex CLI.')
        : missingClaude
          ? (isLocal ? tr('Claude está disponível nos Workers; no Notebook use OpenCode ou Codex.') : tr('Claude não detectado neste PC. Atualize o Worker ou instale o Claude Code CLI.'))
          : '';
      projectBrowse.disabled = pc.value !== 'local' && worker?.status !== 'online';
      sync();
    };
    pc.addEventListener('change', () => {
      syncEngines(); void fillProjects();
      if (engine.value === 'codex') void loadWizardCodexModels();
      else if (engine.value === 'claude') void loadWizardClaudeModels();
    });
    engine.addEventListener('change', () => { syncEngines(); void loadModels(); });
    modelProvider.addEventListener('change', () => { fillWizardModels(); sync(); });
    modelSelect.addEventListener('change', sync);
    submit.addEventListener('click', async () => {
      const target = pc.value;
      let dir = project.value.trim();
      const text = prompt.value.trim();
      const model = engine.value === 'opencode' ? selectedModel() : undefined;
      const isPaid = !!model && priceStateOf(model) === 'paid';
      if (!dir || !text || (!!model && priceStateOf(model) === 'unknown')) return;
      submit.disabled = true;
      setText(status, tr('Criando conversa…'));
      try {
        // As raízes favoritas são atalhos de navegação e às vezes contêm vários projetos.
        // Descobre antes do envio; o agente deve receber uma pasta de projeto concreta.
        const currentWorker = target === 'local' ? undefined : this.workers.find((entry) => entry.id === target);
        const pcName = target === 'local' ? 'NOTEBOOK' : pcDisplayName(target, currentWorker?.name ?? target);
        const parentRoot = preferredConversationRoots(pcName, target)
          .find((root) => normalizeConversationFolder(root) === normalizeConversationFolder(dir));
        if (parentRoot) {
          if (target !== 'local' && !currentWorker) throw new Error(tr('PC não encontrado.'));
          const rootName = normalizeConversationSearch(folderName(parentRoot));
          const requestText = normalizeConversationSearch(`${text.slice(0, 80)} ${text}`);
          if (!rootName || !requestText.includes(rootName)) {
            setText(status, tr('Conferindo…'));
            const queue: Array<{ path: string; depth: number }> = [{ path: parentRoot, depth: 0 }];
            const visited = new Set<string>();
            const children: Array<{ name: string; path: string }> = [];
            let searchFailed = false;
            while (queue.length && visited.size < 300) {
              const batch = queue.splice(0, Math.min(4, 300 - visited.size));
              await Promise.all(batch.map(async ({ path, depth }) => {
                const key = normalizeConversationFolder(path);
                if (visited.has(key)) return;
                visited.add(key);
                try {
                  const response = target === 'local'
                    ? await fetch(`/api/local/browse?path=${encodeURIComponent(path)}`, { cache: 'no-store', signal: AbortSignal.timeout(12_000) })
                    : await fetch(`/api/fx-workers/${encodeURIComponent(target)}/browse`, {
                        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }), signal: AbortSignal.timeout(12_000),
                      });
                  const listing = await response.json().catch(() => ({})) as {
                    entries?: Array<{ name?: string; path?: string; directory?: boolean; kind?: string }>;
                    error?: string;
                  };
                  if (!response.ok) { searchFailed = true; return; }
                  for (const entry of listing.entries ?? []) {
                    if (!entry.path || !entry.name || entry.directory === false || entry.kind === 'file') continue;
                    children.push({ name: entry.name, path: entry.path });
                    if (depth < 3 && !/^(node_modules|\.git|dist|build|\.venv|venv|__pycache__)$/i.test(entry.name)) {
                      queue.push({ path: entry.path, depth: depth + 1 });
                    }
                  }
                } catch { searchFailed = true; }
              }));
            }
            // Só encaminha quando a busca terminou inteira e encontrou um alvo inequívoco.
            const matchingChild = !searchFailed && queue.length === 0
              ? explicitProjectChild(children, text.slice(0, 80), text)
              : undefined;
            if (matchingChild) {
              dir = matchingChild;
              project.value = matchingChild;
              setText(projectNote, matchingChild);
            } else {
              // Sem alvo único ou com busca parcial, pede a pasta concreta em vez de adivinhar.
              const chosen = await this.pickRemoteProject(target === 'local' ? 'local' : currentWorker!, parentRoot);
              if (!chosen || normalizeConversationFolder(chosen) === normalizeConversationFolder(parentRoot)) {
                throw new Error(searchFailed || queue.length ? tr('Busca parcial em subpastas') : tr('Escolha a pasta específica do projeto.'));
              }
              dir = chosen;
              project.value = chosen;
              setText(projectNote, chosen);
            }
          }
        }
        setText(status, tr('Criando conversa…'));
        if (target === 'local') {
          if (engine.value === 'codex') {
            const selection = resolveCodexSelection(codexModels, codexModelSelect.value, codexEffortSelect.value);
            const res = await fetch('/api/codex/open', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                directory: dir,
                ...(selection ? { model: selection.modelID, effort: selection.effort } : {}),
              }),
            });
            if (!res.ok) throw new Error((await res.json().catch(() => ({})) as { error?: string }).error ?? `HTTP ${res.status}`);
            this.ctx.announce(tr('Codex aberto. A sessão aparece em instantes.'));
          } else {
            const res = await fetch('/api/conversations/local/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ directory: dir, title: name.value.trim() || text.slice(0, 80), prompt: text, agent: mode.value, ...(model ? { model: { id: model.id, providerID: model.providerID }, paidApproved: isPaid } : {}) }) });
            if (!res.ok) {
              const data = await res.json().catch(() => ({})) as { error?: string };
              throw new Error(data.error ?? `HTTP ${res.status}`);
            }
          }
        } else {
          const worker = this.workers.find((entry) => entry.id === target);
          if (!worker) throw new Error(tr('PC não encontrado.'));
          const agentName = name.value.trim();
          const res = await fetch(`/api/fx-workers/${encodeURIComponent(worker.id)}/start`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              project: dir, prompt: text, title: text.slice(0, 80), engine: engine.value, mode: mode.value,
              ...(agentName ? { agentName } : {}),
              ...(engine.value === 'codex' || engine.value === 'claude'
                ? (() => {
                    const selection = engine.value === 'claude'
                      ? resolveCodexSelection(claudeModels, claudeModelSelect.value, claudeEffortSelect.value)
                      : resolveCodexSelection(codexModels, codexModelSelect.value, codexEffortSelect.value);
                    return selection ? { modelID: selection.modelID, effort: selection.effort } : {};
                  })()
                : (model ? { modelID: model.id, providerID: model.providerID, paidApproved: isPaid } : {})),
            }),
          });
          const data = (await res.json().catch(() => ({}))) as { taskId?: string; agentName?: string; error?: string };
          if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
        }
        close();
        await this.refresh();
      } catch (error) {
        setText(status, error instanceof Error ? error.message : tr('Não foi possível criar a conversa.'));
        submit.disabled = false;
      }
    });
    this.wizard = h('div', { class: 'ui-hub__wizard-backdrop', on: { click: (event) => { if (event.target === this.wizard) close(); } } },
      h('section', { class: 'ui-hub__wizard' },
        h('header', {}, h('h3', { text: tr('Nova conversa') }), h('button', { class: 'ui-hub__close', type: 'button', text: '×', attrs: { 'aria-label': tr('Fechar') }, on: { click: close } })),
        h('label', { class: 'ui-hub__field' }, h('span', { text: tr('PC') }), pc),
        h('div', { class: 'ui-hub__field' }, h('span', { text: tr('Projeto') }), projectShortcuts, projectSearch, h('div', { class: 'ui-hub__row' }, project, projectBrowse), toggleFolders, searchSubfolders, projectNote),
        h('label', { class: 'ui-hub__field' }, h('span', { text: tr('Motor') }), engine, engineNote),
        modelField,
        codexModelField,
        codexEffortField,
        claudeModelField,
        claudeEffortField,
        h('label', { class: 'ui-hub__field' }, h('span', { text: tr('Modo') }), mode),
        h('label', { class: 'ui-hub__field' }, h('span', { text: tr('Nome do agente') }), name),
        h('label', { class: 'ui-hub__field' }, h('span', { text: tr('Primeira mensagem') }), prompt),
        status,
        h('div', { class: 'ui-hub__wizard-actions' }, h('button', { class: 'ui-hub__ghost', type: 'button', text: tr('Cancelar'), on: { click: close } }), submit)));
    this.el.append(this.wizard);
    syncEngines();
    void fillProjects(presetProject);
  }

  private closeWizard(): void {
    this.wizard?.remove();
    this.wizard = null;
  }
}
import { PROMPT_DOCUMENT_MAX_BYTES } from '../../../shared/prompt-images';
import { conversationVisible, normalizeConversationSearch, type ConversationListView } from './conversation-list-filter';
