// Rotas da API (/api/*). Respostas JSON; rotas desconhecidas -> 404 JSON.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { agentExecutionPrompt } from '../../shared/agent-execution-contract';
import type { AuditKind } from '../audit/journal';
import { CONTROL_SCREENS, isControlScreen } from '../../shared/control-screens';
import { observeHttpAction } from '../audit/http';
import { operationalAlerts } from '../audit/control';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { NAME_MAX, parseAppearanceParts, parseCharacterName, parseSeed } from '../../shared/appearance';
import type { ProjectSize } from '../../shared/projects';
import type { AccessInfo, AgentInfo, ModSummary, OfficeSnapshot, SourceInfo, UpdateStatus } from '../../shared/types';
import type { AccountsService } from '../accounts/service';
import { type CodexHookAuth, handleCodexEvent, verifyHookCall } from '../codex/http';
import { createProofChecker } from '../codex/key';
import { codexThreadLockHeld } from '../codex/local';
import { handleExternalEvent } from '../external/http';
import type { DayStatsService } from '../history/daystats';
import type { MemoryStore, MemoryConversation } from '../memory';
import type { Office } from '../model/office';
import type { CodexLive } from '../sources/codex/live';
import type { ExternalLive } from '../sources/external/source';
import type { SessionLookup } from '../sources/source';
import { isJsonContentType, isLoopbackHost } from './guard';
import { decodeBody } from './body';
import type { RemoteFeature } from './remote';
import { handleSessionsRoute } from './sessions';
import type { Hub } from './sse';
import { handleStatsRoute } from './stats';
import type { TerminalStreams } from './terminal';
import { tr } from '../../shared/i18n';
import { isPromptDocument, parsePromptImages, type PromptImage } from '../../shared/prompt-images';
import { FX_WORKER_CODEX_IMAGES_MIN_VERSION, FX_WORKER_DOCUMENTS_MIN_VERSION } from '../../shared/fx-worker';
import type { SpawnService } from '../spawn/spawn';
import { ATTACHMENT_BODY_MAX, parseAttachment, type AttachmentStore } from '../spawn/attachments';
import type { SpawnFolder } from '../spawn/folders';
import { AUDIO_BODY_MAX, type DictationService } from '../dictation/dictation';
import type { DeliveryIndex } from '../deliveries/deliveries';
import type { FileFetcher } from '../deliveries/fetcher';
import { HOST_WAIT_MS } from '../host-wait';
import type { TailnetStatus } from '../tailnet/status';
import { operationalHealth } from '../health/operations';
import type { OpenCodeModelInfo } from '../sources/opencode/client';
import { curateOpenCodeModels, type OpenCodePolicyModel } from '../../shared/model-policy';
import { modelPriceState, normalizeCodexModels, normalizeOpenCodeModels, realCodexModelId } from '../../shared/model-normalize';
import { selectOpenCodeDelegationModel, type DelegationModelPreference } from '../../shared/opencode-delegation';
import { diagnoseProviderError, isKnownProviderStatus } from '../../shared/provider-errors';
import { workerFailureKindOf, type WorkerManager } from '../workers/manager';
import { errMsg, log } from '../log';
import { ModelCatalogCache } from '../models/catalog-cache';
import type { ShareStore } from '../share/store';
import type { DirectorInbox } from '../directors/inbox';
import { completeCooperation, requestCooperation, validateCooperation, type CooperationDeps } from '../directors/cooperation';
import { directorExecutionKey } from '../../shared/director-cooperation';
import { applyInboxCommand, isServerOwnedInboxCommand, listInbox } from '../directors/inbox-commands';
import type { DirectorStore } from '../directors/store';
import { authorizeDirectorModel, type DirectorCatalogModel } from '../directors/model-authorization';
import { directorTaskMatches } from '../directors/binding';
import type { ProjectDocStore } from '../directors/docs';
import { projectForwardingErrorStatus, type ProjectForwardingClassifier, type ProjectForwardingResolver } from '../projects/integration';
import type { ArchivedSessionStore } from '../archived';
import type { TaskTitleStore } from '../model/task-titles';
import type { AutomationManager } from '../automations/manager';
import type { ReviewedKnowledgeExporter } from '../audit/obsidian-export';

export interface ApiDeps {
  nativeCompletionSound?: boolean;
  audit?: AuditJournal;
  knowledgeExporter?: ReviewedKnowledgeExporter;
  office: Office;
  hub: Hub;
  accounts: AccountsService;
  sources: () => SourceInfo[];
  version: string;
  inDocker: boolean;
  /** Terminal ligado (ServerConfig.terminal: só com bind local). */
  terminal?: boolean;
  /** Streams do terminal; sem eles o recurso fica desligado mesmo com `terminal`. */
  terminals?: TerminalStreams;
  /**
   * Histórico de sessões do terminal (GET /api/sessions/*, http/sessions.ts): o HistorySet de todas as ferramentas
   * (ou um provedor sozinho); mesma trava do terminal.
   */
  sessions?: SessionLookup;
  /** Rotas do timelapse (/api/timeline/*, ver http/timeline.ts); devolve false para o resto. */
  timeline?: (req: IncomingMessage, res: ServerResponse, url: URL) => boolean;
  /**
   * Rotas de /api/permissions (responder pelo escritório, server/permissions/http.ts). Só existem com bind
   * local (ServerConfig.terminal); a trava do Host local é conferida aqui antes de chamá-las. `codexHook` é a guarda
   * das chamadas do hook do Codex, a mesma de POST /api/codex/events (um conjunto só de nonces): só as chamadas do hook
   * do Codex (provider 'codex') conferem com verifyHookCall (codex/http.ts) e recusam 'denied' com 403. As do hook do
   * Claude nunca: no Docker elas também chegam pelo gateway e sem prova, e seguem só a trava de sempre.
   */
  permissions?: (req: IncomingMessage, res: ServerResponse, path: string, codexHook: CodexHookAuth) => void;
  /**
   * Rotas das mensagens pelo escritório (/api/messages, a caixa de entrada do plugin em /api/mod/inbox e a do auxiliar
   * do Codex em /api/codex/bridge/*, server/messages/http.ts). Só existem com ServerConfig.messages (a trava do
   * terminal e FX_MENSAGENS); a trava do Host local é conferida aqui antes de chamá-las.
   */
  messages?: (req: IncomingMessage, res: ServerResponse, path: string) => void;
  /**
   * Terminal interativo e ações nos agentes (/api/pty/*, POST /api/agents/:id/stop|takeover; http/pty.ts).
   * Ausente = desligado (sem FX_PTY=1, Docker, sem node-pty ou sem bind local).
   */
  pty?: (req: IncomingMessage, res: ServerResponse, path: string) => void;
  /**
   * Fonte do Codex ao vivo: recebe os eventos dos hooks do Codex (POST /api/codex/events, server/codex/http.ts). Sem
   * ela a rota responde {ok: false}. Só com Host local e a guarda do hook (verifyHookCall: pelo loopback ou, no Docker,
   * com nonce e prova da chave local do hook); os eventos só observam: não dependem da trava do terminal.
   */
  codexLive?: CodexLive;
  /**
   * Agentes externos (ferramentas sem suporte próprio, ex.: Grok): recebe POST /api/external/events
   * (server/external/http.ts). Ausente (FX_EXTERNAL=0) = a rota responde 404. Mesma trava dos eventos do Codex.
   */
  externalLive?: ExternalLive;
  /**
   * Chave local do hook do Codex (server/codex/key.ts): fora do Docker, ~/.fx-intelligence/codex-hook.key; no Docker, o arquivo
   * que o docker:up monta. Sem ela, nenhuma chamada do hook vinda de fora do loopback é aceita.
   */
  codexHookKey?: Buffer;
  /** Novo agente pelo escritório (/api/spawn e, para o auxiliar do host, /api/host/spawn/*; server/spawn/spawn.ts). */
  spawn?: SpawnService;
  /** Pastas sugeridas no "Novo agente" (GET /api/spawn/folders; spawn/folders.ts): projetos recentes. */
  spawnFolders?: () => Promise<SpawnFolder[]>;
  /** Anexos do "Novo agente" (POST /api/spawn/attachments; spawn/attachments.ts). */
  attachments?: AttachmentStore;
  /** Ditado (/api/dictation e, para o auxiliar do host, /api/host/dictation/*; dictation/dictation.ts). */
  dictation?: DictationService;
  /** Entregas (GET /api/deliveries e os anexos em /api/deliveries/file/:id; deliveries/deliveries.ts). */
  deliveries?: DeliveryIndex;
  /** Quem lê os arquivos das entregas (e, para o auxiliar do host, /api/host/files/*; deliveries/fetcher.ts). */
  files?: FileFetcher;
  /** Renomeia a sala (POST /api/rooms/rename {id, name}; vazio volta ao padrão). Devolve o nome em uso, ou undefined se a sala não existe. */
  renameRoom?: (id: string, name: string) => string | undefined;
  /** Tamanho dos projetos com sala aberta, para a cidade dos projetos (GET /api/projects; projects/sizes.ts). */
  projects?: () => Promise<ProjectSize[]>;
  /** Estatísticas do "Meu dia" (GET /api/stats, http/stats.ts). */
  stats?: DayStatsService;
  /** Verificação de versão nova no GitHub (GET /api/updates, POST /api/updates/check; updates/checker.ts). */
  updates?: {
    status(): UpdateStatus;
    check(opts: { manual?: boolean }): Promise<UpdateStatus>;
  };
  /**
   * Porta remota com login (http/remote.ts): `is` diz se a requisição chegou por ela (já autenticada); `allows`, o que
   * FX_REMOTE_ALLOW libera. Requisição remota nunca vale pelo Host: só pelo que `allows` liberar.
   */
  remote?: { is(req: IncomingMessage): boolean; allows(feature: RemoteFeature): boolean };
  /**
   * Rotas do FX World (/api/world/*, server/world/http.ts). Ausente = FX_WORLD=0: 404 em todas. Só pela porta
   * local com Host local: pela porta do celular, nem com login (403 `local_only`).
   */
  world?: (req: IncomingMessage, res: ServerResponse, url: URL) => void;
  /**
   * Rotas das notificações push (/api/push/*, server/push/routes.ts). Ausente = FX_PUSH=0 ou sem chave VAPID:
   * 404 em todas, e a página não mostra a seção. `allowed` leva a trava desta porta já conferida aqui (nenhum arquivo
   * de server/push/ lê o cabeçalho Host): na porta local, Host loopback; na remota, o login que o gate conferiu —
   * receber avisos é o que a página remota já faz pelo SSE, então não há recurso novo em FX_REMOTE_ALLOW.
   */
  push?: (req: IncomingMessage, res: ServerResponse, url: URL, allowed: boolean) => boolean;
  /** Inventário em tempo real do Tailscale; somente leitura, somente loopback. */
  tailnet?: () => Promise<TailnetStatus>;
  /** FX Worker (painel separado do inventário/Funnel Tailscale). A API só é servida no loopback. */
  workers?: WorkerManager;
  /** Central de automações (Agendador de Tarefas do Notebook e dos Workers): somente leitura. */
  automations?: AutomationManager;
  /** Tenta religar o gateway imediatamente (botão "Tentar novamente" do painel). */
  retryWorkerGateway?: () => Promise<void>;
  /** Pacote assinado por hashes dos scripts permitidos para atualizar o FX Worker. */
  workerUpdate?: () => { version: string; files: Record<string, { content: string; sha256: string }> };
  /** Catálogo e controle do OpenCode configurado; ações limitadas a sessões observadas e ao Host local. */
  opencode?: {
    models(directory: string): Promise<OpenCodeModelInfo[]>;
    providers(directory: string): Promise<string[]>;
    selectModel(sessionID: string, providerID: string, modelID: string): Promise<void>;
    switchAgent(sessionID: string, agent: 'plan' | 'build'): Promise<void>;
    prompt(sessionID: string, text: string, files?: Array<{ uri: string; name?: string; description?: string }>, variant?: string): Promise<void>;
    messages(sessionID: string, limit?: number): Promise<unknown[]>;
    activeIds?(): Promise<string[]>;
    sessionInfo(sessionID: string): Promise<{ cost?: number; model?: { id?: string; providerID?: string }; tokens?: { input?: number; output?: number; cache?: { read?: number; write?: number } } } | undefined>;
    createSession(input: { directory: string; title?: string; agent?: 'plan' | 'build'; model?: { id: string; providerID: string }; metadata?: Record<string, unknown> }): Promise<{ id: string } | undefined>;
    deleteSession(sessionID: string): Promise<void>;
    archiveSession(sessionID: string): Promise<void>;
    interruptSession(sessionID: string): Promise<boolean>;
  };
  /** Abre uma janela do Codex no notebook central, na pasta do projeto. */
  openCodex?: (directory: string, options?: { model?: string; effort?: string }) => { ok: boolean; error?: string };
  /** Executor local de Codex (catálogo e um turno no mesmo thread). */
  codexLocal?: {
    models(): Promise<Array<{ id: string; name: string; defaultEffort?: string; efforts: string[] }>>;
    prompt(input: { threadId?: string; directory: string; prompt: string; model?: string; effort?: string; mode?: 'plan' | 'build'; files?: PromptImage[] }): Promise<{ answer: string; threadId?: string }>;
  };
  /** Executor local de Claude Code (catálogo de aliases e um turno com sessão persistida). */
  claudeLocal?: {
    models(): Promise<Array<{ id: string; name: string; defaultEffort?: string; efforts: string[] }>>;
    prompt(input: { threadId?: string; directory: string; prompt: string; model?: string; effort?: string; mode?: 'plan' | 'build'; files?: PromptImage[] }): Promise<{ answer: string; threadId?: string }>;
  };
  /** Memória local por projeto (master). */
  memory?: MemoryStore;
  /** Pasta compartilhada FX Share (SMB no SRV): entregas de arquivos entre PCs. */
  share?: ShareStore;
  /** Diretoria: um diretor por computador, com thread e delegações persistidas. */
  directors?: DirectorStore;
  /** Comandos de delegação executados pelo servidor (o cliente só pede, nunca despacha/acompanha). */
  dispatchDirectorDelegation?: (directorId: string, delegationId: string) => Promise<{ ok: boolean; error?: string }>;
  cancelDirectorDelegation?: (directorId: string, delegationId: string) => Promise<{ ok: boolean; error?: string; warning?: string }>;
  /** Agentes fixos: identidade estável com renovação manual de contexto. */
  fixedAgents?: {
    list(): Promise<import('../fixed-agents').FixedAgentView[]>;
    settings(): import('../fixed-agents').FixedAgentSettings;
    setAutoFix(enabled: boolean): { ok: true; settings: import('../fixed-agents').FixedAgentSettings };
    create(raw: unknown): Promise<{ ok: true; agent: import('../fixed-agents').FixedAgentView } | { ok: false; error: string; status: number }>;
    renew(id: string): Promise<{ ok: true; agent: import('../fixed-agents').FixedAgentView } | { ok: false; error: string; status: number }>;
    remove(id: string): { ok: true } | { ok: false; error: string; status: number };
  };
  directAwareness?: import('../directors/direct-awareness').DirectAwareness;
  directorInbox?: DirectorInbox;
  directorCooperation?: CooperationDeps;
  /** Documentação estruturada (brief) por projeto. */
  projectDocs?: ProjectDocStore;
  /** Sessões arquivadas no OpenCode (para o cache local não trazê-las de volta). */
  archivedSessions?: ArchivedSessionStore;
  /** Títulos personalizados de tarefas de agentes locais. */
  taskTitles?: TaskTitleStore;
  /** Rotas do conhecimento Obsidian (/api/knowledge/*, server/knowledge/http.ts): somente leitura e somente local. */
  knowledge?: (req: IncomingMessage, res: ServerResponse, url: URL) => void;
  /** Rotas dos especialistas sob demanda (/api/specialists/*, server/specialists/http.ts): somente local. */
  specialists?: (req: IncomingMessage, res: ServerResponse, url: URL) => void;
  /** Rotas da Sala de Reunião (/api/meetings/*, server/meetings/http.ts): somente local. */
  meetings?: (req: IncomingMessage, res: ServerResponse, url: URL) => void;
  /** Rotas do Cadastro Central de Projetos (/api/project-catalog/*, server/projects/catalog-http.ts): somente local. */
  projectCatalog?: (req: IncomingMessage, res: ServerResponse, url: URL) => void;
  /** Resolução projectId -> diretor/computador/local autorizado. */
  resolveProjectForwarding?: ProjectForwardingResolver;
  classifyProjectForwarding?: ProjectForwardingClassifier;
  /** Rotas locais /api/project-integration/* (status e pré-visualização). */
  projectIntegration?: (req: IncomingMessage, res: ServerResponse, url: URL) => void;
}

/** GET /api/agents/:id/terminal (ids nunca contêm '/'). */
const TERMINAL_ROUTE = /^\/api\/agents\/([^/]+)\/terminal$/;
/** POST /api/agents/:id/stop|takeover (terminal interativo). */
const AGENT_ACTION_ROUTE = /^\/api\/agents\/[^/]+\/(stop|takeover)$/;

/** PUT|DELETE /api/agents/:id/character: personagem do projeto (ver Office.setCharacter). */
const CHARACTER_ROUTE = /^\/api\/agents\/([^/]+)\/character$/;
/** PUT /api/agents/:id/title: título personalizado da tarefa do agente local. */
const AGENT_TITLE_ROUTE = /^\/api\/agents\/([^/]+)\/title$/;
const OPENCODE_ACTION_ROUTE = /^\/api\/opencode\/sessions\/([^/]+)\/(model|agent|prompt|interrupt)$/;
const NOT_EDITABLE = tr('agente não encontrado: só o agente principal de uma sessão aberta tem personagem editável');

/** Conexão vinda do próprio computador (127.x, ::1 ou ::ffff:127.x). */
function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  const a = addr.replace(/^::ffff:/i, '');
  return a === '::1' || /^127\./.test(a);
}

/** Rotas das mensagens pelo escritório (server/messages/http.ts); /api/mod/summary fica de fora (sem trava). */
/**
 * Rotas dos hooks, dos plugins e do auxiliar do host: registrar e esperar pedidos de permissão, buscar as mensagens de
 * uma sessão, as rodadas do auxiliar. Só valem pela porta local; pela remota, nem com login (o celular aprova e manda
 * mensagens pelas rotas da página).
 */
function isLocalOnlyPath(path: string): boolean {
  return (
    path === '/api/permissions' ||
    /^\/api\/permissions\/[^/]+\/wait$/.test(path) ||
    path === '/api/mod/inbox' ||
    path === '/api/mod/inbox/ack' ||
    path.startsWith('/api/codex/') ||
    path.startsWith('/api/external/') ||
    path.startsWith('/api/host/')
  );
}

function isMessagesPath(path: string): boolean {
  return (
    path === '/api/messages' ||
    path.startsWith('/api/messages/') ||
    path === '/api/mod/inbox' ||
    path === '/api/mod/inbox/ack' ||
    path === '/api/codex/bridge/poll' ||
    path === '/api/codex/bridge/ack'
  );
}

const MAX_BODY = 256 * 1024;
/** Imagens coladas/arrastadas chegam como data URL no corpo JSON. */
const MAX_ATTACH_BODY = 8 * 1024 * 1024;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Resposta de erro do OpenCode com diagnóstico claro por status (401/402/403/404/429/503). */
function sendOpenCodeFailure(res: ServerResponse, err: unknown, fallbackMessage: string): void {
  const rawStatus = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : undefined;
  const diagnosis = diagnoseProviderError({ status: rawStatus, ...(err instanceof Error && err.message ? { message: err.message } : {}) }, fallbackMessage);
  const status = isKnownProviderStatus(rawStatus) ? rawStatus : 502;
  sendJson(res, status, { error: diagnosis.text, providerError: diagnosis });
}

function priceStateOfModel(model: OpenCodeModelInfo): ReturnType<typeof modelPriceState> {
  const free = (model as { free?: unknown }).free;
  return modelPriceState({ cost: model.cost, ...(typeof free === 'boolean' ? { free } : {}) });
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    // A API só é lida pela própria página: nada de leitura "no-cors" por outras origens.
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  res.end(data);
}

/** Resposta JSON com ETag fraco: pollings repetidos recebem 304 sem baixar/parsear o corpo de novo. */
function sendJsonEtag(req: IncomingMessage, res: ServerResponse, body: unknown): void {
  const data = JSON.stringify(body);
  const etag = `W/"${createHash('sha256').update(data).digest('base64url').slice(0, 24)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ETag: etag,
  });
  res.end(data);
}

/**
 * Anexo de entrega. Páginas e SVG vêm numa sandbox sem scripts (CSP), para não rodarem com o login do escritório;
 * PDF e imagens podem abrir dentro do modal (mesma origem).
 */
function sendFile(res: ServerResponse, data: Buffer, type: string, name: string): void {
  const active = /^text\/html|^image\/svg/.test(type);
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': data.length,
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
    ...(active ? { 'Content-Security-Policy': "sandbox; default-src 'none'; img-src data: blob: 'self'; style-src 'unsafe-inline'; media-src 'self'" } : {}),
  });
  res.end(data);
}

/** Lê o corpo JSON. Exige `Content-Type: application/json` (barreira contra CSRF; ver http/guard.ts). */
export function readJson(req: IncomingMessage, max = MAX_BODY): Promise<unknown> {
  if (!isJsonContentType(req.headers['content-type'])) {
    req.resume();
    return Promise.reject(new HttpError(415, tr('envie o corpo como JSON (Content-Type: application/json)')));
  }
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      // Grande demais: continua drenando (sem guardar) para conseguir responder 413.
      if (size > max) return void fail(new HttpError(413, tr('corpo grande demais')));
      chunks.push(c);
    });
    req.on('end', () => {
      if (size > max) return;
      const raw = decodeBody(Buffer.concat(chunks), req.headers['content-type']);
      if (!raw.trim()) return ok({});
      try {
        ok(JSON.parse(raw));
      } catch {
        fail(new HttpError(400, tr('JSON inválido')));
      }
    });
    req.on('error', fail);
  });
}

const RELAY_WAIT_MS = 120_000;
/** Turno local do OpenCode pode levar vários minutos (passos de ferramenta em modelo gratuito). */
const LOCAL_OPENCODE_WAIT_MS = 15 * 60_000;

function relaySleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function relayAnswer(raw: string): string {
  try { return Buffer.from(raw, 'base64').toString('utf8').trim(); } catch { return raw; }
}

/** Espera a próxima resposta da tarefa remota (evento `answer` gravado pelo Worker). */
async function waitRemoteReply(workers: { task: (id: string) => { state: string; error?: string; events: Array<{ kind: string; text: string; at: number }> } | undefined }, taskId: string, startedAt: number): Promise<string> {
  while (Date.now() - startedAt < RELAY_WAIT_MS) {
    const task = workers.task(taskId);
    if (!task) return '';
    const answer = [...task.events].reverse().find((event) => event.kind === 'answer' && event.at >= startedAt);
    if (answer?.text) return relayAnswer(answer.text);
    if (task.state === 'failed') throw new Error(task.error || 'A tarefa do diretor falhou.');
    await relaySleep(700);
  }
  return '';
}

/**
 * Espera a resposta FINAL do turno numa sessão local do OpenCode.
 * O turno gera várias mensagens de assistente (cada passo conclui com texto curto antes das ferramentas);
 * por isso só devolve quando já há texto novo E a sessão não está mais ativa por 3 leituras seguidas.
 */
async function waitLocalReply(
  opencode: { messages: (id: string, limit: number) => Promise<unknown>; activeIds?: () => Promise<string[]> },
  sessionID: string,
  startedAt: number,
  requireCompleted = false,
  timeoutMs = LOCAL_OPENCODE_WAIT_MS,
): Promise<string> {
  let quiet = 0;
  let lastText = '';
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const rows = (await opencode.messages(sessionID, 30)) as Array<{ type?: string; time?: { created?: number; completed?: number }; content?: Array<{ type?: string; text?: string }> }>;
      // Só mensagens do assistente produzidas depois do envio; a mais recente do turno é a resposta final.
      const fresh = rows
        .filter((row) => row.type === 'assistant' && (!requireCompleted || typeof row.time?.completed === 'number') && (row.time?.created ?? row.time?.completed ?? 0) >= startedAt)
        .map((row) => ({
          at: row.time?.completed ?? row.time?.created ?? 0,
          text: (row.content ?? []).flatMap((part) => (part.type === 'text' && part.text ? [part.text] : [])).join('\n').trim(),
        }))
        .filter((row) => row.text)
        .sort((a, b) => a.at - b.at);
      const text = fresh.at(-1)?.text ?? '';
      if (text) lastText = text;
      if (lastText) {
        if (!requireCompleted || !opencode.activeIds) return lastText;
        const active = await opencode.activeIds().then((ids) => ids.includes(sessionID)).catch(() => false);
        if (!active) {
          if (++quiet >= 3) return lastText;
        } else {
          quiet = 0;
        }
      }
    } catch { /* volta a tentar */ }
    await relaySleep(700);
  }
  return '';
}

/** Resumo da verificação de versão nova para o /api/health. */
function updatesSummary(s: UpdateStatus | undefined): { state: UpdateStatus['state']; latest?: string; available: boolean } {
  return s ? { state: s.state, latest: s.latest, available: s.available } : { state: 'off', available: false };
}

/** Subagentes aninhados mais fundo que isto não existem na prática; o limite só evita laço num parentId torto. */
const MAX_PARENT_HOPS = 16;

/**
 * Resumo para o mod do Claude Code (GET /api/mod/summary, ver ModSummary). `isReal` diz quem é agente de
 * verdade: os do demo vivem só no snapshot (não no Office), então `office.has(id)` os separa sem depender
 * do prefixo "demo:". A própria sessão sai quando vem `session` (e, se vier, `account` também precisa
 * bater): o principal tem o sessionId atual da sessão (troca no /clear) e os subagentes guardam o da
 * sessão que os disparou; por garantia, um subagente também sai quando algum ancestral (parentId) é dela.
 */
export function modSummary(
  snap: OfficeSnapshot,
  isReal: (id: string) => boolean,
  version: string,
  own: { account?: string; session?: string } = {},
): ModSummary {
  const byId = new Map(snap.agents.map((a) => [a.id, a]));
  const rooms = new Map(snap.rooms.map((r) => [r.id, r.name]));
  const isOwn = (a: AgentInfo): boolean => {
    if (!own.session || (own.account && a.account !== own.account)) return false;
    let cur: AgentInfo | undefined = a;
    for (let hops = 0; cur && hops <= MAX_PARENT_HOPS; hops++) {
      if (cur.sessionId === own.session) return true;
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return false;
  };
  const present = snap.agents.filter((a) => isReal(a.id) && a.status !== 'offline' && a.status !== 'done' && !isOwn(a));
  const waiting = present
    .filter((a) => a.status === 'waiting')
    .sort((a, b) => a.statusSince - b.statusSince || a.id.localeCompare(b.id))
    .map((a) => ({
      id: a.id,
      name: a.name,
      room: rooms.get(a.roomId) ?? a.roomId,
      account: a.account,
      waitingFor: a.waitingFor ?? tr('responder no terminal'),
      since: a.statusSince,
      answerable: !!a.permission,
    }));
  return { version, agents: present.length, working: present.filter((a) => a.status === 'working').length, waiting };
}

/** Devolve um handler que trata /api/* e responde false para o resto. */
export function createApiHandler(deps: ApiDeps): (req: IncomingMessage, res: ServerResponse, url: URL) => boolean {
  const { office, hub, accounts } = deps;
  const localTurn = (reference: string, actor: string, project?: string, direct = true, request?: string) => {
    const trace = randomUUID();
    const directorId = direct && project ? deps.directAwareness?.owner('local', project) : undefined;
    if (directorId && project) deps.directAwareness?.notice({ directorId, trace, project, agent: actor,
      phase: 'requested', text: request });
    const record = (kind: AuditKind, detail?: string) => deps.audit?.record({ area: 'worker', kind, reference, trace,
      actor, project, ...(kind === 'refused' || kind === 'failed' ? { reason: detail } : { summary: detail }) });
    record('requested');
    record('forwarded');
    return (kind: AuditKind, detail?: string) => {
      record(kind, detail);
      if (directorId && project && (kind === 'reported' || kind === 'failed' || kind === 'refused'))
        deps.directAwareness?.notice({ directorId, trace, project, agent: actor,
          phase: kind === 'reported' ? 'delivered' : 'failed', text: detail });
    };
  };
  const terminals = deps.terminal ? deps.terminals : undefined;
  const codexHook: CodexHookAuth = { key: deps.codexHookKey, check: createProofChecker(deps.codexHookKey), inDocker: deps.inDocker };

  const isRemote = (req: IncomingMessage): boolean => !!deps.remote?.is(req);
  /**
   * A trava "pelo próprio computador": na porta local, o Host precisa ser loopback (como antes); na porta remota, só o
   * que FX_REMOTE_ALLOW liberar (`feature` ausente = nunca pela porta remota).
   */
  const trusted = (req: IncomingMessage, feature?: RemoteFeature): boolean =>
    isRemote(req) ? !!feature && !!deps.remote?.allows(feature) : isLoopbackHost(req.headers.host);
  const denied = (req: IncomingMessage, localMessage: string): string =>
    isRemote(req) ? tr('não liberado no acesso remoto (veja FX_REMOTE_ALLOW)') : localMessage;

  // Catálogo do OpenCode local: cache curto evita repetir a consulta lenta a cada troca/retentativa de modelo.
  // Se o OpenCode/OpenRouter demorar ou falhar, um catálogo recente ainda permite escolher alternativas gratuitas.
  const openCodeCatalog = new ModelCatalogCache<ReturnType<typeof normalizeOpenCodeModels>>({
    ttlMs: 60_000,
    staleMs: 10 * 60_000,
    slowMs: 2_000,
    accept: (models) => models.length > 0,
    onSlow: ({ elapsedMs, value }) => log.warn(`Catálogo OpenCode lento: ${elapsedMs} ms (${value.length} modelos).`),
    onFallback: ({ ageMs, error }) => log.warn(`Catálogo OpenCode indisponível (${errMsg(error)}); usando cache de ${Math.round(ageMs / 1000)}s.`),
  });
  const loadOpenCodeCatalog = async (directory: string): Promise<ReturnType<typeof normalizeOpenCodeModels>> => {
    const result = await openCodeCatalog.get(directory.trim().toLowerCase(), async () => {
      const raw = await deps.opencode!.models(directory);
      return normalizeOpenCodeModels(curateOpenCodeModels(raw));
    });
    return result.value;
  };

  const directorCatalog = async (pc: string, directory: string): Promise<readonly DirectorCatalogModel[]> => {
    if (pc === 'local') return deps.opencode ? await loadOpenCodeCatalog(directory) : [];
    const worker = deps.workers?.list().find((item) => item.id === pc);
    if (!worker || worker.status !== 'online' || !worker.modelsAt || Date.now() - worker.modelsAt > 300_000) return [];
    return worker.models ?? [];
  };
  const authorizeExistingDirector = async (director: NonNullable<ReturnType<DirectorStore['get']>>) =>
    authorizeDirectorModel({}, director as unknown as Record<string, unknown>, directorCatalog);

  const methodNotAllowed = (res: ServerResponse, allow: string) => {
    res.setHeader('Allow', allow);
    sendJson(res, 405, { error: tr('método não permitido') });
  };

  const handleDemo = async (req: IncomingMessage, res: ServerResponse) => {
    const body = (await readJson(req)) as { enabled?: unknown };
    if (typeof body?.enabled !== 'boolean') throw new HttpError(400, tr('esperado {enabled: boolean}'));
    office.setDemo(body.enabled);
    sendJson(res, 200, { ok: true, demo: office.isDemo() });
  };

  const handleCharacter = async (req: IncomingMessage, res: ServerResponse, id: string, method: string) => {
    if (method === 'DELETE') {
      req.resume();
      if (office.resetCharacter(id) === 'not-found') return sendJson(res, 404, { error: NOT_EDITABLE });
      return sendJson(res, 200, { ok: true });
    }
    const body = (await readJson(req)) as { name?: unknown; seed?: unknown; parts?: unknown } | null;
    const name = parseCharacterName(body?.name);
    const seed = parseSeed(body?.seed);
    const parts = parseAppearanceParts(body?.parts);
    if (!name || seed === null || !parts) {
      throw new HttpError(400, tr('esperado {name: texto de 1 a {0} caracteres, seed: inteiro de 0 a 4294967295, parts: peças da aparência}', [NAME_MAX]));
    }
    const r = office.setCharacter(id, { name, seed, parts });
    if (r.result === 'not-found') return sendJson(res, 404, { error: NOT_EDITABLE });
    if (r.result === 'conflict') return sendJson(res, 409, { error: r.message });
    sendJson(res, 200, { ok: true });
  };

  /**
   * Rodada do auxiliar do host: com `?wait=1`, a resposta espera trabalho (até HOST_WAIT_MS). Devolve undefined se a
   * conexão caiu enquanto esperava (nada sai da fila).
   */
  const hostWait = async <T>(res: ServerResponse, url: URL, poll: (ms: number, signal: AbortSignal) => Promise<T[]>): Promise<T[] | undefined> => {
    const ac = new AbortController();
    const abort = () => ac.abort();
    res.once('close', abort);
    try {
      const list = await poll(url.searchParams.get('wait') === '1' ? HOST_WAIT_MS : 0, ac.signal);
      return ac.signal.aborted ? undefined : list;
    } finally {
      res.off('close', abort);
    }
  };

  const fail = (res: ServerResponse, err: unknown) => {
    if (res.headersSent) return void res.destroy();
    const failureKind = workerFailureKindOf((err as { failureKind?: unknown } | undefined)?.failureKind);
    const extra = failureKind ? { failureKind } : {};
    if (err instanceof HttpError) sendJson(res, err.status, { error: err.message, ...extra });
    else sendJson(res, 500, { error: tr('erro interno'), ...extra });
  };

  return (req, res, url) => {
    const path = url.pathname;
    if (path !== '/api' && !path.startsWith('/api/')) return false;
    const method = req.method ?? 'GET';
    const isRead = method === 'GET' || method === 'HEAD';
    if (deps.audit && !isRemote(req) && isLoopbackHost(req.headers.host)) {
      observeHttpAction(req, res, path, deps.audit.record);
    }

    if (isRemote(req) && isLocalOnlyPath(path)) {
      req.resume();
      sendJson(res, 403, { error: tr('rota só do próprio computador (hooks, plugins e o auxiliar do host)') });
      return true;
    }
    if (path === '/api/world' || path.startsWith('/api/world/')) {
      // A conta do FX World age em seu nome: só o próprio computador, como o terminal. O Host local sozinho não
      // basta (o Tailscale chega pelo loopback e o Host se imita): a porta remota nunca passa, nem com login.
      if (!deps.world) {
        req.resume();
        sendJson(res, 404, { error: tr('rota desconhecida') });
      } else if (isRemote(req) || !isLoopbackHost(req.headers.host)) {
        req.resume();
        sendJson(res, 403, { error: { code: 'local_only', message: tr('o FX World só é usado pelo próprio computador (http://localhost)') } });
      } else deps.world(req, res, url);
      return true;
    }
    if (path === '/api/push' || path.startsWith('/api/push/')) {
      if (!deps.push) {
        req.resume();
        sendJson(res, 404, { error: tr('rota desconhecida') });
        return true;
      }
      return deps.push(req, res, url, isRemote(req) || isLoopbackHost(req.headers.host));
    }
    if (path === '/api/stream') {
      if (method !== 'GET') methodNotAllowed(res, 'GET');
      else hub.attach(req, res);
      return true;
    }
    if (path === '/api/snapshot') {
      if (!isRead) methodNotAllowed(res, 'GET');
      else sendJson(res, 200, hub.current());
      return true;
    }
    if (path === '/api/knowledge' || path.startsWith('/api/knowledge/')) {
      if (!deps.knowledge) {
        req.resume();
        sendJson(res, 404, { error: tr('rota desconhecida') });
      } else if (!trusted(req) || isRemote(req)) {
        req.resume();
        sendJson(res, 403, { error: tr('conhecimento só é acessível neste computador') });
      } else deps.knowledge(req, res, url);
      return true;
    }
    if (path === '/api/specialists' || path.startsWith('/api/specialists/')) {
      if (!deps.specialists) {
        req.resume();
        sendJson(res, 404, { error: tr('rota desconhecida') });
      } else if (!trusted(req) || isRemote(req)) {
        req.resume();
        sendJson(res, 403, { error: tr('Especialistas só são acessíveis neste computador') });
      } else deps.specialists(req, res, url);
      return true;
    }
    if (path === '/api/meetings' || path.startsWith('/api/meetings/')) {
      if (!deps.meetings) {
        req.resume();
        sendJson(res, 404, { error: tr('rota desconhecida') });
      } else if (!trusted(req) || isRemote(req)) {
        req.resume();
        sendJson(res, 403, { error: tr('Sala de Reunião só é acessível neste computador') });
      } else deps.meetings(req, res, url);
      return true;
    }
    if (path === '/api/project-catalog' || path.startsWith('/api/project-catalog/')) {
      if (!deps.projectCatalog) {
        req.resume();
        sendJson(res, 404, { error: tr('rota desconhecida') });
      } else if (!trusted(req) || isRemote(req)) {
        req.resume();
        sendJson(res, 403, { error: tr('Catálogo de projetos só é acessível neste computador') });
      } else deps.projectCatalog(req, res, url);
      return true;
    }
    if (path === '/api/project-integration' || path.startsWith('/api/project-integration/')) {
      if (!deps.projectIntegration) {
        req.resume();
        sendJson(res, 404, { error: tr('rota desconhecida') });
      } else if (!trusted(req) || isRemote(req)) {
        req.resume();
        sendJson(res, 403, { error: tr('Integração de projetos só é acessível neste computador') });
      } else deps.projectIntegration(req, res, url);
      return true;
    }
    if (path === '/api/audit' || path.startsWith('/api/audit/')) {
      if (!trusted(req) || isRemote(req)) { req.resume(); sendJson(res, 403, { error: 'Acesso local necessário.' }); return true; }
      const audit = deps.audit;
      if (!audit) { req.resume(); sendJson(res, 503, { error: 'Auditoria indisponível.' }); return true; }
      if (path === '/api/audit/screen' && method === 'POST') {
        readJson(req).then(raw => {
          const body = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
          if (!isControlScreen(body.screen) || (body.phase !== 'opened' && body.phase !== 'closed')
            || typeof body.session !== 'string' || !/^[a-f0-9-]{32,36}$/i.test(body.session)) {
            sendJson(res, 400, { ok: false }); return;
          }
          const trace = 'screen:' + body.screen + ':' + body.session;
          if (!audit.query().some(event => event.area === 'ui' && event.trace === trace && event.kind === body.phase)) {
            const before = audit.status().writeFailures;
            audit.record({ area: 'ui', kind: body.phase, reference: trace, trace, actor: body.screen, target: 'browser' });
            if (audit.status().writeFailures !== before) { sendJson(res, 503, { ok: false }); return; }
          }
          sendJson(res, 200, { ok: true });
        }).catch(error => fail(res, error));
        return true;
      }
      if (path === '/api/audit/open' && method === 'POST') {
        readJson(req).then(raw => {
          const body = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
          const key = typeof body.key === 'string' ? body.key.slice(0, 300) : '';
          const director = key.startsWith('director:') ? deps.directors?.get(key.slice(9)) : undefined;
          const agent = key.startsWith('local:') ? office.get(key.slice(6)) : undefined;
          const parts = key.split(':');
          const task = parts.length === 3 && parts[0] === 'fx' ? deps.workers?.task(parts[2]) : undefined;
          if (!director && !agent && (!task || task.workerId !== parts[1])) { sendJson(res, 404, { ok: false }); return; }
          audit.record({ area: director ? 'director' : 'worker', kind: 'opened', reference: key,
            trace: key, actor: director?.name ?? agent?.name ?? task?.agentName,
            project: task?.project ?? (agent ? office.roomPath(agent.roomId) : undefined), target: director?.pcName ?? task?.workerId });
          sendJson(res, 200, { ok: true });
        }).catch(error => fail(res, error));
        return true;
      }
      if (path === '/api/audit/export' && method === 'POST') {
        readJson(req).then(raw => {
          const body = raw as Record<string, unknown>;
          const event = typeof body.id === 'string' ? audit.verifiedResult(body.id) : undefined;
          if (!event || !deps.knowledgeExporter?.available()) { sendJson(res, 409, { ok: false }); return; }
          const result = deps.knowledgeExporter.save(event);
          if (result === 'saved') audit.record({ area: event.area, kind: 'exported', reference: event.id,
            project: event.project, actor: event.actor, summary: event.summary });
          sendJson(res, result === 'saved' || result === 'exists' ? 200 : 409, { ok: result !== 'unavailable', result });
        }).catch(error => fail(res, error));
        return true;
      }
      if (path === '/api/audit/export-status' && isRead) {
        sendJson(res, 200, { available: deps.knowledgeExporter?.available() === true });
        return true;
      }
      if (path === '/api/audit/review' && method === 'POST') {
        readJson(req).then(raw => {
          const body = raw as Record<string, unknown>;
          const ok = typeof body.id === 'string' && typeof body.accepted === 'boolean' &&
            typeof body.actor === 'string' && typeof body.evidence === 'string' &&
            audit.review(body.id, body.accepted, body.actor, body.evidence, typeof body.summary === 'string' ? body.summary : undefined);
          sendJson(res, ok ? 200 : 400, { ok });
        }).catch(error => fail(res, error));
        return true;
      }
      if (!isRead) { methodNotAllowed(res, 'GET'); return true; }
      const project = (url.searchParams.get('project') ?? '').trim().slice(0, 500);
      const trace = (url.searchParams.get('trace') ?? '').trim().slice(0, 160);
      if (path === '/api/audit/control') {
        sendJson(res, 200, { items: operationalAlerts(audit.query(project || undefined)), ...audit.status() });
        return true;
      }
      if (path === '/api/audit/coverage') {
        const date = audit.today();
        const rows = audit.query(undefined, date);
        sendJson(res, 200, { date, ...audit.status(), screens: CONTROL_SCREENS.map(screen => {
          const events = rows.filter(event => event.area === 'ui' && event.actor === screen);
          return { screen, opened: events.filter(event => event.kind === 'opened').length,
            closed: events.filter(event => event.kind === 'closed').length, lastSeen: events[0]?.at ?? null };
        }), officeObservations: rows.filter(event => event.kind === 'observed').length });
        return true;
      }
      if (path === '/api/audit' && trace) {
        sendJson(res, 200, { ...audit.status(), ...audit.trace(trace) });
        return true;
      }
      const date = url.searchParams.get('date') || audit.today();
      if (!/^\d{4}-\d\d-\d\d$/.test(date)) { sendJson(res, 400, { error: 'Data inválida.' }); return true; }
      if (path === '/api/audit/daily') sendJson(res, 200, audit.daily(date, project || undefined));
      else if (path === '/api/audit/knowledge') sendJson(res, 200, { items: project ? audit.knowledge(project) : [] });
      else if (path === '/api/audit') {
        const rows = audit.query(project || undefined, date);
        const items = url.searchParams.get('scope') === 'process'
          ? rows.filter(event => event.area !== 'ui' && event.area !== 'http' && event.kind !== 'observed') : rows;
        sendJson(res, 200, { ...audit.status(), items: items.slice(0, 200) });
      }
      else sendJson(res, 404, { error: 'Rota desconhecida.' });
      return true;
    }
    if (path === '/api/operations-health') {
      if (!trusted(req) || isRemote(req)) sendJson(res, 403, { error: 'Acesso local necessário.' });
      else if (!isRead) methodNotAllowed(res, 'GET');
      else sendJson(res, 200, operationalHealth({
        now: Date.now(),
        workers: deps.workers?.list(),
        directors: deps.directors?.list(),
        gatewayAvailable: deps.workers?.gatewayStatus().available,
        features: { directors: !!deps.directors, automations: !!deps.automations, knowledge: !!deps.knowledge, specialists: !!deps.specialists, meetings: !!deps.meetings },
      }));
      return true;
    }
    if (path === '/api/health') {
      if (!isRead) methodNotAllowed(res, 'GET');
      else {
        const remote = isRemote(req);
        sendJson(res, 200, {
          ok: true,
          nativeCompletionSound: !remote && !!deps.nativeCompletionSound,
          version: deps.version,
          demo: office.isDemo(),
          docker: deps.inDocker,
          remote,
          terminal: !!terminals && (!remote || trusted(req, 'terminal')),
          permissions: !!deps.permissions && (!remote || trusted(req, 'permissions')),
          // O terminal interativo (pty) nunca vale pela porta remota.
          pty: !!deps.pty && !remote,
          messages: !!deps.messages && (!remote || trusted(req, 'messages')),
          codexEvents: !!deps.codexLive,
          externalEvents: !!deps.externalLive,
          features: { opencodeCost: !!deps.opencode, share: !!deps.share, directors: !!deps.directors, automations: !!deps.automations },
          updates: updatesSummary(deps.updates?.status()),
          sources: deps.sources(),
          accounts: accounts.allEntries().map((a) =>
            a.provider === 'claude'
              ? { id: a.id, usageStatus: accounts.usageView(a.id).status }
              : { id: a.id, provider: a.provider, usageStatus: accounts.usageView(a.id).status },
          ),
        });
      }
      return true;
    }
    if (path === '/api/tailnet') {
      if (!isRead) methodNotAllowed(res, 'GET');
      else if (isRemote(req) || !isLoopbackHost(req.headers.host)) sendJson(res, 403, { error: tr('computadores Tailscale só podem ser consultados neste computador') });
      else if (!deps.tailnet) sendJson(res, 200, { available: false, state: 'unavailable', peers: [], checkedAt: Date.now(), message: tr('integração Tailscale indisponível') });
      else deps.tailnet().then((status) => sendJson(res, 200, status), (err) => fail(res, err));
      return true;
    }
      // Relay entre agentes: entrega a mensagem a outro agente e devolve a resposta.
      if (path === '/api/relay') {
        if (method !== 'POST') { methodNotAllowed(res, 'POST'); return true; }
        // Ação que inicia turno em agente/Worker: nunca pela porta remota, nem com login.
        if (!trusted(req) || isRemote(req)) {
          req.resume();
          sendJson(res, 403, { error: tr('relay entre agentes só funciona neste computador') });
          return true;
        }
        readJson(req, MAX_ATTACH_BODY).then(async (raw) => {
          const body = raw as { workerId?: unknown; taskId?: unknown; sessionId?: unknown; text?: unknown; variant?: unknown; files?: unknown };
          const files = parsePromptImages(body.files);
          if (!files) return sendJson(res, 400, { error: tr('Imagem ignorada: muito grande ou formato não suportado.') });
          const text = typeof body.text === 'string' ? body.text.trim() : '';
          if (!text) return sendJson(res, 400, { error: 'Mensagem vazia.' });
          if (text.length > 20_000) return sendJson(res, 400, { error: 'Mensagem grande demais.' });
          const startedAt = Date.now();
          // Agente local (OpenCode deste computador).
          if (typeof body.sessionId === 'string' && body.sessionId) {
            if (!deps.opencode) return sendJson(res, 503, { error: 'OpenCode indisponível neste computador.' });
            const director = deps.directors?.list().find((item) => item.ref.kind === 'local-opencode' && item.ref.sessionId === body.sessionId);
            const localAgent = office.get('opencode:' + body.sessionId);
            const activeAgent = !!localAgent && localAgent.provider === 'opencode' && localAgent.kind === 'main'
              && localAgent.status !== 'offline' && localAgent.status !== 'done';
            if (!director && !activeAgent) {
              return sendJson(res, 404, { error: tr('selecione uma sessão principal OpenCode ativa') });
            }
            if (director) {
              const auth = await authorizeExistingDirector(director);
              if (!auth.ok) return sendJson(res, auth.status, { error: auth.error });
              await deps.opencode.selectModel(body.sessionId, director.providerID!, director.modelID);
              await deps.opencode.switchAgent(body.sessionId, director.mode === 'build' ? 'build' : 'plan');
            }
            const variant = typeof body.variant === 'string' && body.variant.trim() && body.variant.length <= 80 ? body.variant.trim() : undefined;
            const turn = localTurn(body.sessionId, director?.name ?? localAgent?.name ?? 'OpenCode',
              localAgent ? office.roomPath(localAgent.roomId) : undefined, !director, text);
            try { await deps.opencode.prompt(body.sessionId, text, files.length ? files : undefined, variant); }
            catch (error) { turn('refused', error instanceof Error ? error.message : String(error)); throw error; }
            turn('accepted');
            const reply = await waitLocalReply(deps.opencode, body.sessionId, startedAt, true);
            if (reply) turn('reported', reply); else turn('failed', 'Tempo de espera pela resposta esgotado.');
            return sendJson(res, 200, { ok: true, reply });
          }
          // Agente remoto (Worker de outro PC).
          if (typeof body.workerId === 'string' && typeof body.taskId === 'string') {
            const workers = deps.workers;
            if (!workers) return sendJson(res, 503, { error: 'Gateway dos Workers indisponível.' });
            const task = workers.task(body.taskId);
            if (!task || task.workerId !== body.workerId || task.archived) return sendJson(res, 404, { error: 'Tarefa não encontrada.' });
            if (files.some(file => isPromptDocument(file.uri))) {
              const version = workers.list().find(w => w.id === body.workerId)?.version ?? '';
              const parts = version.split('.').map(Number);
              const minimum = FX_WORKER_DOCUMENTS_MIN_VERSION.split('.').map(Number);
              const current = parts.length === 3 && parts.every(Number.isInteger)
                && (parts[0] > minimum[0] || parts[0] === minimum[0] && (parts[1] > minimum[1] || parts[1] === minimum[1] && parts[2] >= minimum[2]));
              if (!current) return sendJson(res, 409, { error: tr('Aguarde a atualização do Worker para enviar documentos.') });
            }
            if (files.length && task.engine === 'codex') {
              const version = workers.list().find(w => w.id === body.workerId)?.version ?? '';
              const parts = version.split('.').map(Number);
              const minimum = FX_WORKER_CODEX_IMAGES_MIN_VERSION.split('.').map(Number);
              const current = parts.length === 3 && parts.every(Number.isInteger)
                && (parts[0] > minimum[0] || parts[0] === minimum[0] && (parts[1] > minimum[1] || parts[1] === minimum[1] && parts[2] >= minimum[2]));
              if (!current) return sendJson(res, 409, { error: tr('Aguarde a atualização do Worker para enviar imagens ao Codex.') });
            }
            const director = deps.directors?.list().find((item) => item.ref.kind === 'fx' && item.ref.workerId === body.workerId && item.ref.taskId === body.taskId);
            if (director) {
              if (!directorTaskMatches(director, task)) {
                return sendJson(res, 409, { error: tr('Sessão e motor do diretor divergentes.') });
              }
              const auth = await authorizeExistingDirector(director);
              if (!auth.ok) return sendJson(res, auth.status, { error: auth.error });
            }
            const payload: Record<string, unknown> = {
              taskId: task.id,
              sessionId: task.sessionId ?? '',
              prompt: text,
              project: task.project,
              title: task.title,
              engine: task.engine === 'codex' ? 'codex' : task.engine === 'claude' ? 'claude' : 'opencode',
              existingProject: true,
              mode: director ? (director.mode === 'build' ? 'build' : 'plan') : task.mode === 'plan' ? 'plan' : 'build',
              ...(director ? { directorCoordinator: true } : {}),
              modelID: task.model ?? '',
              providerID: task.provider ?? '',
              effort: task.effort ?? '',
              ...(files.length ? { files } : {}),
            };
            const trace = randomUUID();
            const owner = !director ? deps.directAwareness?.owner(task.workerId, task.project) : undefined;
            workers.updateTask(task.id, { auditTrace: trace, auditDirect: !director, directDirectorId: owner, directResult: undefined, directNotified: undefined });
            if (owner) deps.directAwareness?.notice({ directorId: owner, trace, project: task.project,
              agent: task.agentName || 'Agente', phase: 'requested', text });
            deps.audit?.record({ area: director ? 'director' : 'worker', kind: 'forwarded', reference: task.id, trace,
              project: task.project, actor: director?.name ?? 'CEO', target: task.agentName });
            const result = await workers.enqueue(task.workerId, 'prompt', payload, 60_000);
            deps.audit?.record({ area: 'worker', kind: result.ok === false ? 'refused' : 'accepted', reference: task.id, trace,
              project: task.project, actor: task.agentName, target: task.workerId,
              reason: result.ok === false ? String(result.error ?? 'Envio recusado.') : undefined });
            if (result.ok === false) return sendJson(res, 409, { error: typeof result.error === 'string' ? result.error : 'Não foi possível entregar a mensagem.' });
            workers.event(task.workerId, { taskId: task.id, kind: 'user', text });
            const reply = await waitRemoteReply(workers, task.id, startedAt);
            return sendJson(res, 200, { ok: true, reply });
          }
          return sendJson(res, 400, { error: 'Escolha o agente de destino.' });
        }).catch((error) => fail(res, error));
        return true;
      }
    if (path === '/api/archived-sessions' && method === 'GET') {
      if (!trusted(req) || isRemote(req)) { sendJson(res, 403, { error: 'sessões arquivadas só podem ser lidas neste computador' }); return true; }
      sendJson(res, 200, { sessionIds: deps.archivedSessions?.list() ?? [] });
      return true;
    }
    if (path === '/api/directors' || path.startsWith('/api/directors/')) {
      if (!trusted(req) || isRemote(req)) { sendJson(res, 403, { error: 'Diretoria só é acessível neste computador' }); return true; }
      const directors = deps.directors;
      if (!directors) { sendJson(res, 503, { error: 'Diretoria não configurada' }); return true; }
      const inbox = deps.directorInbox;
      if (path === '/api/directors/cooperation' && method === 'POST') {
        if (!deps.directorCooperation) { sendJson(res, 503, { error: 'Catálogo indisponível.' }); return true; }
        readJson(req).then(async body => {
          const result = await requestCooperation(deps.directorCooperation!, body);
          sendJson(res, result.ok ? 200 : 409, result);
        }).catch(error => fail(res, error));
        return true;
      }
      const cooperationRun = /^\/api\/directors\/([^/]+)\/cooperation-run$/.exec(path);
      if (cooperationRun && method === 'POST') {
        const id = decodeURIComponent(cooperationRun[1]);
        const cooperation = deps.directorCooperation;
        if (!cooperation || !inbox) { sendJson(res, 503, { error: 'Cooperação indisponível.' }); return true; }
        readJson(req).then(async raw => {
          const key = typeof (raw as { key?: unknown })?.key === 'string' ? (raw as { key: string }).key : '';
          const item = inbox.list(id).find(entry => entry.status !== 'failed');
          if (!item || item.id !== key || item.status !== 'sending' || item.dispatchStarted ||
              !await validateCooperation(cooperation, id, item)) {
            sendJson(res, 409, { error: 'Consulta indisponível, alterada ou já enviada.' }); return;
          }
          const current = inbox.list(id).find(entry => entry.status !== 'failed');
          const director = directors.get(id);
          if (!current || current.id !== key || current.dispatchStarted || current.status !== 'sending' || !director ||
              directorExecutionKey(director) !== current.cooperation?.modelKey) {
            sendJson(res, 409, { error: 'Consulta já enviada ou alterada.' }); return;
          }
          if (director.ref.kind !== 'local-claude' && (director.pc !== 'local' || director.ref.kind === 'fx')) {
            sendJson(res, 409, { error: 'Consulta remota bloqueada até haver sessão isolada verificável.' }); return;
          }
          if (!inbox.put(id, { ...current, dispatchStarted: true })) throw new Error('Fila indisponível.');
          let reply = '';
          if (director.ref.kind === 'local-claude' && deps.claudeLocal) {
            const ref = director.ref;
            const result = await deps.claudeLocal.prompt({
              directory: ref.directory, ...(ref.threadId ? { threadId: ref.threadId } : {}),
              prompt: item.text, model: director.modelID, effort: director.effort, mode: 'plan',
            });
            if (result.threadId && result.threadId !== ref.threadId) {
              directors.update(director.id, { ref: { kind: 'local-claude', threadId: result.threadId, directory: ref.directory } });
            }
            reply = result.answer;
          } else if (director.ref.kind === 'local-codex' && deps.codexLocal) {
            reply = (await deps.codexLocal.prompt({
              directory: current.cooperation!.projectPath, prompt: item.text, model: director.modelID,
              effort: director.effort, mode: 'plan',
            })).answer;
          } else if (director.ref.kind === 'local-opencode' && deps.opencode && director.providerID) {
            const session = await deps.opencode.createSession({
              directory: current.cooperation!.projectPath, title: 'Consulta entre diretores', agent: 'plan',
              model: { id: director.modelID, providerID: director.providerID },
            });
            if (!session) throw new Error('Sessão de consulta indisponível.');
            const started = Date.now();
            await deps.opencode.prompt(session.id, item.text);
            reply = await waitLocalReply(deps.opencode, session.id, started, true);
            if (reply) await deps.opencode.archiveSession(session.id);
          } else throw new Error('Executor de consulta indisponível.');
          if (!completeCooperation(cooperation, id, key, reply)) throw new Error('Retorno não confirmado. Revise antes de nova consulta.');
          sendJson(res, 200, { ok: true });
        }).catch(error => fail(res, error));
        return true;
      }
      if (path === '/api/directors' && method === 'GET') {
        const rows = directors.list();
        const queues = inbox ? Object.fromEntries(rows.map(d => [d.id, listInbox(inbox, d.id)])) : undefined;
        sendJsonEtag(req, res, { directors: rows, queues });
        return true;
      }
      const queue = /^\/api\/directors\/([^/]+)\/inbox$/.exec(path);
      if (queue && method === 'POST' && inbox) {
        const id = decodeURIComponent(queue[1]);
        readJson(req, MAX_ATTACH_BODY).then(raw => {
          if (isServerOwnedInboxCommand(inbox, id, raw)) {
            sendJson(res, 409, { ok: false, items: inbox.list(id), director: directors.get(id) });
            return;
          }
          const ok = applyInboxCommand(inbox, directors, id, raw, deps.audit?.record);
          sendJson(res, ok ? 200 : 409, { ok, items: inbox.list(id), director: directors.get(id) });
        }).catch(error => fail(res, error));
        return true;
      }
      if (path === '/api/directors' && method === 'POST') {
        readJson(req).then(async (body) => {
          const input = body && typeof body === 'object' ? body as Record<string, unknown> : {};
          const auth = await authorizeDirectorModel(input, undefined, directorCatalog);
          if (!auth.ok) { sendJson(res, auth.status, { ok: false, error: auth.error }); return; }
          const result = directors.create({ ...input, paidApproved: auth.paidApproved });
          sendJson(res, result.ok ? 200 : 409, result);
        }).catch((error) => fail(res, error));
        return true;
      }
      const messages = /^\/api\/directors\/([^/]+)\/messages$/.exec(path);
      if (messages && method === 'POST') {
        readJson(req).then((raw) => {
          const body = raw as Record<string, unknown>;
          const role = body.role === 'director' ? 'director' : body.role === 'system' ? 'system' : body.role === 'agent' ? 'agent' : 'ceo';
          const kind = body.kind === 'report' || body.kind === 'note' || body.kind === 'message' || body.kind === 'return' ? body.kind : undefined;
          const directorId = decodeURIComponent(messages[1]);
          const delegationId = typeof body.delegationId === 'string' ? body.delegationId : undefined;
          const current = directors.get(directorId);
          // Aba antiga/recuperação não reanexa retorno/relato de delegação encerrada há mais de 24 h com data atual.
          if (current && delegationId && (kind === 'return' || kind === 'report')) {
            const delegation = current.delegations.find(item => item.id === delegationId);
            const endedAt = delegation?.finishedAt
              ?? (delegation && ['done', 'failed', 'cancelled'].includes(delegation.status) ? delegation.createdAt : undefined);
            if (delegation && endedAt && Date.now() - endedAt > 24 * 60 * 60_000) {
              sendJson(res, 200, { ok: true, director: current, ignored: true });
              return;
            }
          }
          const director = directors.append(directorId, {
            role,
            text: typeof body.text === 'string' ? body.text : '',
            ...(kind ? { kind } : {}),
            ...(delegationId ? { delegationId } : {}),
            ...(typeof body.author === 'string' ? { author: body.author } : {}),
          });
          sendJson(res, director ? 200 : 404, director ? { ok: true, director } : { ok: false });
        }).catch((error) => fail(res, error));
        return true;
      }
      const readMatch = /^\/api\/directors\/([^/]+)\/read$/.exec(path);
      if (readMatch && method === 'POST') {
        req.resume();
        const director = directors.markRead(decodeURIComponent(readMatch[1]));
        sendJson(res, director ? 200 : 404, director ? { ok: true, director } : { ok: false });
        return true;
      }
      const delegations = /^\/api\/directors\/([^/]+)\/delegations$/.exec(path);
      if (delegations && method === 'POST') {
        readJson(req).then((body) => {
          const directorId = decodeURIComponent(delegations[1]);
          const raw = body as Record<string, unknown>;
          let enriched = { ...raw };
          const projectId = typeof raw.projectId === 'string' ? raw.projectId.trim() : '';
          const legacyClassification = !projectId ? deps.classifyProjectForwarding?.({
            pc: typeof raw.pc === 'string' ? raw.pc : typeof raw.workerId === 'string' ? raw.workerId : directors.get(directorId)?.pc,
            path: typeof raw.project === 'string' ? raw.project : undefined,
          }) : undefined;
          if (deps.resolveProjectForwarding && !projectId && !deps.classifyProjectForwarding) {
            sendJson(res, 400, { ok: false, error: tr('projectId estável é obrigatório no encaminhamento integrado de projetos.') });
            return;
          }
          if (deps.resolveProjectForwarding && !projectId && legacyClassification?.mode === 'catalog-required') {
            sendJson(res, 400, {
              ok: false,
              mode: 'catalog-required',
              error: legacyClassification.message,
              requiredProjectId: legacyClassification.projectId,
              ...(legacyClassification.locationId ? { requiredLocationId: legacyClassification.locationId } : {}),
              ...(legacyClassification.candidates ? { candidates: legacyClassification.candidates } : {}),
            });
            return;
          }
          if (projectId) {
            if (!deps.resolveProjectForwarding) {
              sendJson(res, 503, { ok: false, error: tr('Integração do catálogo de projetos indisponível (FX_PROJECT_INTEGRATION_ENABLED=0).') });
              return;
            }
            const director = directors.get(directorId);
            const workerId = typeof raw.workerId === 'string' ? raw.workerId.trim() : '';
            const explicitPc = typeof raw.pc === 'string' ? raw.pc.trim() : '';
            const requestedPc = explicitPc || workerId || director?.pc || '';
            const projectPath = typeof raw.project === 'string' ? raw.project.trim() : '';
            const resolution = deps.resolveProjectForwarding({
              projectId,
              directorId,
              ...(requestedPc ? { pc: requestedPc } : {}),
              ...(typeof raw.computerId === 'string' && raw.computerId.trim() ? { computerId: raw.computerId.trim() } : {}),
              ...(typeof raw.locationId === 'string' && raw.locationId.trim() ? { locationId: raw.locationId.trim() } : {}),
              ...(projectPath ? { path: projectPath } : {}),
            });
            if (resolution.status !== 'resolved') {
              sendJson(res, projectForwardingErrorStatus(resolution), {
                ok: false,
                error: resolution.message,
                reason: resolution.reason,
                ...(resolution.integrationMode ? { integrationMode: resolution.integrationMode } : {}),
                ...(resolution.status === 'ambiguous' ? { candidates: resolution.candidates, project: resolution.project } : {}),
                ...(resolution.status === 'blocked' ? { unauthorizedLocations: resolution.unauthorizedLocations, project: resolution.project, details: resolution.details } : {}),
              });
              return;
            }
            enriched = {
              ...enriched,
              integrationMode: 'catalog',
              projectId: resolution.projectId,
              locationId: resolution.locationId,
              computerId: resolution.computerId,
              project: resolution.path,
              projectName: resolution.projectName,
              responsibleDirectorId: resolution.directorId ?? directorId,
              ...(resolution.directorName ? { responsibleDirectorName: resolution.directorName } : {}),
            };
          } else {
            // Fluxo legado preservado para os projetos fora do lote piloto (ou com a integração desligada).
            enriched = { ...enriched, integrationMode: 'legacy' };
          }
          // Toda delegação nova nasce do servidor (id dlg_h_*), sem vínculo antecipado com tarefa/sessão do alvo.
          const owned = { ...enriched } as Record<string, unknown>;
          for (const key of ['id', 'taskId', 'sessionId', 'threadId', 'agentId', 'status', 'error', 'result', 'summary',
            'report', 'finishedAt', 'startedAt', 'stalledAt', 'stallReason', 'failureKind', 'resultStatus', 'resultAt', 'waitingFor']) {
            delete owned[key];
          }
          const result = directors.addDelegation(directorId, {
            ...owned, id: 'dlg_h_' + randomBytes(12).toString('hex'), status: 'proposed', auto: true,
          });
          sendJson(res, result.ok ? 200 : result.error === 'Diretor não encontrado.' ? 404 : 400, result);
        }).catch((error) => fail(res, error));
        return true;
      }
      const delegationCommand = /^\/api\/directors\/([^/]+)\/delegations\/([^/]+)\/(dispatch|cancel)$/.exec(path);
      if (delegationCommand && method === 'POST') {
        req.resume();
        const directorId = decodeURIComponent(delegationCommand[1]);
        const delegationId = decodeURIComponent(delegationCommand[2]);
        const action = delegationCommand[3];
        const run = action === 'dispatch' ? deps.dispatchDirectorDelegation : deps.cancelDirectorDelegation;
        if (!run) {
          sendJson(res, 503, { ok: false, error: tr('Comando de delegação indisponível neste servidor.') });
          return true;
        }
        void run(directorId, delegationId).then((result) => {
          const director = directors.get(directorId);
          if (!director) {
            sendJson(res, 404, { ok: false, error: result.error ?? tr('Diretor não encontrado.') });
            return;
          }
          const status = result.ok ? 200 : result.error === 'Delegação não encontrada.' ? 404 : 409;
          sendJson(res, status, { ...result, director });
        }).catch((error) => fail(res, error));
        return true;
      }
      const oneDelegation = /^\/api\/directors\/([^/]+)\/delegations\/([^/]+)$/.exec(path);
      if (oneDelegation && method === 'PATCH') {
        readJson(req).then(async (body) => {
          const [directorId, delegationId] = [decodeURIComponent(oneDelegation[1]), decodeURIComponent(oneDelegation[2])];
          const input = body && typeof body === 'object' ? body as Record<string, unknown> : {};
          const pureCancel = input.status === 'cancelled' && Object.keys(input).every((key) => key === 'status');
          if (pureCancel) {
            // Compatibilidade com abas antigas: o cancelamento também vira comando do servidor.
            if (deps.cancelDirectorDelegation) {
              const result = await deps.cancelDirectorDelegation(directorId, delegationId);
              const director = directors.get(directorId);
              if (!director) {
                sendJson(res, 404, { ok: false, error: result.error ?? tr('Diretor não encontrado.') });
                return;
              }
              const status = result.ok ? 200 : result.error === 'Delegação não encontrada.' ? 404 : 409;
              sendJson(res, status, { ...result, director });
              return;
            }
            const director = directors.updateDelegation(directorId, delegationId, { status: 'cancelled' });
            sendJson(res, director ? 200 : 404, director ? { ok: true, director } : { ok: false });
            return;
          }
          // Nenhuma aba controla estado, resultado ou vínculo de delegação: isso é do servidor/reconciliador.
          // Só metadados derivados do retorno (relato/documentação) continuam aceitos.
          const control = ['status', 'error', 'failureKind', 'result', 'summary', 'finishedAt', 'stalledAt', 'stallReason',
            'startedAt', 'resumeAt', 'queueReason', 'queueAttempts', 'taskId', 'sessionId', 'threadId', 'workerId',
            'isolated', 'waitingFor', 'resultStatus', 'resultAt'];
          if (control.some((key) => key in input)) {
            sendJson(res, 409, { ok: false, error: tr('Delegação controlada pelo servidor: estado, resultado e vínculo só mudam pelo reconciliador. Recarregue o painel.') });
            return;
          }
          const waiting = directors.get(directorId)?.delegations.find((item) => item.id === delegationId)?.status === 'queued';
          if (waiting) {
            sendJson(res, 409, { ok: false, error: tr('Pedido na fila de espera da cota. Só é possível cancelar.') });
            return;
          }
          const director = directors.updateDelegation(directorId, delegationId, input);
          sendJson(res, director ? 200 : 404, director ? { ok: true, director } : { ok: false });
        }).catch((error) => fail(res, error));
        return true;
      }
      const one = /^\/api\/directors\/([^/]+)$/.exec(path);
      if (one) {
        const id = decodeURIComponent(one[1]);
        if (method === 'PATCH') {
          readJson(req).then(async (body) => {
            const current = directors.get(id);
            if (!current) { sendJson(res, 404, { ok: false }); return; }
            const input = body && typeof body === 'object' ? body as Record<string, unknown> : {};
            if (['engine', 'modelID', 'providerID', 'effort', 'directory', 'ref', 'paidApproved'].some((key) => key in input)) {
              const auth = await authorizeDirectorModel(input, current as unknown as Record<string, unknown>, directorCatalog);
              if (!auth.ok) { sendJson(res, auth.status, { ok: false, error: auth.error }); return; }
              const merged = { ...current, ...input };
              const ref = merged.ref;
              if (ref && typeof ref === 'object' && ref.kind === 'fx') {
                const task = typeof ref.taskId === 'string' ? deps.workers?.task(ref.taskId) : undefined;
                if (!task || task.workerId !== ref.workerId || !directorTaskMatches(merged, task)) {
                  sendJson(res, 409, { ok: false, error: tr('Sessão e motor do diretor divergentes.') }); return;
                }
              }
              input.paidApproved = auth.paidApproved;
            }
            const director = directors.update(id, input);
            sendJson(res, director ? 200 : 404, director ? { ok: true, director } : { ok: false });
          }).catch((error) => fail(res, error));
          return true;
        }
        if (method === 'DELETE') {
          req.resume();
          sendJson(res, directors.remove(id) ? 200 : 404, { ok: true });
          return true;
        }
      }
      sendJson(res, 405, { error: 'Rota da Diretoria inválida.' });
      return true;
    }
    if (path === '/api/fixed-agents' || path.startsWith('/api/fixed-agents/')) {
      if (!trusted(req) || isRemote(req)) { sendJson(res, 403, { error: 'Agentes fixos só são acessíveis neste computador' }); return true; }
      const service = deps.fixedAgents;
      if (!service) { sendJson(res, 503, { error: 'Agentes fixos não configurados' }); return true; }
      if (path === '/api/fixed-agents' && method === 'GET') {
        service.list().then((agents) => sendJson(res, 200, { agents, settings: service.settings() }), (error) => fail(res, error));
        return true;
      }
      if (path === '/api/fixed-agents' && method === 'POST') {
        readJson(req).then(async (raw) => {
          const result = await service.create(raw);
          sendJson(res, result.ok ? 200 : result.status, result);
        }).catch((error) => fail(res, error));
        return true;
      }
      if ((path === '/api/fixed-agents/settings' || path === '/api/fixed-agents/settings/') && method === 'POST') {
        readJson(req).then((raw) => {
          const body = raw && typeof raw === 'object' ? raw as { autoFixNewProjects?: unknown } : {};
          if (typeof body.autoFixNewProjects !== 'boolean') return sendJson(res, 400, { error: 'Informe autoFixNewProjects verdadeiro ou falso.' });
          sendJson(res, 200, service.setAutoFix(body.autoFixNewProjects));
        }).catch((error) => fail(res, error));
        return true;
      }
      const renew = /^\/api\/fixed-agents\/([^/]+)\/renew$/.exec(path);
      if (renew && method === 'POST') {
        readJson(req).then(async () => {
          const result = await service.renew(decodeURIComponent(renew[1]));
          sendJson(res, result.ok ? 200 : result.status, result);
        }).catch((error) => fail(res, error));
        return true;
      }
      const one = /^\/api\/fixed-agents\/([^/]+)$/.exec(path);
      if (one && method === 'DELETE') {
        req.resume();
        const result = service.remove(decodeURIComponent(one[1]));
        sendJson(res, result.ok ? 200 : result.status, result);
        return true;
      }
      sendJson(res, 405, { error: 'Rota de agentes fixos inválida.' });
      return true;
    }
    if (path === '/api/project-docs' || path.startsWith('/api/project-docs/')) {
      if (!trusted(req) || isRemote(req)) { sendJson(res, 403, { error: 'Documentação dos projetos só é acessível neste computador' }); return true; }
      const docs = deps.projectDocs;
      if (!docs) { sendJson(res, 503, { error: 'Documentação de projetos não configurada' }); return true; }
      if (path === '/api/project-docs' && method === 'GET') { sendJson(res, 200, { docs: docs.list() }); return true; }
      if (path === '/api/project-docs' && method === 'POST') {
        readJson(req).then((raw) => {
          const body = raw as Record<string, unknown>;
          const doc = docs.save(String(body.project ?? ''), String(body.text ?? ''), typeof body.name === 'string' ? body.name : undefined);
          sendJson(res, doc ? 200 : 400, doc ? { ok: true, doc } : { ok: false, error: 'Projeto inválido.' });
        }).catch((error) => fail(res, error));
        return true;
      }
      if (path === '/api/project-docs/append' && method === 'POST') {
        readJson(req).then((raw) => {
          const body = raw as Record<string, unknown>;
          const doc = docs.append(String(body.project ?? ''), String(body.heading ?? ''), String(body.body ?? ''), typeof body.name === 'string' ? body.name : undefined);
          sendJson(res, doc ? 200 : 400, doc ? { ok: true, doc } : { ok: false, error: 'Projeto inválido ou texto vazio.' });
        }).catch((error) => fail(res, error));
        return true;
      }
      sendJson(res, 405, { error: 'Rota de documentação inválida.' });
      return true;
    }
    if (path === '/api/share' || path.startsWith('/api/share/')) {
      if (!trusted(req) || isRemote(req)) { sendJson(res, 403, { error: 'FX Share só é acessível neste computador' }); return true; }
      const share = deps.share;
      if (!share) { sendJson(res, 503, { error: 'FX Share não configurado' }); return true; }
      if (path === '/api/share' && method === 'GET') {
        share.snapshot().then((snapshot) => sendJson(res, 200, snapshot), (error) => fail(res, error));
        return true;
      }
      const received = /^\/api\/share\/([^/]+)\/received$/.exec(path);
      if (received && method === 'POST') {
        req.resume();
        share.markReceived(decodeURIComponent(received[1])).then((ok) => sendJson(res, ok ? 200 : 404, { ok }), (error) => fail(res, error));
        return true;
      }
      const filesPage = /^\/api\/share\/([^/]+)\/files$/.exec(path);
      if (filesPage && method === 'GET') {
        const offset = Number.parseInt(url.searchParams.get('offset') ?? '0', 10);
        const limit = Number.parseInt(url.searchParams.get('limit') ?? '200', 10);
        share.listFilesPage(decodeURIComponent(filesPage[1]), offset, limit).then((result) => {
          if ('error' in result) sendJson(res, result.status, { error: result.error });
          else sendJson(res, 200, result);
        }, (error) => fail(res, error));
        return true;
      }
      const file = /^\/api\/share\/file\/([^/]+)\/(\d+)$/.exec(path);
      if (file && method === 'GET') {
        share.file(decodeURIComponent(file[1]), Number(file[2])).then((result) => {
          if ('error' in result) sendJson(res, result.status, { error: result.error });
          else sendFile(res, result.data, result.type, result.name);
        }, (error) => fail(res, error));
        return true;
      }
      sendJson(res, 405, { error: 'Rota do FX Share inválida.' });
      return true;
    }
    if (path === '/api/memory') {
      if (!trusted(req) || isRemote(req)) { sendJson(res, 403, { error: 'memória só é acessível neste computador' }); return true; }
      if (method === 'GET') { sendJson(res, 200, deps.memory?.snapshot() ?? { projects: [] }); return true; }
      if (method === 'POST') {
        readJson(req).then((raw) => {
          const rows = (raw as { conversations?: unknown }).conversations;
          if (!Array.isArray(rows)) return sendJson(res, 400, { error: 'conversations deve ser uma lista' });
          sendJson(res, 200, deps.memory?.save(rows as MemoryConversation[]) ?? { projects: [] });
        }).catch((error) => fail(res, error));
        return true;
      }
      methodNotAllowed(res, 'GET, POST');
      return true;
    }
    if (path === '/api/memory/brief') {
      if (!isRead) methodNotAllowed(res, 'GET');
      else if (!trusted(req) || isRemote(req)) sendJson(res, 403, { error: 'memória só é acessível neste computador' });
      else {
        const project = url.searchParams.get('project') ?? '';
        const limit = Math.max(1, Math.min(20, Number.parseInt(url.searchParams.get('limit') ?? '5', 10) || 5));
        sendJson(res, 200, { project, text: deps.memory?.brief(project, limit) ?? '' });
      }
      return true;
    }
    if (path === '/api/memory/rag') {
      if (!isRead) methodNotAllowed(res, 'GET');
      else if (!trusted(req) || isRemote(req)) sendJson(res, 403, { error: 'memória só é acessível neste computador' });
      else {
        const project = url.searchParams.get('project') ?? '';
        const query = (url.searchParams.get('q') ?? '').slice(0, 2_000);
        const limit = Math.max(1, Math.min(10, Number.parseInt(url.searchParams.get('limit') ?? '3', 10) || 3));
        sendJson(res, 200, deps.memory?.search(project, query, limit) ?? { decision: 'none', score: 0, text: '' });
      }
      return true;
    }
    if (path === '/api/codex/models') {
      if (!isRead) methodNotAllowed(res, 'GET');
      else if (!trusted(req) || isRemote(req)) sendJson(res, 403, { error: 'catálogo local do Codex só neste computador' });
      else if (!deps.codexLocal) sendJson(res, 503, { error: tr('Codex local não está disponível') });
      else deps.codexLocal.models().then((models) => sendJson(res, 200, { models: normalizeCodexModels(models) }), (error) => sendJson(res, 502, { error: error instanceof Error ? error.message : tr('não foi possível ler o catálogo do Codex') }));
      return true;
    }
    if (path === '/api/codex/prompt') {
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else if (!trusted(req) || isRemote(req)) sendJson(res, 403, { error: 'Codex local só neste computador' });
      else if (!deps.codexLocal) sendJson(res, 503, { error: tr('Codex local não está disponível') });
      else readJson(req, MAX_ATTACH_BODY).then(async (raw) => {
        const body = raw as Record<string, unknown>;
        const directory = typeof body.directory === 'string' ? body.directory.trim() : '';
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        const files = parsePromptImages(body.files);
        if (!files) return sendJson(res, 400, { error: tr('Imagem ignorada: muito grande ou formato não suportado.') });
        if (!directory || !existsSync(directory)) return sendJson(res, 400, { error: tr('pasta do projeto inválida') });
        if (!prompt || prompt.length > 20_000) return sendJson(res, 400, { error: tr('a mensagem deve ter de 1 a 20000 caracteres') });
        const threadId = typeof body.threadId === 'string' && body.threadId.trim() ? body.threadId.trim() : undefined;
        if (threadId) {
          let live = false;
          try {
            const homes = deps.accounts.entriesOf('codex')
              .map((entry) => entry.detected.configDir)
              .filter((home) => typeof home === 'string' && home.length > 0);
            live = codexThreadLockHeld(homes, threadId);
          } catch { /* conta indisponível: segue para o exec */ }
          if (live) {
            sendJson(res, 409, { error: tr('sessão Codex aberta: envie pela fila do Codex'), code: 'codex-live' });
            return;
          }
        }
        const rawModel = typeof body.model === 'string' ? realCodexModelId(body.model) : '';
        const model = rawModel || undefined;
        const effort = typeof body.effort === 'string' && body.effort.trim() ? body.effort.trim() : undefined;
        const mode = body.mode === 'plan' ? 'plan' : 'build';
        const director = threadId ? deps.directors?.list().find(item => item.ref.kind === 'local-codex' && item.ref.threadId === threadId) : undefined;
        const turn = localTurn(threadId || directory, director?.name ?? 'Codex', directory, !director && !body.directorId, prompt);
        let result: Awaited<ReturnType<NonNullable<ApiDeps['codexLocal']>['prompt']>>;
        try {
          result = await deps.codexLocal!.prompt({ ...(threadId ? { threadId } : {}), directory, prompt, ...(model ? { model } : {}), ...(effort ? { effort } : {}), mode, ...(files.length ? { files } : {}) });
          turn('accepted');
          turn('reported', result.answer);
        } catch (error) { turn('failed', error instanceof Error ? error.message : String(error)); throw error; }
        // Persiste antes da resposta HTTP para sobreviver à perda da aba.
        if (typeof body.directorId === 'string' && typeof body.delegationId === 'string' && threadId) {
          const d = deps.directors?.get(body.directorId)?.delegations.find(item => item.id === body.delegationId);
          if (d?.targetKind === 'local-codex' && d.threadId === threadId && (d.status === 'sent' || d.status === 'dispatching')) {
            deps.directors?.updateDelegation(body.directorId, d.id, { status: 'working', result: result.answer });
          }
        }
        sendJson(res, 200, { ok: true, ...result });
      }).catch((error) => fail(res, error));
      return true;
    }
    if (path === '/api/claude/models') {
      if (!isRead) methodNotAllowed(res, 'GET');
      else if (!trusted(req) || isRemote(req)) sendJson(res, 403, { error: tr('catálogo local do Claude só neste computador') });
      else if (!deps.claudeLocal) sendJson(res, 503, { error: tr('Claude local não está disponível') });
      else deps.claudeLocal.models().then((models) => sendJson(res, 200, { models }), (error) => sendJson(res, 502, { error: error instanceof Error ? error.message : tr('não foi possível ler o catálogo do Claude') }));
      return true;
    }
    if (path === '/api/claude/prompt') {
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else if (!trusted(req) || isRemote(req)) sendJson(res, 403, { error: tr('Claude local só neste computador') });
      else if (!deps.claudeLocal) sendJson(res, 503, { error: tr('Claude local não está disponível') });
      else readJson(req, MAX_ATTACH_BODY).then(async (raw) => {
        const body = raw as Record<string, unknown>;
        const directory = typeof body.directory === 'string' ? body.directory.trim() : '';
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        const files = parsePromptImages(body.files);
        if (!files) return sendJson(res, 400, { error: tr('Imagem ignorada: muito grande ou formato não suportado.') });
        if (!directory || !existsSync(directory)) return sendJson(res, 400, { error: tr('pasta do projeto inválida') });
        if (!prompt || prompt.length > 20_000) return sendJson(res, 400, { error: tr('a mensagem deve ter de 1 a 20000 caracteres') });
        const threadId = typeof body.threadId === 'string' && body.threadId.trim() ? body.threadId.trim() : undefined;
        const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim().slice(0, 200) : undefined;
        const effort = typeof body.effort === 'string' && body.effort.trim() ? body.effort.trim().slice(0, 40) : undefined;
        const mode = body.mode === 'plan' ? 'plan' : 'build';
        const director = threadId ? deps.directors?.list().find(item => item.ref.kind === 'local-claude' && item.ref.threadId === threadId) : undefined;
        const turn = localTurn(threadId || directory, director?.name ?? 'Claude', directory, !director && !body.directorId, prompt);
        let result: Awaited<ReturnType<NonNullable<ApiDeps['claudeLocal']>['prompt']>>;
        try {
          result = await deps.claudeLocal!.prompt({ ...(threadId ? { threadId } : {}), directory, prompt, ...(model ? { model } : {}), ...(effort ? { effort } : {}), mode, ...(files.length ? { files } : {}) });
          turn('accepted');
          turn('reported', result.answer);
        } catch (error) { turn('failed', error instanceof Error ? error.message : String(error)); throw error; }
        sendJson(res, 200, { ok: true, ...result });
      }).catch((error) => sendJson(res, 502, { error: error instanceof Error ? error.message : tr('o Claude não respondeu') }));
      return true;
    }
    if (path === '/api/automations' || path.startsWith('/api/automations/')) {
      if (!trusted(req) || isRemote(req)) { req.resume(); sendJson(res, 403, { error: tr('Automações só são acessíveis neste computador') }); return true; }
      const automations = deps.automations;
      if (!automations) { req.resume(); sendJson(res, 503, { error: tr('Automações não estão configuradas neste servidor.') }); return true; }
      const decodeId = (value: string): string | undefined => { try { return decodeURIComponent(value); } catch { return undefined; } };
      const includeCandidates = url.searchParams.get('includeCandidates') === '1';
      if (path === '/api/automations') {
        if (method !== 'GET') { req.resume(); methodNotAllowed(res, 'GET'); return true; }
        automations.touchViewer();
        sendJson(res, 200, automations.snapshot({ includeCandidates }));
        return true;
      }
      if (path === '/api/automations/summary' && method !== 'GET') { req.resume(); methodNotAllowed(res, 'GET'); return true; }
      if (path === '/api/automations/refresh' && method !== 'POST') { req.resume(); methodNotAllowed(res, 'POST'); return true; }
      if (path === '/api/automations/summary' && method === 'GET') {
        automations.touchViewer();
        const snapshot = automations.snapshot({ includeCandidates });
        sendJson(res, 200, {
          generatedAt: snapshot.generatedAt,
          ...(snapshot.updatedAt !== undefined ? { updatedAt: snapshot.updatedAt } : {}),
          refresh: snapshot.refresh,
          summary: snapshot.summary,
          attention: snapshot.attention,
          computers: snapshot.computers,
        });
        return true;
      }
      if (path === '/api/automations/refresh' && method === 'POST') {
        readJson(req).then(async (raw) => {
          const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
          const mode = body.mode === 'status' ? 'status' : 'full';
          await automations.refresh(mode);
          automations.touchViewer();
          sendJson(res, 200, { ok: true, ...automations.snapshot({ includeCandidates }) });
        }).catch((error) => fail(res, error));
        return true;
      }
      const historyMatch = /^\/api\/automations\/([^/]+)\/history$/.exec(path);
      if (historyMatch && method !== 'GET') { req.resume(); methodNotAllowed(res, 'GET'); return true; }
      if (historyMatch && method === 'GET') {
        const id = decodeId(historyMatch[1]);
        if (!id || !automations.taskDetail(id)) { sendJson(res, 404, { error: tr('Automação não encontrada.') }); return true; }
        sendJson(res, 200, { taskId: id, events: automations.history(id) });
        return true;
      }
      const criteriaBase = /^\/api\/automations\/([^/]+)\/criteria$/.exec(path);
      if (criteriaBase) {
        const id = decodeId(criteriaBase[1]);
        if (!id) { req.resume(); sendJson(res, 400, { error: tr('Identificador de automação inválido.') }); return true; }
        if (method === 'GET') {
          const detail = automations.taskDetail(id);
          if (!detail) { sendJson(res, 404, { error: tr('Automação não encontrada.') }); return true; }
          sendJson(res, 200, { taskId: id, criteria: detail.criteria, evidence: detail.evidence, allowedRoots: detail.allowedRoots });
          return true;
        }
        if (method !== 'POST') { req.resume(); methodNotAllowed(res, 'GET, POST'); return true; }
        readJson(req).then(async (raw) => {
          if (!automations.taskDetail(id)) return sendJson(res, 404, { error: tr('Automação não encontrada.') });
          const result = automations.addCriterion(id, raw);
          if (!result.ok) return sendJson(res, 400, { error: result.error });
          await automations.verifyTask(id);
          sendJson(res, 200, { ok: true, criterion: result.criterion, ...automations.taskDetail(id) });
        }).catch((error) => fail(res, error));
        return true;
      }
      const criteriaOne = /^\/api\/automations\/([^/]+)\/criteria\/([^/]+)$/.exec(path);
      if (criteriaOne) {
        const id = decodeId(criteriaOne[1]);
        const criterionId = decodeId(criteriaOne[2]);
        if (!id || !criterionId) { req.resume(); sendJson(res, 400, { error: tr('Identificador de automação inválido.') }); return true; }
        if (method !== 'PATCH' && method !== 'DELETE') { req.resume(); methodNotAllowed(res, 'PATCH, DELETE'); return true; }
        if (method === 'DELETE') {
          req.resume();
          const detail = automations.taskDetail(id);
          if (!detail || !detail.criteria.some((criterion) => criterion.id === criterionId)) { sendJson(res, 404, { error: tr('Critério não encontrado.') }); return true; }
          automations.removeCriterion(id, criterionId);
          automations.verifyTask(id).then(() => {
            if (!res.headersSent) sendJson(res, 200, { ok: true, ...automations.taskDetail(id) });
          }).catch((error) => fail(res, error));
          return true;
        }
        readJson(req).then(async (raw) => {
          const detail = automations.taskDetail(id);
          if (!detail || !detail.criteria.some((criterion) => criterion.id === criterionId)) { sendJson(res, 404, { error: tr('Critério não encontrado.') }); return; }
          const result = automations.updateCriterion(id, criterionId, raw);
          if (!result.ok) return sendJson(res, 400, { error: result.error });
          await automations.verifyTask(id);
          sendJson(res, 200, { ok: true, criterion: result.criterion, ...automations.taskDetail(id) });
        }).catch((error) => fail(res, error));
        return true;
      }
      const evidenceCheck = /^\/api\/automations\/([^/]+)\/evidence\/check$/.exec(path);
      if (evidenceCheck) {
        const id = decodeId(evidenceCheck[1]);
        if (!id) { req.resume(); sendJson(res, 400, { error: tr('Identificador de automação inválido.') }); return true; }
        if (method !== 'POST') { req.resume(); methodNotAllowed(res, 'POST'); return true; }
        req.resume();
        if (!automations.taskDetail(id)) { sendJson(res, 404, { error: tr('Automação não encontrada.') }); return true; }
        automations.verifyTask(id).then(() => sendJson(res, 200, { ok: true, ...automations.taskDetail(id) })).catch((error) => fail(res, error));
        return true;
      }
      const classifyMatch = /^\/api\/automations\/([^/]+)\/classify$/.exec(path);
      if (classifyMatch && method !== 'POST') { req.resume(); methodNotAllowed(res, 'POST'); return true; }
      if (classifyMatch && method === 'POST') {
        const id = decodeId(classifyMatch[1]);
        if (!id) { req.resume(); sendJson(res, 400, { error: tr('Identificador de automação inválido.') }); return true; }
        readJson(req).then((raw) => {
          const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
          const decision = body.decision === 'visible' || body.decision === 'hidden' || body.decision === 'auto' ? body.decision : undefined;
          if (!decision) return sendJson(res, 400, { error: tr('Decisão inválida: use visible, hidden ou auto.') });
          const ok = automations.classify(id, decision);
          if (!ok) return sendJson(res, 404, { error: tr('Automação não encontrada.') });
          sendJson(res, 200, { ok: true, ...automations.taskDetail(id) });
        }).catch((error) => fail(res, error));
        return true;
      }
      const oneMatch = /^\/api\/automations\/([^/]+)$/.exec(path);
      if (oneMatch && method !== 'GET') { req.resume(); methodNotAllowed(res, 'GET'); return true; }
      if (oneMatch && method === 'GET') {
        const id = decodeId(oneMatch[1]);
        const detail = id ? automations.taskDetail(id) : undefined;
        if (!detail) { sendJson(res, 404, { error: tr('Automação não encontrada.') }); return true; }
        sendJson(res, 200, detail);
        return true;
      }
      req.resume();
      sendJson(res, 405, { error: tr('Rota de Automações inválida.') });
      return true;
    }
    if (path.startsWith('/api/fx-workers')) {
      if (!trusted(req) || isRemote(req)) { sendJson(res, 403, { error: 'FX Workers só podem ser controlados pelo painel local.' }); return true; }
      const base = '/api/fx-workers';
      if (!deps.workers) { sendJson(res, 503, { error: 'FX Worker não está habilitado.' }); return true; }
      if (path === base && method === 'GET') { sendJsonEtag(req, res, { gateway: deps.workers.gatewayStatus(), workers: deps.workers.list(), latestVersion: deps.workers.latestVersion() }); return true; }
      if (path === `${base}/gateway/retry` && method === 'POST') {
        req.resume();
        if (!deps.retryWorkerGateway) { sendJson(res, 503, { ok: false, error: 'Gateway FX Worker não está habilitado.' }); return true; }
        void deps.retryWorkerGateway()
          .then(() => { if (!res.headersSent) sendJson(res, 200, { ok: true, gateway: deps.workers!.gatewayStatus() }); })
          .catch((error) => fail(res, error));
        return true;
      }
      if (path === `${base}/pair` && method === 'POST') {
        readJson(req).then(async (raw) => {
          const body = raw as { nodeId?: unknown };
          if (typeof body?.nodeId !== 'string') return sendJson(res, 400, { error: 'Selecione um computador Tailscale.' });
          const status = await deps.tailnet?.();
          const node = status?.peers.find((peer) => peer.id === body.nodeId && peer.online);
          const address = node?.addresses.find((ip) => /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip));
          if (!node || !address) return sendJson(res, 404, { error: 'O computador está offline ou sem endereço Tailscale.' });
          try { sendJson(res, 200, deps.workers!.createPair({ id: node.id, name: node.name, address, dnsName: node.dnsName })); }
          catch (error) { sendJson(res, 503, { error: error instanceof Error ? error.message : 'Não foi possível criar pareamento.' }); }
        }).catch((error) => fail(res, error));
        return true;
      }
      const taskTitleMatch = /^\/api\/fx-workers\/([^/]+)\/tasks\/([^/]+)\/title$/.exec(path);
      if (taskTitleMatch && method === 'POST') {
        const [, workerId, rawTaskId] = taskTitleMatch;
        const taskId = decodeURIComponent(rawTaskId);
        readJson(req).then((raw) => {
          const body = raw as { title?: unknown };
          const result = deps.workers!.renameTaskTitle(workerId, taskId, body?.title);
          sendJson(res, result.ok ? 200 : (result.error === 'Tarefa não encontrada.' ? 404 : 400), result);
        }).catch((error) => fail(res, error));
        return true;
      }
      const agentNameMatch = /^\/api\/fx-workers\/([^/]+)\/tasks\/([^/]+)\/agent-name$/.exec(path);
      if (agentNameMatch && method === 'POST') {
        const [, workerId, rawTaskId] = agentNameMatch;
        const taskId = decodeURIComponent(rawTaskId);
        readJson(req).then((raw) => {
          const body = raw as { name?: unknown };
          const result = deps.workers!.renameTaskAgent(workerId, taskId, body?.name);
          sendJson(res, result.ok ? 200 : (result.error === 'Tarefa não encontrada.' ? 404 : 400), result);
        }).catch((error) => fail(res, error));
        return true;
      }
      const archiveMatch = /^\/api\/fx-workers\/([^/]+)\/tasks\/([^/]+)\/(archive|unarchive)$/.exec(path);
      if (archiveMatch && method === 'POST') {
        req.resume();
        const [, workerId, rawTaskId, action] = archiveMatch;
        const taskId = decodeURIComponent(rawTaskId);
        const task = deps.workers?.task(taskId);
        if (!task || task.workerId !== workerId) { sendJson(res, 404, { ok: false }); return true; }
        const changed = action === 'unarchive' ? deps.workers!.unarchiveTask(taskId) : deps.workers!.archiveTask(taskId);
        sendJson(res, changed ? 200 : 404, { ok: changed });
        return true;
      }
      const projectMatch = /^\/api\/fx-workers\/([^/]+)\/tasks\/([^/]+)\/project$/.exec(path);
      if (projectMatch && method === 'POST') {
        const [, workerId, rawTaskId] = projectMatch;
        const taskId = decodeURIComponent(rawTaskId);
        readJson(req).then((raw) => {
          const task = deps.workers!.task(taskId);
          if (!task || task.workerId !== workerId) return sendJson(res, 404, { ok: false, error: 'Tarefa não encontrada.' });
          const project = typeof (raw as { project?: unknown })?.project === 'string' ? ((raw as { project: string }).project.trim()) : '';
          if (!project || project.length > 2_000 || !/^[A-Za-z]:\\/.test(project)) return sendJson(res, 400, { ok: false, error: 'Informe a pasta completa do projeto (ex.: C:\\caminho\\projeto).' });
          if (['starting', 'working', 'waiting'].includes(task.state)) return sendJson(res, 409, { ok: false, error: 'Tarefa ativa: aguarde terminar para trocar a pasta.' });
          deps.workers!.updateTask(taskId, { project });
          sendJson(res, 200, { ok: true, task: deps.workers!.task(taskId) });
        }).catch((error) => fail(res, error));
        return true;
      }
      const policyMatch = /^\/api\/fx-workers\/([^/]+)\/tasks\/([^/]+)\/policy$/.exec(path);
      if (policyMatch && method === 'POST') {
        const [, workerId, rawTaskId] = policyMatch;
        const taskId = decodeURIComponent(rawTaskId);
        readJson(req).then((raw) => {
          const task = deps.workers!.task(taskId);
          if (!task || task.workerId !== workerId) return sendJson(res, 404, { ok: false, error: 'Tarefa não encontrada.' });
          const policy = deps.workers!.setModelPolicy(taskId, (raw as { policy?: unknown })?.policy);
          sendJson(res, 200, { ok: true, policy });
        }).catch((error) => fail(res, error));
        return true;
      }
      const historyMatch = /^\/api\/fx-workers\/([^/]+)\/tasks\/([^/]+)\/history$/.exec(path);
      if (historyMatch && method === 'GET') {
        const [, workerId, rawTaskId] = historyMatch;
        const taskId = decodeURIComponent(rawTaskId);
        const task = deps.workers!.task(taskId);
        if (!task || task.workerId !== workerId) { sendJson(res, 404, { ok: false, error: 'Tarefa não encontrada.' }); return true; }
        const events = deps.workers!.taskHistory(taskId);
        sendJson(res, 200, { ok: true, total: events.length, archived: Math.max(0, events.length - task.events.length), events });
        return true;
      }
      const taskMatch = /^\/api\/fx-workers\/([^/]+)\/tasks\/([^/]+)$/.exec(path);
      if (taskMatch && method === 'DELETE') {
        req.resume();
        const [, workerId, rawTaskId] = taskMatch;
        const taskId = decodeURIComponent(rawTaskId);
        const task = deps.workers.task(taskId);
        if (!task || task.workerId !== workerId) { sendJson(res, 404, { ok: false }); return true; }
        sendJson(res, deps.workers.removeTask(taskId) ? 200 : 404, { ok: true });
        return true;
      }
      const adoptMatch = /^\/api\/fx-workers\/([^/]+)\/adopt$/.exec(path);
      if (adoptMatch && method === 'POST') {
        const workerId = decodeURIComponent(adoptMatch[1]);
        readJson(req).then((raw) => {
          const body = raw as Record<string, unknown>;
          const worker = deps.workers!.list().find((item) => item.id === workerId);
          if (!worker) return sendJson(res, 404, { error: 'Worker não encontrado.' });
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
          const project = typeof body.project === 'string' ? body.project : '';
          const title = typeof body.title === 'string' ? body.title.slice(0, 100) : '';
          const model = typeof body.model === 'string' ? body.model : undefined;
          const mode = body.mode === 'plan' ? 'plan' : 'build';
          if (!sessionId || !project) return sendJson(res, 400, { error: 'Sessão e projeto são obrigatórios.' });
          const existing = deps.workers!.tasksFor(workerId).find((task) => task.sessionId === sessionId);
          if (existing) return sendJson(res, 200, { ok: true, taskId: existing.id, adopted: false });
          const task = deps.workers!.addTask(workerId, { project, prompt: title || project, title: title || project, state: 'idle', engine: 'opencode', mode, sessionId, ...(model ? { model, provider: 'opencode' } : {}) });
          deps.workers!.event(workerId, { taskId: task.id, kind: 'activity', text: 'Sessão existente do OpenCode adotada.', sessionId, ...(model ? { model } : {}), mode });
          sendJson(res, 200, { ok: true, taskId: task.id, adopted: true });
        }).catch((error) => fail(res, error));
        return true;
      }
      const match = /^\/api\/fx-workers\/([^/]+)(?:\/(browse|models|codex-models|claude-models|model|switch|start|prompt|mode|cancel|permission|tasks|update|mcp-status|setup-mcp|setup-claude|setup-claude-credentials))?$/.exec(path);
      if (match) {
        const [, workerId, action] = match;
        if (action === 'setup-claude-credentials') {
          req.resume();
          sendJson(res, 410, { error: tr('Não copie o login do Claude entre PCs: o refresh token é de uso único e invalida o login de outro computador. Cada PC precisa rodar "claude auth login" uma vez no próprio computador.') });
          return true;
        }
        if (!action && method === 'DELETE') { req.resume(); sendJson(res, deps.workers.revoke(workerId) ? 200 : 404, { ok: deps.workers.list().every((w) => w.id !== workerId) }); return true; }
        if (action === 'tasks' && method === 'GET') {
          const all = url.searchParams.get('all') === '1';
          sendJsonEtag(req, res, { tasks: all ? deps.workers.allTasksFor(workerId) : deps.workers.tasksFor(workerId) });
          return true;
        }
        if (action === 'update' && method === 'POST') {
          readJson(req).then(async () => {
            if (!deps.workerUpdate) return sendJson(res, 503, { error: 'Pacote de atualização do Worker indisponível.' });
            const payload = deps.workerUpdate();
            const result = await deps.workers!.update(workerId, payload);
            sendJson(res, result.ok === false ? 409 : 200, result);
          }).catch((error) => fail(res, error));
          return true;
        }
        if (['browse', 'models', 'codex-models', 'claude-models', 'model', 'switch', 'start', 'prompt', 'mode', 'cancel', 'permission', 'mcp-status', 'setup-mcp', 'setup-claude'].includes(action ?? '') && method === 'POST') {
          readJson(req, MAX_ATTACH_BODY).then(async (raw) => {
            const body = raw as Record<string, unknown>;
            // Somente o relay autenticado de um diretor pode solicitar contexto de coordenação.
            delete body.directorCoordinator;
            const kind = action as 'browse' | 'models' | 'codex-models' | 'claude-models' | 'model' | 'switch' | 'start' | 'prompt' | 'mode' | 'cancel' | 'permission' | 'mcp-status' | 'setup-mcp' | 'setup-claude';
            if (kind === 'start' && (typeof body.project !== 'string' || typeof body.prompt !== 'string')) return sendJson(res, 400, { error: 'Informe a pasta do projeto e a tarefa.' });
            if (kind === 'models' && typeof body.directory === 'string' && body.directory.trim()) {
              const cached = deps.workers!.list().find((item) => item.id === workerId);
              const fresh = cached?.status === 'online'
                && Array.isArray(cached.models) && cached.models.length > 0
                && typeof cached.modelsAt === 'number' && Date.now() - cached.modelsAt <= 5 * 60_000;
              if (fresh) {
                const models = normalizeOpenCodeModels(curateOpenCodeModels(cached.models as OpenCodePolicyModel[]));
                if (models.length) {
                  // O heartbeat do Worker já entrega o catálogo real; evita o comando lento de reload a cada consulta.
                  sendJson(res, 200, { ok: true, models, cached: true });
                  return true;
                }
              }
            }
            // Mensagem para tarefa que ainda está trabalhando não vai ao Worker (ele recusaria e o painel marcaria
            // a tarefa como falha): devolve 409 turn-active para o cliente enfileirar e reenviar ao terminar.
            if (kind === 'prompt') {
              const activeTarget = deps.workers!.task(String(body.taskId ?? ''));
              if (!activeTarget || activeTarget.workerId !== workerId) return sendJson(res, 404, { error: 'Tarefa não encontrada.' });
              if (['starting', 'working', 'waiting'].includes(activeTarget.state)) {
                return sendJson(res, 409, { ok: false, code: 'turn-active', error: 'O agente ainda está concluindo o turno atual. A mensagem será enviada quando ele terminar.' });
              }
            }
            const engine = body.engine === 'codex' ? 'codex' : body.engine === 'claude' ? 'claude' : 'opencode';
            const mode = body.mode === 'plan' ? 'plan' : 'build';
            const trace = typeof body.delegationId === 'string' ? body.delegationId.slice(0, 120) : randomUUID();
            if ((kind === 'start' || kind === 'prompt') && body.engine === 'codex' && typeof body.modelID === 'string') {
              body.modelID = realCodexModelId(body.modelID);
            }
            let taskId: string | undefined;
            if (kind === 'cancel') {
              const target = deps.workers!.task(String(body.taskId));
              if (!target || target.workerId !== workerId) return sendJson(res, 404, { error: 'Tarefa não encontrada.' });
              body.sessionId = target.sessionId ?? '';
              body.project = target.project;
            }
            if (kind === 'start') {
              const isolated = body.isolatedDelegation === true;
              const task = deps.workers!.addTask(workerId, { project: String(body.project), prompt: String(body.prompt), title: typeof body.title === 'string' ? body.title.slice(0, 100) : String(body.prompt).slice(0, 80), state: 'starting', engine, mode, auditTrace: trace, auditDirect: isolated ? false : !body.directorId && !body.delegationId, ...(isolated ? { archived: true, delegationOnly: true } : {}), ...(typeof body.agentName === 'string' && body.agentName.trim() ? { agentName: body.agentName } : {}) });
              taskId = task.id;
              body.taskId = task.id;
              body.mode = mode;
              if (typeof body.directorId === 'string' && typeof body.delegationId === 'string') {
                const d = deps.directors?.get(body.directorId)?.delegations.find(item => item.id === body.delegationId);
                if (d && (d.status === 'sent' || d.status === 'dispatching') && d.workerId === workerId && d.project === task.project && !d.taskId) {
                  deps.directors?.updateDelegation(body.directorId, d.id, { taskId: task.id });
                }
              }
            }
            if (kind === 'mode') {
              const target = deps.workers!.task(String(body.taskId));
              if (!target || target.workerId !== workerId) return sendJson(res, 404, { error: 'Tarefa não encontrada.' });
              if (['starting', 'working', 'waiting'].includes(target.state))
                return sendJson(res, 409, { ok: false, error: 'Aguarde o turno atual terminar para trocar o modo.' });
              const mode = body.mode === 'plan' ? 'plan' : 'build';
              body.mode = mode;
              // Codex/Claude recebem o modo/permissão explicitamente em cada prompt. A escolha fica
              // no servidor e será enviada ao Worker no próximo turno, inclusive ao retomar a sessão.
              if (target.engine === 'codex' || target.engine === 'claude') {
                deps.workers!.updateTask(target.id, { mode });
                sendJson(res, 200, { ok: true, mode: body.mode });
                return;
              }
            }
            if (kind === 'switch') {
              const target = deps.workers!.task(String(body.taskId));
              if (!target || target.workerId !== workerId) return sendJson(res, 404, { error: 'Tarefa não encontrada.' });
              if (['starting', 'working', 'waiting'].includes(target.state)) return sendJson(res, 409, { ok: false, error: 'Há um turno ativo nesta tarefa. Aguarde terminar para trocar o motor (a troca não interrompe o turno atual).' });
              body.engine = body.engine === 'codex' ? 'codex' : body.engine === 'claude' ? 'claude' : 'opencode';
              if (body.engine === 'opencode') {
                if (typeof body.modelID !== 'string' || !body.modelID || typeof body.providerID !== 'string' || !body.providerID) return sendJson(res, 400, { error: 'Escolha um modelo do OpenCode.' });
              } else if (body.engine === 'codex') {
                if (typeof body.modelID !== 'string') body.modelID = '';
                else body.modelID = realCodexModelId(body.modelID);
              } else {
                if (typeof body.modelID !== 'string') body.modelID = '';
                if (typeof body.effort !== 'string') body.effort = '';
                body.providerID = 'claude';
              }
              body.project = target.project;
              body.mode = target.mode === 'plan' ? 'plan' : 'build';
            }
            if (kind === 'model') {
              const target = deps.workers!.task(String(body.taskId));
              if (!target || target.workerId !== workerId) return sendJson(res, 404, { error: 'Tarefa não encontrada.' });
              if (['starting', 'working', 'waiting'].includes(target.state)) return sendJson(res, 409, { ok: false, error: 'Há um turno ativo nesta tarefa. Aguarde terminar para trocar o modelo.' });
              const claude = target.engine === 'claude' || body.engine === 'claude';
              const codex = !claude && (target.engine === 'codex' || body.engine === 'codex');
              if (claude) {
                if (typeof body.modelID !== 'string') return sendJson(res, 400, { error: 'Escolha o modelo do Claude.' });
                body.engine = 'claude';
                body.providerID = 'claude';
                if (typeof body.effort !== 'string') body.effort = '';
                if (typeof body.project !== 'string' || !body.project) body.project = target.project;
              } else if (codex) {
                if (typeof body.modelID !== 'string') return sendJson(res, 400, { error: 'Escolha o modelo do Codex.' });
                body.modelID = realCodexModelId(body.modelID);
                body.engine = 'codex';
                body.providerID = 'codex';
                if (typeof body.effort !== 'string') body.effort = '';
                if (typeof body.project !== 'string' || !body.project) body.project = target.project;
              } else {
                if (typeof body.sessionId !== 'string' || !body.sessionId) return sendJson(res, 400, { error: 'A sessão ainda não iniciou.' });
                if (typeof body.modelID !== 'string' || !body.modelID || typeof body.providerID !== 'string' || !body.providerID) return sendJson(res, 400, { error: 'Escolha um modelo do catálogo.' });
                if (typeof body.project !== 'string' || !body.project) body.project = target.project;
              }
            }
            if (kind === 'prompt' && typeof body.prompt === 'string' && body.prompt.trim()) {
              const target = deps.workers!.task(String(body.taskId ?? ''));
              if (!target || target.workerId !== workerId) return sendJson(res, 404, { error: 'Tarefa não encontrada.' });
              // Registra o pedido antes de entregá-lo ao Worker, para que uma resposta
              // rápida nunca apareça antes do pedido que a originou.
              const shown = typeof body.userText === 'string' && body.userText.trim() ? body.userText : body.prompt;
              deps.workers!.event(workerId, { taskId: target.id, kind: 'user', text: shown.slice(0, 20_000) });
            }
            const catalogStartedAt = kind === 'models' ? Date.now() : 0;
            const auditTask = kind === 'start' ? deps.workers!.task(taskId ?? '') : kind === 'prompt' ? deps.workers!.task(String(body.taskId ?? '')) : undefined;
            if (auditTask) {
              const isDirectorTask = deps.directors?.list().some(item => item.ref.kind === 'fx'
                && item.ref.workerId === workerId && item.ref.taskId === auditTask.id);
              const direct = !body.directorId && !body.delegationId && !isDirectorTask;
              const owner = direct ? deps.directAwareness?.owner(workerId, auditTask.project) : undefined;
              deps.workers!.updateTask(auditTask.id, { auditTrace: trace, auditDirect: direct,
                directDirectorId: owner, directResult: undefined, directNotified: undefined });
              if (owner) deps.directAwareness?.notice({ directorId: owner, trace, project: auditTask.project,
                agent: auditTask.agentName || 'Agente', phase: 'requested',
                text: typeof body.userText === 'string' ? body.userText : typeof body.prompt === 'string' ? body.prompt : undefined });
              if (kind === 'prompt') deps.audit?.record({ area: 'worker', kind: 'requested', reference: auditTask.id,
                trace, project: auditTask.project, actor: 'CEO', target: auditTask.agentName });
              deps.audit?.record({ area: 'worker', kind: 'forwarded', reference: auditTask.id, trace,
                project: auditTask.project, actor: 'CEO', target: auditTask.agentName });
            }
            if (kind === 'prompt') body.existingProject = true;
            if (kind === 'start' && body.isolatedDelegation === true) body.existingProject = true;
            if ((kind === 'start' || kind === 'prompt') && typeof body.prompt === 'string') {
              body.prompt = agentExecutionPrompt(body.prompt);
            }
            const result = await deps.workers!.enqueue(workerId, kind, body, kind === 'start' ? 60_000 : (kind === 'setup-mcp' || kind === 'setup-claude') ? 1_800_000 : kind === 'mcp-status' ? 60_000 : 30_000);
            if (auditTask) deps.audit?.record({ area: 'worker', kind: result.ok === false ? 'refused' : 'accepted',
              reference: auditTask.id, trace, project: auditTask.project, actor: auditTask.agentName, target: workerId,
              reason: result.ok === false ? String(result.error ?? 'Envio recusado.') : undefined });
            if (kind === 'models') {
              const elapsedMs = Date.now() - catalogStartedAt;
              if (result.ok === false) {
                const detail = typeof result.error === 'string' ? result.error : '';
                const kindOfError = diagnoseProviderError({ message: detail }).kind;
                log.warn(`Catálogo do Worker falhou após ${elapsedMs} ms (${kindOfError}).`);
              } else if (elapsedMs >= 2_000) {
                log.warn(`Catálogo do Worker lento: ${elapsedMs} ms.`);
              }
            }
            // Causa explícita devolvida pelo Worker (result.failureKind): saneia e preserva na resposta e na tarefa.
            const failureKind = result.ok === false ? workerFailureKindOf(result.failureKind) : undefined;
            if ('failureKind' in result) {
              if (failureKind) result.failureKind = failureKind; else delete result.failureKind;
            }
            const failedTaskPatch = () => ({
              state: 'failed' as const,
              error: typeof result.error === 'string' ? result.error : 'A tarefa não iniciou.',
              ...(failureKind ? { failureKind } : {}),
            });
            if (kind === 'prompt' && result.ok !== false) deps.workers!.updateTask(String(body.taskId), {
              mode: body.mode === 'plan' ? 'plan' : 'build', error: undefined, providerError: undefined, failureKind: undefined, resume: undefined, context: undefined,
              ...(typeof result.sessionId === 'string' && result.sessionId ? { sessionId: result.sessionId } : {}),
              ...(typeof result.model === 'string' && result.model ? { model: result.model } : {}),
              ...(typeof result.provider === 'string' && result.provider ? { provider: result.provider } : {}),
              ...(result.engine === 'codex' || result.engine === 'claude' || result.engine === 'opencode' ? { engine: result.engine } : {}),
              ...(typeof result.free === 'boolean' ? { free: result.free } : {}),
              ...(typeof result.effort === 'string' && result.effort ? { effort: result.effort } : (typeof body.effort === 'string' && body.effort ? { effort: body.effort } : {})),
            });
            if (kind === 'prompt' && result.ok === false && typeof body.taskId === 'string') deps.workers!.updateTask(String(body.taskId), failedTaskPatch());
            // O Worker pode concluir antes da confirmação do comando chegar.
            // Não sobrescreve um estado já recebido com um "working" atrasado.
            if (taskId) deps.workers!.acknowledgeStart(taskId, result.ok === false ? failedTaskPatch() : { state: 'working', engine, mode, sessionId: typeof result.sessionId === 'string' ? result.sessionId : undefined, model: typeof result.model === 'string' ? result.model : undefined, provider: typeof result.provider === 'string' ? result.provider : undefined, free: result.free === true, ...(typeof result.effort === 'string' && result.effort ? { effort: result.effort } : (typeof body.effort === 'string' && body.effort ? { effort: body.effort } : {})) });
            if (taskId && result.ok === false && failureKind) {
              const current = deps.workers!.task(taskId);
              if (current?.state === 'failed' && !current.failureKind) deps.workers!.updateTask(taskId, { failureKind });
            }
            if (kind === 'mode' && result.ok !== false) deps.workers!.updateTask(String(body.taskId), { mode: body.mode as 'plan' | 'build' });
            if (kind === 'model' && result.ok !== false) {
              deps.workers!.updateTask(String(body.taskId), {
                error: undefined,
                providerError: undefined,
                failureKind: undefined,
                ...(typeof result.model === 'string' ? { model: result.model } : {}),
                ...(typeof result.provider === 'string' ? { provider: result.provider } : {}),
                ...(typeof result.free === 'boolean' ? { free: result.free } : {}),
                ...(typeof result.effort === 'string' ? { effort: result.effort }
                  : typeof body.effort === 'string' && body.effort.length <= 80 ? { effort: body.effort } : {}),
              });
            }
            if (kind === 'switch' && result.ok !== false) {
              deps.workers!.updateTask(String(body.taskId), {
                engine,
                sessionId: typeof result.sessionId === 'string' ? result.sessionId : undefined,
                model: typeof result.model === 'string' ? result.model : undefined,
                provider: typeof result.provider === 'string' ? result.provider : undefined,
                free: result.free === true,
                error: undefined,
                providerError: undefined,
                failureKind: undefined,
                ...(typeof result.effort === 'string' && result.effort ? { effort: result.effort } : {}),
                ...(typeof body.context === 'string' && body.context ? { context: body.context } : { context: undefined }),
              });
            }
            if (kind === 'models' && Array.isArray(result.models)) {
              result.models = normalizeOpenCodeModels(curateOpenCodeModels(result.models as OpenCodePolicyModel[]));
            }
            if (kind === 'codex-models' && Array.isArray(result.models)) {
              result.models = normalizeCodexModels(result.models);
            }
            if (result.ok === false && typeof result.error === 'string') {
              const diagnosis = diagnoseProviderError({ message: result.error });
              if (diagnosis.kind !== 'unknown') {
                result.error = diagnosis.text;
                result.providerError = diagnosis;
              }
            }
            const createdTask = taskId ? deps.workers!.task(taskId) : undefined;
            sendJson(res, result.ok === false ? 409 : 200, { ...result, ...(taskId ? { taskId } : {}), ...(createdTask?.agentName ? { agentName: createdTask.agentName } : {}), ...(failureKind ? { failureKind } : {}) });
          }).catch((error) => fail(res, error));
          return true;
        }
      }
      sendJson(res, 405, { error: 'Rota FX Worker ou método inválido.' }); return true;
    }
    if (path === '/api/opencode/models') {
      if (!isRead) methodNotAllowed(res, 'GET');
      else if (!trusted(req)) sendJson(res, 403, { error: tr('modelos OpenCode só podem ser consultados neste computador') });
      else if (!deps.opencode) sendJson(res, 503, { error: tr('conecte um servidor OpenCode para carregar os modelos') });
      else {
        const agentId = url.searchParams.get('agentId') ?? '';
        const agent = office.get(agentId);
        const directoryParam = (url.searchParams.get('directory') ?? '').trim().slice(0, 2_000);
        const directory = directoryParam || (agent?.provider === 'opencode' ? office.roomPath(agent.roomId) : undefined);
        if (!directory || (!directoryParam && (!agent || agent.provider !== 'opencode'))) sendJson(res, 404, { error: tr('selecione uma sessão OpenCode ativa') });
        else loadOpenCodeCatalog(directory).then((models) => sendJson(res, 200, {
          models,
        }), (err) => sendOpenCodeFailure(res, err, tr('não foi possível carregar o catálogo OpenCode')));
      }
      return true;
    }
    if (path === '/api/opencode/providers') {
      if (!isRead) methodNotAllowed(res, 'GET');
      else if (!trusted(req)) sendJson(res, 403, { error: tr('provedores OpenCode só podem ser consultados neste computador') });
      else if (!deps.opencode) sendJson(res, 503, { error: tr('conecte um servidor OpenCode para carregar os provedores') });
      else {
        const agentId = url.searchParams.get('agentId') ?? '';
        const agent = office.get(agentId);
        const directory = agent?.provider === 'opencode' ? office.roomPath(agent.roomId) : undefined;
        if (!agent || agent.provider !== 'opencode' || !directory) sendJson(res, 404, { error: tr('selecione uma sessão OpenCode ativa') });
        else deps.opencode.providers(directory).then((providers) => sendJson(res, 200, { providers }), (err) => sendOpenCodeFailure(res, err, tr('não foi possível carregar os provedores OpenCode')));
      }
      return true;
    }
    const localSessionMatch = /^\/api\/opencode\/sessions\/([^/]+)$/.exec(path);
    if (localSessionMatch && method === 'DELETE') {
      if (!trusted(req)) { sendJson(res, 403, { error: tr('apagar sessão só funciona neste computador') }); return true; }
      if (!deps.opencode) { sendJson(res, 503, { error: tr('servidor OpenCode não conectado') }); return true; }
      const sessionID = decodeURIComponent(localSessionMatch[1]);
      deps.opencode.deleteSession(sessionID).then(
        () => sendJson(res, 200, { ok: true }),
        (err) => sendOpenCodeFailure(res, err, tr('não foi possível apagar a sessão do OpenCode')));
      return true;
    }
    const localArchiveMatch = /^\/api\/opencode\/sessions\/([^/]+)\/archive$/.exec(path);
    if (localArchiveMatch) {
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else if (!trusted(req)) sendJson(res, 403, { error: tr('arquivar sessão só funciona neste computador') });
      else if (!deps.opencode) sendJson(res, 503, { error: tr('servidor OpenCode não conectado') });
      else {
        const sessionID = decodeURIComponent(localArchiveMatch[1]);
        deps.opencode.archiveSession(sessionID).then(
          () => { deps.archivedSessions?.add(sessionID); sendJson(res, 200, { ok: true }); },
          (err) => sendOpenCodeFailure(res, err, tr('não foi possível arquivar a sessão do OpenCode')));
      }
      return true;
    }
    const costMatch = /^\/api\/opencode\/sessions\/([^/]+)\/cost$/.exec(path);
    if (costMatch) {
      if (!isRead) methodNotAllowed(res, 'GET');
      else if (!trusted(req)) sendJson(res, 403, { error: tr('custo do OpenCode só pode ser lido neste computador') });
      else if (!deps.opencode) sendJson(res, 503, { error: tr('servidor OpenCode não conectado') });
      else {
        const sessionID = decodeURIComponent(costMatch[1]);
        deps.opencode.sessionInfo(sessionID).then(
          (info) => sendJson(res, 200, { cost: typeof info?.cost === 'number' ? info.cost : undefined, tokens: info?.tokens }),
          (err) => sendOpenCodeFailure(res, err, tr('não foi possível ler o custo do OpenCode')),
        );
      }
      return true;
    }
    const messagesMatch = /^\/api\/opencode\/sessions\/([^/]+)\/messages$/.exec(path);
    if (messagesMatch) {
      if (!isRead) methodNotAllowed(res, 'GET');
      else if (!trusted(req)) sendJson(res, 403, { error: tr('mensagens OpenCode só podem ser lidas neste computador') });
      else if (!deps.opencode) sendJson(res, 503, { error: tr('servidor OpenCode não conectado') });
      else {
        const sessionID = decodeURIComponent(messagesMatch[1]);
        const limit = Math.min(200, Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '80', 10) || 80));
        deps.opencode.messages(sessionID, limit).then((messages) => sendJson(res, 200, { messages }), (err) => sendOpenCodeFailure(res, err, tr('não foi possível ler as mensagens do OpenCode')));
      }
      return true;
    }
    if (path === '/api/conversations/local/start') {
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else if (!trusted(req)) sendJson(res, 403, { error: tr('criar conversa local só funciona neste computador') });
      else if (!deps.opencode) sendJson(res, 503, { error: tr('servidor OpenCode não conectado') });
      else readJson(req).then(async (raw) => {
        const body = raw as Record<string, unknown>;
        const directory = typeof body.directory === 'string' ? body.directory.trim() : '';
        if (!directory || directory.length > 2_000) return sendJson(res, 400, { error: tr('pasta do projeto inválida') });
        const agent = body.agent === 'plan' ? 'plan' : 'build';
        const delegated = body.delegation === true;
        const title = typeof body.title === 'string' ? body.title.slice(0, 100) : undefined;
        const requestedModel = body.model && typeof body.model === 'object'
          ? { id: String((body.model as Record<string, unknown>).id ?? ''), providerID: String((body.model as Record<string, unknown>).providerID ?? '') }
          : undefined;
        if (requestedModel && (!requestedModel.id || !requestedModel.providerID)) return sendJson(res, 400, { error: tr('modelo inválido') });
        const catalog = await loadOpenCodeCatalog(directory).catch((err) => { sendOpenCodeFailure(res, err, tr('não foi possível carregar o catálogo OpenCode')); return undefined; });
        if (!catalog) return;
        const sourceSessionId = delegated && typeof body.sourceSessionId === 'string' ? body.sourceSessionId.trim() : '';
        let preferred: DelegationModelPreference | undefined;
        if (!requestedModel && delegated && sourceSessionId) {
          const sourceInfo = await deps.opencode!.sessionInfo(sourceSessionId).catch(() => undefined);
          if (sourceInfo?.model?.id) {
            preferred = { id: sourceInfo.model.id, providerID: sourceInfo.model.providerID, inheritPaid: true };
          }
        }
        // Sem modelo explícito, a sessão isolada da Diretoria herda o modelo do agente
        // de origem (inclusive pago já em uso); demais conversas usam só gratuito confirmado.
        const selected = requestedModel
          ? catalog.find((item) => item.providerID === requestedModel.providerID && item.id === requestedModel.id)
          : selectOpenCodeDelegationModel(catalog, preferred);
        if (!selected) {
          return sendJson(res, requestedModel ? 400 : 403, {
            error: requestedModel
              ? tr('o modelo selecionado não está mais disponível neste projeto; escolha outro no catálogo')
              : tr('Nenhum modelo gratuito confirmado para continuar no OpenCode.'),
          });
        }
        const price = priceStateOfModel(selected);
        const inheritedPaid = !requestedModel && delegated && !!preferred && price === 'paid'
          && selected.id === preferred.id && (!preferred.providerID || selected.providerID === preferred.providerID);
        if (price === 'unknown') return sendJson(res, 403, { error: tr('preço desconhecido: este modelo permanece bloqueado') });
        if (price === 'paid' && body.paidApproved !== true && !inheritedPaid) return sendJson(res, 403, { error: tr('modelo pago exige autorização explícita nesta conversa') });
        const model = { id: selected.id, providerID: selected.providerID };
        const created = await deps.opencode!.createSession({ directory, ...(title ? { title } : {}), agent, model, ...(delegated ? { metadata: { fx: 'delegation' } } : {}) });
        if (!created?.id) return sendJson(res, 502, { error: tr('o OpenCode não retornou a sessão') });
        if (typeof body.prompt === 'string' && body.prompt.trim()) {
          const turn = localTurn(created.id, title || 'OpenCode', directory, !delegated, body.prompt.trim());
          const startedAt = Date.now();
          try { await deps.opencode!.prompt(created.id, agentExecutionPrompt(body.prompt.trim())); }
          catch (error) { turn('refused', error instanceof Error ? error.message : String(error)); throw error; }
          turn('accepted');
          void waitLocalReply(deps.opencode!, created.id, startedAt, true).then(reply =>
            reply ? turn('reported', reply) : turn('failed', 'Tempo de espera pela resposta esgotado.'))
            .catch(error => turn('failed', error instanceof Error ? error.message : String(error)));
        }
        return sendJson(res, 200, { ok: true, sessionId: created.id });
      }).catch((err: unknown) => {
        sendOpenCodeFailure(res, err, tr('o OpenCode não criou a sessão'));
      });
      return true;
    }
    const opencodeAction = OPENCODE_ACTION_ROUTE.exec(path);
    if (opencodeAction) {
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else if (!trusted(req)) sendJson(res, 403, { error: tr('ações OpenCode só podem ser enviadas neste computador') });
      else if (!deps.opencode) sendJson(res, 503, { error: tr('servidor OpenCode não conectado') });
      else {
        const sessionID = decodeURIComponent(opencodeAction[1]);
        const action = opencodeAction[2];
        const agent = office.get(`opencode:${sessionID}`);
        if (!agent || agent.provider !== 'opencode' || agent.kind !== 'main') sendJson(res, 404, { error: tr('selecione uma sessão principal OpenCode ativa') });
        else readJson(req, MAX_ATTACH_BODY).then(async (body: unknown) => {
          if (!body || typeof body !== 'object') return sendJson(res, 400, { error: tr('corpo inválido') });
          const data = body as Record<string, unknown>;
          if (action === 'interrupt') {
            const interrupted = await deps.opencode!.interruptSession(sessionID);
            return sendJson(res, 200, { ok: true, interrupted });
          }
          if (action === 'model') {
            if (typeof data.providerID !== 'string' || typeof data.modelID !== 'string') return sendJson(res, 400, { error: tr('selecione um modelo do catálogo') });
            const directory = office.roomPath(agent.roomId);
            if (!directory) return sendJson(res, 404, { error: tr('projeto da sessão não encontrado') });
            const models = await loadOpenCodeCatalog(directory);
            const selected = models.find((model) => model.providerID === data.providerID && model.id === data.modelID);
            if (!selected) return sendJson(res, 400, { error: tr('o modelo selecionado não está mais disponível neste projeto; escolha outro no catálogo') });
            const price = priceStateOfModel(selected);
            if (price === 'unknown') return sendJson(res, 403, { error: tr('preço desconhecido: este modelo continua bloqueado') });
            if (price === 'paid' && data.paidApproved !== true) return sendJson(res, 403, { error: tr('modelo pago exige autorização explícita nesta sessão') });
            await deps.opencode!.selectModel(sessionID, selected.providerID, selected.id);
            return sendJson(res, 200, { ok: true, model: { id: selected.id, providerID: selected.providerID, name: selected.name } });
          }
          if (action === 'agent') {
            const mode = data.agent === 'plan' ? 'plan' : data.agent === 'build' ? 'build' : undefined;
            if (!mode) return sendJson(res, 400, { error: tr('escolha o modo Planejar ou Executar') });
            await deps.opencode!.switchAgent(sessionID, mode);
            office.setMode(agent.id, mode);
            return sendJson(res, 200, { ok: true, mode });
          }
          const director = deps.directors?.list().find((item) => item.ref.kind === 'local-opencode' && item.ref.sessionId === sessionID);
          if (director) {
            const auth = await authorizeExistingDirector(director);
            if (!auth.ok) return sendJson(res, auth.status, { error: auth.error });
            await deps.opencode!.selectModel(sessionID, director.providerID!, director.modelID);
          }
          const text = typeof data.text === 'string' ? data.text.trim() : '';
          const files = parsePromptImages(data.files);
          if (!files) return sendJson(res, 400, { error: tr('Anexo ignorado: limite de tamanho excedido ou arquivo ilegível.') });
          if ((!text && !files.length) || text.length > 20_000) return sendJson(res, 400, { error: tr('a mensagem deve ter de 1 a 20000 caracteres') });
          const variant = typeof data.variant === 'string' && data.variant.trim() ? data.variant.trim() : undefined;
          if (data.mode === 'plan' || data.mode === 'build') {
            await deps.opencode!.switchAgent(sessionID, data.mode);
            office.setMode(agent.id, data.mode);
          }
          const turn = localTurn(sessionID, agent.name, office.roomPath(agent.roomId), !director, text);
          const startedAt = Date.now();
          try { await deps.opencode!.prompt(sessionID, director ? text : agentExecutionPrompt(text), files.length ? files : undefined, variant); }
          catch (error) { turn('refused', error instanceof Error ? error.message : String(error)); throw error; }
          turn('accepted');
          void waitLocalReply(deps.opencode!, sessionID, startedAt, true).then(reply => {
            if (reply) turn('reported', reply); else turn('failed', 'Tempo de espera pela resposta esgotado.');
          }).catch(error => turn('failed', error instanceof Error ? error.message : String(error)));
          sendJson(res, 202, { ok: true, queued: true });
        }).catch((err: unknown) => {
          sendOpenCodeFailure(res, err, tr('o OpenCode não aceitou a ação; confira a sessão e o modelo'));
        });
      }
      return true;
    }
    if (path === '/api/access') {
      if (!isRead) methodNotAllowed(res, 'GET');
      else {
        const remote = isRemote(req);
        const access: AccessInfo = {
          remote,
          local: !remote && isLoopbackHost(req.headers.host),
          permissions: !!deps.permissions && trusted(req, 'permissions'),
          messages: !!deps.messages && trusted(req, 'messages'),
          terminal: !!terminals && trusted(req, 'terminal'),
          spawn: !!deps.spawn && trusted(req, 'spawn'),
          world: !!deps.world && !!deps.terminal && !remote && isLoopbackHost(req.headers.host),
        };
        sendJson(res, 200, access);
      }
      return true;
    }
    if (path === '/api/mod/summary') {
      // Lido a cada 5 s por sessão com o mod: só contagens e quem espera (nada que o snapshot já não mostre).
      if (!isRead) methodNotAllowed(res, 'GET');
      else {
        const own = { account: url.searchParams.get('account') || undefined, session: url.searchParams.get('session') || undefined };
        sendJson(res, 200, modSummary(hub.current(), (id) => office.has(id), deps.version, own));
      }
      return true;
    }
    const terminalMatch = TERMINAL_ROUTE.exec(path);
    if (terminalMatch) {
      if (method !== 'GET') methodNotAllowed(res, 'GET');
      else if (!terminals) {
        sendJson(res, 403, { error: tr('terminal desligado: ele só funciona com o FX Intelligence acessível apenas pelo próprio computador') });
      } else if (!trusted(req, 'terminal')) {
        sendJson(res, 403, { error: denied(req, tr('o terminal só abre pelo próprio computador (http://localhost ou http://127.0.0.1)')) });
      } else {
        let id: string;
        try {
          id = decodeURIComponent(terminalMatch[1]);
        } catch {
          sendJson(res, 400, { error: tr('id inválido') });
          return true;
        }
        terminals.attach(req, res, id);
      }
      return true;
    }
    if (path.startsWith('/api/sessions/')) {
      handleSessionsRoute(req, res, path, {
        history: deps.terminal ? deps.sessions : undefined,
        terminals,
        trusted: isRemote(req) ? trusted(req, 'terminal') : undefined,
      });
      return true;
    }
    if (path === '/api/permissions' || path.startsWith('/api/permissions/')) {
      // Responder pelo escritório age sobre as sessões: a mesma trava do terminal (bind local + Host local).
      if (!deps.permissions) {
        sendJson(res, 403, { error: tr('responder pelo escritório desligado: só funciona com o FX Intelligence acessível apenas pelo próprio computador') });
      } else if (!trusted(req, 'permissions')) {
        sendJson(res, 403, { error: denied(req, tr('pedidos de permissão só são respondidos pelo próprio computador (http://localhost ou http://127.0.0.1)')) });
      } else {
        deps.permissions(req, res, path, codexHook);
      }
      return true;
    }
    if (path === '/api/pty' || path.startsWith('/api/pty/') || AGENT_ACTION_ROUTE.test(path)) {
      // Executa comandos na máquina: nunca pela porta remota, nem com login (o Host e o endereço de quem conecta não
      // bastam: o Tailscale chega pelo loopback e o Host se imita).
      if (isRemote(req)) sendJson(res, 403, { error: tr('o terminal interativo só pode ser usado no próprio computador') });
      else if (!deps.pty) sendJson(res, 403, { error: tr('terminal interativo desligado (veja o log do servidor)') });
      else deps.pty(req, res, path);
      return true;
    }
    const titleMatch = AGENT_TITLE_ROUTE.exec(path);
    if (titleMatch) {
      if (method !== 'PUT') methodNotAllowed(res, 'PUT');
      else if (!trusted(req) || isRemote(req)) sendJson(res, 403, { error: 'O nome da tarefa só pode ser alterado neste computador.' });
      else if (!deps.taskTitles) sendJson(res, 503, { error: 'Títulos de tarefa não configurados.' });
      else {
        let id: string;
        try { id = decodeURIComponent(titleMatch[1]); } catch { sendJson(res, 400, { error: tr('id inválido') }); return true; }
        readJson(req).then((raw) => {
          const body = raw as { title?: unknown; sessionId?: unknown };
          const agent = office.get(id);
          if (agent && agent.kind !== 'main') return sendJson(res, 400, { error: 'Somente o agente principal tem tarefa editável.' });
          const sessionId = agent?.sessionId?.trim() || (typeof body?.sessionId === 'string' ? body.sessionId.trim() : '');
          const key = sessionId || agent?.id || id;
          const result = deps.taskTitles!.set(key, body?.title);
          if (!result.ok) return sendJson(res, 400, { error: result.error });
          office.markDirty();
          const effective = result.title ?? agent?.title ?? '';
          sendJson(res, 200, { ok: true, ...(result.title ? { title: result.title } : {}), effectiveTitle: effective });
        }).catch((error) => fail(res, error));
      }
      return true;
    }
    const characterMatch = CHARACTER_ROUTE.exec(path);
    if (characterMatch) {
      // Mudar o personagem age sobre o escritório: a mesma trava do terminal (bind local + Host local).
      if (method !== 'PUT' && method !== 'DELETE') methodNotAllowed(res, 'PUT, DELETE');
      else if (!deps.terminal) {
        sendJson(res, 403, { error: tr('editar o personagem desligado: só funciona com o FX Intelligence acessível apenas pelo próprio computador') });
      } else if (!trusted(req)) {
        sendJson(res, 403, { error: denied(req, tr('o personagem só é editado pelo próprio computador (http://localhost ou http://127.0.0.1)')) });
      } else {
        let id: string;
        try {
          id = decodeURIComponent(characterMatch[1]);
        } catch {
          sendJson(res, 400, { error: tr('id inválido') });
          return true;
        }
        handleCharacter(req, res, id, method).catch((err) => fail(res, err));
      }
      return true;
    }
    if (path === '/api/codex/open') {
      // Abre uma janela do Codex na pasta do projeto (só no próprio computador). A sessão nasce no Codex e o painel
      // passa a observá-la; a conversa segue pelo mesmo `codex queue` das sessões já abertas.
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else if (!trusted(req)) sendJson(res, 403, { error: denied(req, tr('abrir o Codex só funciona no próprio computador (http://localhost ou http://127.0.0.1)')) });
      else if (!deps.openCodex) sendJson(res, 503, { error: tr('Codex não encontrado neste computador') });
      else readJson(req).then((body: unknown) => {
        const record = body && typeof body === 'object' ? body as Record<string, unknown> : {};
        const directory = record.directory;
        if (typeof directory !== 'string' || !directory.trim() || directory.length > 2_000) return sendJson(res, 400, { error: tr('pasta do projeto inválida') });
        const model = typeof record.model === 'string' ? realCodexModelId(record.model) : '';
        const rawEffort = typeof record.effort === 'string' ? record.effort.trim().toLowerCase() : '';
        const effort = /^(minimal|low|medium|high|xhigh|max|ultra)$/.test(rawEffort) ? rawEffort : '';
        const result = deps.openCodex!(directory.trim(), { ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
        sendJson(res, result.ok ? 200 : 400, result);
      }).catch((err) => fail(res, err));
      return true;
    }
    if (path === '/api/codex/events') {
      // Eventos dos hooks do Codex: só observam, mas só valem vindos do próprio computador. O Host sozinho um cliente da
      // rede consegue imitar: fora do Docker o hook sempre conecta pelo loopback; no Docker ele chega pela porta
      // publicada, com o endereço do gateway, e só vale com nonce e prova da chave local do hook (verifyHookCall).
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else if (!trusted(req) || verifyHookCall(req, res, codexHook) === 'denied') {
        sendJson(res, 403, { error: denied(req, tr('eventos do Codex só são aceitos pelo próprio computador (http://localhost ou http://127.0.0.1; no Docker, com a prova da chave do hook)')) });
      } else handleCodexEvent(req, res, { live: deps.codexLive, entries: () => accounts.entriesOf('codex') }).catch((err) => fail(res, err));
      return true;
    }
    if (path === '/api/external/events') {
      // Eventos de agentes externos: como os do Codex, só valem vindos do próprio computador.
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else if (!trusted(req) || (!deps.inDocker && !isLoopbackAddress(req.socket.remoteAddress))) {
        sendJson(res, 403, { error: denied(req, tr('eventos de agentes externos só são aceitos pelo próprio computador (http://localhost ou http://127.0.0.1)')) });
      } else handleExternalEvent(req, res, deps.externalLive).catch((err) => fail(res, err));
      return true;
    }
    if (path === '/api/local/browse') {
      // Navegador de pastas do NOTEBOOK: só diretórios, só neste computador.
      if (method !== 'GET') methodNotAllowed(res, 'GET');
      else if (!trusted(req) || isRemote(req)) sendJson(res, 403, { error: tr('pastas locais só podem ser lidas neste computador') });
      else {
        const requested = url.searchParams.get('path') ?? '';
        if (!requested || requested === '@roots') {
          const roots: Array<{ name: string; path: string; directory: boolean; kind: string }> = [];
          if (process.platform === 'win32') {
            for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
              const root = `${letter}:\\`;
              if (existsSync(root)) roots.push({ name: `${letter}:`, path: root, directory: true, kind: 'drive' });
            }
          } else {
            roots.push({ name: '/', path: '/', directory: true, kind: 'drive' });
          }
          roots.push({ name: tr('Minha pasta de usuário'), path: homedir(), directory: true, kind: 'home' });
          sendJson(res, 200, { path: '', entries: roots });
        } else {
          const full = resolve(requested);
          readdir(full, { withFileTypes: true }).then((entries) => {
            const dirs = entries
              .filter((entry) => entry.isDirectory())
              .slice(0, 500)
              .map((entry) => ({ name: entry.name, path: join(full, entry.name), directory: true }));
            sendJson(res, 200, { path: full, entries: dirs });
          }, (error: unknown) => sendJson(res, 400, { error: error instanceof Error ? error.message : tr('não foi possível listar a pasta') }));
        }
      }
      return true;
    }
    if (path === '/api/spawn' || path.startsWith('/api/spawn/')) {
      // Abre uma sessão nova no app do Claude: roda código no computador, então a mesma trava das mensagens.
      const spawn = deps.spawn;
      if (!spawn) sendJson(res, 403, { error: tr('novo agente pelo escritório desligado') });
      else if (!trusted(req, 'spawn')) sendJson(res, 403, { error: denied(req, tr('agentes novos só são abertos pelo próprio computador (http://localhost)')) });
      else if (path === '/api/spawn' && isRead) sendJson(res, 200, { available: spawn.available(), mode: spawn.mode() });
      else if (path === '/api/spawn/folders') {
        if (!isRead) methodNotAllowed(res, 'GET');
        else (deps.spawnFolders ?? (async () => []))().then((folders) => sendJson(res, 200, { folders }), (err) => fail(res, err));
      } else if (path === '/api/spawn/attachments') {
        const store = deps.attachments;
        if (method !== 'POST') methodNotAllowed(res, 'POST');
        else if (!store) sendJson(res, 403, { error: tr('anexos desligados') });
        else
          readJson(req, ATTACHMENT_BODY_MAX)
            .then((body) => {
              const a = parseAttachment(body);
              if ('error' in a) return sendJson(res, 400, { error: a.error });
              const r = store.put(a);
              if ('error' in r) return sendJson(res, 429, { error: r.error });
              sendJson(res, 201, { id: r.id, name: a.name, size: a.data.length });
            })
            .catch((err) => fail(res, err));
      }
      else if (path === '/api/spawn' && method === 'POST') {
        readJson(req)
          .then((body) => {
            const r = spawn.submit(body);
            if ('spawn' in r) return sendJson(res, 201, r.spawn);
            sendJson(res, r.error === 'invalid' ? 400 : r.error === 'too-many' ? 429 : 409, { error: r.reason });
          })
          .catch((err) => fail(res, err));
      } else if (path !== '/api/spawn' && isRead) {
        const info = spawn.get(decodeURIComponent(path.slice('/api/spawn/'.length)));
        if (info) sendJson(res, 200, info);
        else sendJson(res, 404, { error: tr('pedido desconhecido') });
      } else methodNotAllowed(res, path === '/api/spawn' ? 'GET, POST' : 'GET');
      return true;
    }
    if (path === '/api/dictation' || path.startsWith('/api/dictation/')) {
      // Ditado do "Novo agente" e da caixa de mensagem: vale com qualquer uma das duas travas (o texto vira um pedido
      // ou uma mensagem, que continuam com a trava delas ao serem enviados).
      const dictation = deps.dictation;
      if (!dictation) sendJson(res, 403, { error: tr('ditado desligado') });
      else if (!trusted(req, 'spawn') && !trusted(req, 'messages')) {
        sendJson(res, 403, { error: denied(req, tr('o ditado só funciona pelo próprio computador (http://localhost)')) });
      }
      else if (path === '/api/dictation' && isRead) sendJson(res, 200, { available: dictation.available() });
      else if (path === '/api/dictation' && method === 'POST') {
        readJson(req, AUDIO_BODY_MAX)
          .then((body) => {
            const r = dictation.submit(body);
            if ('dictation' in r) return sendJson(res, 201, r.dictation);
            sendJson(res, r.error === 'invalid' ? 400 : r.error === 'too-many' ? 429 : 409, { error: r.reason });
          })
          .catch((err) => fail(res, err));
      } else if (path !== '/api/dictation' && isRead) {
        const info = dictation.get(decodeURIComponent(path.slice('/api/dictation/'.length)));
        if (info) sendJson(res, 200, info);
        else sendJson(res, 404, { error: tr('ditado desconhecido') });
      } else methodNotAllowed(res, path === '/api/dictation' ? 'GET, POST' : 'GET');
      return true;
    }
    if (path === '/api/deliveries' || path.startsWith('/api/deliveries/')) {
      // Entregas mostram a resposta inteira e arquivos do agente: a mesma trava do terminal.
      const deliveries = deps.deliveries;
      if (!deliveries) sendJson(res, 403, { error: tr('entregas desligadas (precisam do terminal: acesso local)') });
      else if (!isRead) methodNotAllowed(res, 'GET');
      else if (!trusted(req, 'terminal')) sendJson(res, 403, { error: denied(req, tr('as entregas só abrem pelo próprio computador (http://localhost)')) });
      else if (path === '/api/deliveries') deliveries.list().then((list) => sendJson(res, 200, { deliveries: list }), (err) => fail(res, err));
      else if (path.startsWith('/api/deliveries/file/')) {
        const att = deliveries.attachment(decodeURIComponent(path.slice('/api/deliveries/file/'.length)));
        if (!att) sendJson(res, 404, { error: tr('anexo desconhecido: atualize a lista de entregas') });
        else if (att.kind === 'capture') sendFile(res, att.data, att.type, att.name);
        else if (!deps.files) sendJson(res, 404, { error: tr('arquivos desligados') });
        else
          deps.files.get(att.path).then(
            (r) => ('data' in r ? sendFile(res, r.data, att.type, att.name) : sendJson(res, r.status, { error: r.error })),
            (err) => fail(res, err),
          );
      } else sendJson(res, 404, { error: tr('rota desconhecida') });
      return true;
    }
    if (path === '/api/host/files/poll' || path === '/api/host/files/ack') {
      // Só o auxiliar do host, pela porta local (nunca pela remota); fora do Docker, só pelo loopback.
      const files = deps.files;
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else if (!files) sendJson(res, 403, { error: tr('arquivos desligados') });
      else if (!trusted(req) || (!deps.inDocker && !isLoopbackAddress(req.socket.remoteAddress))) {
        sendJson(res, 403, { error: denied(req, tr('só o auxiliar do próprio computador')) });
      } else if (path === '/api/host/files/poll') {
        req.resume();
        hostWait(res, url, (ms, signal) => files.pollWait(ms, signal)).then((list) => list && sendJson(res, 200, { files: list }), (err) => fail(res, err));
      } else {
        readJson(req, 36 * 1024 * 1024)
          .then((body) => {
            files.ack(body);
            sendJson(res, 200, { ok: true });
          })
          .catch((err) => fail(res, err));
      }
      return true;
    }
    if (path === '/api/host/dictation/poll' || path === '/api/host/dictation/ack') {
      // Só o auxiliar do host, pela porta local (nunca pela remota); fora do Docker, só pelo loopback.
      const dictation = deps.dictation;
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else if (!dictation) sendJson(res, 403, { error: tr('ditado desligado') });
      else if (!trusted(req) || (!deps.inDocker && !isLoopbackAddress(req.socket.remoteAddress))) {
        sendJson(res, 403, { error: denied(req, tr('só o auxiliar do próprio computador')) });
      } else if (path === '/api/host/dictation/poll') {
        req.resume();
        hostWait(res, url, (ms, signal) => dictation.pollWait(ms, signal)).then((list) => list && sendJson(res, 200, { dictations: list }), (err) => fail(res, err));
      } else {
        readJson(req, 512 * 1024)
          .then((body) => {
            dictation.ack(body);
            sendJson(res, 200, { ok: true });
          })
          .catch((err) => fail(res, err));
      }
      return true;
    }
    if (path === '/api/host/spawn/poll' || path === '/api/host/spawn/ack') {
      // Só o auxiliar do host, pela porta local (nunca pela remota); fora do Docker, só pelo loopback.
      const spawn = deps.spawn;
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else if (!spawn) sendJson(res, 403, { error: tr('novo agente pelo escritório desligado') });
      else if (!trusted(req) || (!deps.inDocker && !isLoopbackAddress(req.socket.remoteAddress))) {
        sendJson(res, 403, { error: denied(req, tr('só o auxiliar do próprio computador')) });
      } else if (path === '/api/host/spawn/poll') {
        req.resume();
        sendJson(res, 200, { spawns: spawn.poll() });
      } else {
        readJson(req)
          .then((body) => {
            spawn.ack(body);
            sendJson(res, 200, { ok: true });
          })
          .catch((err) => fail(res, err));
      }
      return true;
    }
    if (isMessagesPath(path)) {
      // As mensagens entram na sessão como se você as tivesse digitado: a mesma trava (recurso ligado + Host local).
      if (!deps.messages) {
        sendJson(res, 403, {
          error: tr('mensagens pelo escritório desligadas: só funcionam com o FX Intelligence acessível apenas pelo próprio computador (e sem FX_MENSAGENS=0)'),
        });
      } else if (!trusted(req, 'messages')) {
        sendJson(res, 403, { error: denied(req, tr('mensagens só são mandadas pelo próprio computador (http://localhost ou http://127.0.0.1)')) });
      } else {
        deps.messages(req, res, path);
      }
      return true;
    }
    if (path.startsWith('/api/agents/')) {
      if (!isRead) {
        methodNotAllowed(res, 'GET');
        return true;
      }
      let id: string;
      try {
        id = decodeURIComponent(path.slice('/api/agents/'.length));
      } catch {
        sendJson(res, 400, { error: tr('id inválido') });
        return true;
      }
      const detail = office.detail(id);
      if (detail) sendJson(res, 200, detail);
      else sendJson(res, 404, { error: tr('agente não encontrado') });
      return true;
    }
    if (path === '/api/rooms/rename') {
      // Como o personagem: a mesma trava do terminal (bind local + Host local).
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else if (!deps.terminal) sendJson(res, 403, { error: tr('renomear salas desligado: só funciona com o FX Intelligence acessível apenas pelo próprio computador') });
      else if (!trusted(req)) sendJson(res, 403, { error: denied(req, tr('renomear salas só pelo próprio computador (http://localhost)')) });
      else
        readJson(req)
          .then((body) => {
            const b = body as { id?: unknown; name?: unknown };
            if (typeof b?.id !== 'string' || typeof b.name !== 'string') throw new HttpError(400, tr('esperado {id, name}'));
            const name = deps.renameRoom?.(b.id, b.name);
            if (name === undefined) throw new HttpError(404, tr('sala não encontrada'));
            sendJson(res, 200, { name });
          })
          .catch((err) => fail(res, err));
      return true;
    }
    if (path === '/api/projects') {
      if (!isRead) methodNotAllowed(res, 'GET');
      else if (!deps.projects) sendJson(res, 200, { projects: [] });
      else deps.projects().then((projects) => sendJson(res, 200, { projects }), (err) => fail(res, err));
      return true;
    }
    if (path === '/api/stats' || path.startsWith('/api/stats/')) {
      handleStatsRoute(req, res, url, deps.stats, sendJson);
      return true;
    }
    if (path === '/api/demo') {
      // Liga o modo demonstração para todo mundo: só pelo computador (o celular com login só vê o que foi liberado).
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else if (isRemote(req)) sendJson(res, 403, { error: tr('não liberado no acesso remoto (veja FX_REMOTE_ALLOW)') });
      else handleDemo(req, res).catch((err) => fail(res, err));
      return true;
    }
    if (path === '/api/updates') {
      if (!isRead) methodNotAllowed(res, 'GET');
      else sendJson(res, 200, { version: deps.version, ...(deps.updates?.status() ?? { state: 'off', available: false }) });
      return true;
    }
    if (path === '/api/updates/check') {
      // "Verificar agora": consulta o GitHub (no máximo uma vez a cada 30 s) e devolve o status novo.
      if (method !== 'POST') methodNotAllowed(res, 'POST');
      else {
        req.resume();
        const updates = deps.updates;
        if (!updates) sendJson(res, 200, { version: deps.version, state: 'off', available: false });
        else
          updates
            .check({ manual: true })
            .then((status) => sendJson(res, 200, { version: deps.version, ...status }))
            .catch((err) => fail(res, err));
      }
      return true;
    }
    if (deps.timeline?.(req, res, url)) return true;
    sendJson(res, 404, { error: tr('rota desconhecida') });
    return true;
  };
}
import type { AuditJournal } from '../audit/journal';
