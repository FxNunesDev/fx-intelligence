// Cliente do servidor do OpenCode (API v2, `opencode serve` 2.x): GETs de leitura e o stream SSE de /api/event. A fonte
// só observa: nunca manda pedido que ocupe o servidor (prompt, comando, permissão, interrupção).
import { tr } from '../../../shared/i18n';
import { normalizeModelVariants } from '../../../shared/model-normalize';
import { preparePromptDocuments } from '../../spawn/prompt-documents';
import { parsePromptImages } from '../../../shared/prompt-images';

/** Timeout dos GETs (o stream de eventos não tem: a fonte detecta a conexão parada pelo STALL_MS do readSse). */
const REQUEST_TIMEOUT_MS = 10_000;
/** Evento SSE maior que isto (sem fim de bloco) é tratado como erro: a conexão é refeita. */
const MAX_EVENT_CHARS = 8 * 1024 * 1024;

/** Sessão como o servidor a devolve (Session.Info; só os campos que a fonte usa). */
export interface OpenCodeSessionInfo {
  id: string;
  parentID?: string;
  title?: string;
  metadata?: Record<string, unknown>;
  model?: { id?: string; providerID?: string };
  /** Agente da sessão: build (executa) ou plan (read-only). */
  agent?: string;
  location?: { directory?: string };
  time?: { created?: number; updated?: number; archived?: number };
  /** Custo acumulado da sessão em dólares (o servidor já calcula pelo catálogo do modelo). */
  cost?: number;
  /** Tokens acumulados da sessão (o cache entra em `input` pela fonte). */
  tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } };
}

/** Modelo informado pelo catálogo do servidor. Campo `cost` ausente permanece desconhecido. */
export type OpenCodeCostInfo = { input?: number; output?: number; cache?: { read?: number; write?: number } } | Array<{ input?: number; output?: number; cache?: { read?: number; write?: number } }>;
export function normalizeOpenCodeCost(cost: OpenCodeCostInfo | undefined): { input?: number; output?: number; cache?: { read?: number; write?: number } } | undefined {
  if (!cost) return undefined;
  const rows = Array.isArray(cost) ? cost : [cost];
  if (!rows.length) return undefined;
  const values = (key: 'input' | 'output') => rows.map((row) => row[key]);
  const inputs = values('input'); const outputs = values('output');
  return {
    ...(inputs.every((v) => typeof v === 'number') ? { input: Math.max(...inputs as number[]) } : {}),
    ...(outputs.every((v) => typeof v === 'number') ? { output: Math.max(...outputs as number[]) } : {}),
    ...(rows.every((v) => typeof v.cache?.read === 'number') ? { cache: { read: Math.max(...rows.map((v) => v.cache!.read!)), ...(rows.every((v) => typeof v.cache?.write === 'number') ? { write: Math.max(...rows.map((v) => v.cache!.write!)) } : {}) } } : {}),
  };
}
export interface OpenCodeModelInfo {
  id: string;
  providerID: string;
  name: string;
  cost?: OpenCodeCostInfo;
  /** Variantes de raciocínio do modelo (low/high/max...), quando o catálogo informa. */
  variants?: string[];
  limit?: { context?: number; output?: number };
  capabilities?: { tools?: boolean; reasoning?: boolean; input?: string[]; output?: string[]; temperature?: boolean };
  time?: { released?: number };
  status?: string;
  family?: string;
}

/** Resposta HTTP que não é 2xx (o status basta para decidir; nada do corpo sai no log). */
export class OpenCodeHttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

/** O stream de eventos ficou mudo por tempo demais (conexão morta). */
export class OpenCodeStallError extends Error {
  constructor() {
    super('stall');
  }
}

export interface OpenCodeClientOptions {
  /** Origem do servidor (ex.: http://127.0.0.1:4096). */
  url: string;
  /** Senha do basic auth (usuário `opencode`); ausente = sem cabeçalho de autorização. */
  password?: string;
  fetch?: typeof fetch;
}

export class OpenCodeClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: OpenCodeClientOptions) {
    this.fetchImpl = opts.fetch ?? fetch;
  }

  /** Versão do servidor (GET /api/info, sem envelope). */
  async info(): Promise<{ version: string }> {
    const body = (await (await this.get('/api/info')).json()) as { version?: unknown };
    return { version: typeof body.version === 'string' ? body.version : '?' };
  }

  /** Ids das sessões com um turno rodando agora (GET /api/session/active: { data: { [id]: { type: 'running' } } }). */
  async activeIds(): Promise<string[]> {
    const body = (await (await this.get('/api/session/active')).json()) as { data?: Record<string, unknown> };
    return Object.keys(body.data ?? {});
  }

  /** As sessões mais novas (GET /api/session), da primeira página. */
  async recentSessions(limit: number): Promise<OpenCodeSessionInfo[]> {
    const body = (await (await this.get('/api/session', { limit: String(limit), order: 'desc' })).json()) as { data?: unknown };
    return Array.isArray(body.data) ? (body.data as OpenCodeSessionInfo[]) : [];
  }

  /** Uma sessão pelo id; undefined se o servidor não a conhece (404). */
  async session(id: string): Promise<OpenCodeSessionInfo | undefined> {
    try {
      const body = (await (await this.get(`/api/session/${encodeURIComponent(id)}`)).json()) as { data?: OpenCodeSessionInfo };
      return body.data;
    } catch (err) {
      if (err instanceof OpenCodeHttpError && err.status === 404) return undefined;
      throw err;
    }
  }

  /** Mensagens da sessão (para a tela de conversa). */
  async messages(sessionID: string, limit = 80): Promise<unknown[]> {
    const body = (await (await this.get(`/api/session/${encodeURIComponent(sessionID)}/message`, { limit: String(limit) })).json()) as { data?: unknown };
    return Array.isArray(body.data) ? body.data : [];
  }

  /** Cria uma sessão no diretório, com agente, modelo e metadados opcionais. */
  async createSession(input: { directory: string; title?: string; agent?: 'plan' | 'build'; model?: { id: string; providerID: string }; metadata?: Record<string, unknown> }): Promise<OpenCodeSessionInfo | undefined> {
    const body = (await (await this.request('POST', '/api/session', {
      ...(input.title ? { title: input.title } : {}),
      ...(input.agent ? { agent: input.agent } : {}),
      location: { directory: input.directory },
      ...(input.model ? { model: input.model } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
    })).json()) as { data?: OpenCodeSessionInfo };
    return body.data;
  }

  /**
   * Credenciais ativas guardadas pelo OpenCode (só para uso interno do servidor; a chave nunca é logada nem vai
   * para o snapshot). Devolve o valor bruto de cada credencial ativa do provedor pedido.
   */
  async credentialKey(integrationID: string): Promise<string | undefined> {
    const body = (await (await this.get('/api/credential')).json()) as unknown;
    const list = Array.isArray(body)
      ? body
      : body && typeof body === 'object' && Array.isArray((body as { data?: unknown }).data)
        ? ((body as { data: unknown[] }).data)
        : [];
    for (const raw of list) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const c = raw as Record<string, unknown>;
      if (c.integrationID !== integrationID || c.active === false) continue;
      const value = c.value && typeof c.value === 'object' && !Array.isArray(c.value) ? (c.value as Record<string, unknown>) : undefined;
      const key = value && typeof value.key === 'string' ? value.key.trim() : '';
      if (key) return key;
    }
    return undefined;
  }

  /** Responde um pedido de permissão do OpenCode: once (só este), always (sempre) ou reject (recusa). */
  async replyPermission(sessionID: string, requestID: string, reply: 'once' | 'always' | 'reject'): Promise<void> {
    await this.request(
      'POST',
      `/api/session/${encodeURIComponent(sessionID)}/permission/${encodeURIComponent(requestID)}/reply`,
      { reply },
    );
  }

  /** Provedores que o OpenCode tem configurados para este projeto (chaves/credenciais). */
  async providers(directory: string): Promise<string[]> {
    const body = (await (await this.get('/api/provider', { 'location[directory]': directory })).json()) as { data?: unknown };
    const list = Array.isArray(body.data) ? body.data : [];
    return list
      .map((value) => (value && typeof value === 'object' ? (value as Record<string, unknown>).id : undefined))
      .filter((id): id is string => typeof id === 'string');
  }

  /** Catálogo dinâmico de modelos do OpenCode no diretório do projeto selecionado. */
  async models(directory: string): Promise<OpenCodeModelInfo[]> {    const body = (await (await this.get('/api/model', { 'location[directory]': directory, types: 'chat' })).json()) as { data?: unknown } | unknown[];
    const list = Array.isArray(body) ? body : Array.isArray((body as { data?: unknown }).data) ? (body as { data: unknown[] }).data : [];
    return list.flatMap((value): OpenCodeModelInfo[] => {
      if (!value || typeof value !== 'object') return [];
      const model = value as Record<string, unknown>;
      if (typeof model.id !== 'string' || typeof model.providerID !== 'string') return [];
      const cost = normalizeOpenCodeCost(model.cost as OpenCodeCostInfo | undefined);
      const variants = normalizeModelVariants(model.variants);
      const limits = model.limit && typeof model.limit === 'object' ? model.limit as Record<string, unknown> : undefined;
      const limit = limits
        ? { ...(typeof limits.context === 'number' ? { context: limits.context } : {}), ...(typeof limits.output === 'number' ? { output: limits.output } : {}) }
        : undefined;
      const capsRaw = model.capabilities && typeof model.capabilities === 'object' ? model.capabilities as Record<string, unknown> : undefined;
      const inputModalities = Array.isArray(capsRaw?.input) ? (capsRaw.input as unknown[]).filter((v): v is string => typeof v === 'string') : [];
      const outputModalities = Array.isArray(capsRaw?.output) ? (capsRaw.output as unknown[]).filter((v): v is string => typeof v === 'string') : [];
      const capabilities = capsRaw
        ? {
            ...(typeof capsRaw.tools === 'boolean' ? { tools: capsRaw.tools } : {}),
            ...(typeof capsRaw.reasoning === 'boolean' ? { reasoning: capsRaw.reasoning } : {}),
            ...(inputModalities.length ? { input: inputModalities } : {}),
            ...(outputModalities.length ? { output: outputModalities } : {}),
          }
        : undefined;
      const timeRaw = model.time && typeof model.time === 'object' ? model.time as Record<string, unknown> : undefined;
      const time = typeof timeRaw?.released === 'number' ? { released: timeRaw.released } : undefined;
      return [{
        id: model.id, providerID: model.providerID, name: typeof model.name === 'string' ? model.name : model.id,
        ...(cost ? { cost } : {}), ...(variants.length ? { variants } : {}),
        ...(limit && Object.keys(limit).length ? { limit } : {}),
        ...(capabilities ? { capabilities } : {}),
        ...(time ? { time } : {}),
        ...(typeof model.status === 'string' ? { status: model.status } : {}),
        ...(typeof model.family === 'string' ? { family: model.family } : {}),
      }];
    });
  }

  /** Troca o modelo somente para as próximas chamadas da sessão escolhida. */
  async selectModel(sessionID: string, providerID: string, modelID: string): Promise<void> {
    await this.request('POST', `/api/session/${encodeURIComponent(sessionID)}/model`, { model: { id: modelID, providerID } });
  }

  /** Troca o agente da sessão (plan/build) a partir da próxima chamada do modelo. */
  async switchAgent(sessionID: string, agent: 'plan' | 'build'): Promise<void> {
    await this.request('POST', `/api/session/${encodeURIComponent(sessionID)}/agent`, { agent });
  }

  /** Envia a mensagem explicitamente escrita pelo usuário à sessão selecionada. */
  async prompt(sessionID: string, text: string, files?: Array<{ uri: string; name?: string; description?: string }>, variant?: string): Promise<void> {
    const parsed = parsePromptImages(files);
    if (!parsed) throw new Error(tr('Anexo ignorado: limite de tamanho excedido ou arquivo ilegível.'));
    const prepared = preparePromptDocuments(text, parsed);
    await this.request('POST', `/api/session/${encodeURIComponent(sessionID)}/prompt`, { text: prepared.text, ...(variant ? { variant } : {}), ...(prepared.images.length ? { files: prepared.images } : {}) });
  }

  /** Remove a sessão e todo o histórico dela (ação explícita do usuário). */
  async deleteSession(sessionID: string): Promise<void> {
    await this.request('DELETE', `/api/session/${encodeURIComponent(sessionID)}`);
  }

  /** Arquiva a sessão: sai do painel sem apagar o histórico. */
  async archiveSession(sessionID: string): Promise<void> {
    await this.request('PATCH', `/api/session/${encodeURIComponent(sessionID)}`, { archived: true });
  }

  /** Interrompe o turno em execução nesta sessão; o histórico fica intacto. */
  async interruptSession(sessionID: string): Promise<boolean> {
    const res = await this.request('POST', `/api/session/${encodeURIComponent(sessionID)}/interrupt`);
    const body = (await res.json().catch(() => ({}))) as { interrupted?: unknown };
    return body.interrupted !== false;
  }

  /** Abre o stream SSE de /api/event (resolve com o corpo quando o servidor responde). */
  async openEvents(signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const res = await this.get('/api/event', undefined, { signal, accept: 'text/event-stream', timeout: false });
    if (!res.body) throw new Error(tr('resposta sem corpo'));
    return res.body;
  }

  private async get(path: string, query?: Record<string, string>, o: { signal?: AbortSignal; accept?: string; timeout?: boolean } = {}): Promise<Response> {
    const url = new URL(path, this.opts.url);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
    const headers: Record<string, string> = { Accept: o.accept ?? 'application/json' };
    if (this.opts.password !== undefined) headers.Authorization = `Basic ${Buffer.from(`opencode:${this.opts.password}`).toString('base64')}`;
    const timeout = o.timeout === false ? undefined : AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = o.signal && timeout ? AbortSignal.any([o.signal, timeout]) : (o.signal ?? timeout);
    const res = await this.fetchImpl(url, { headers, ...(signal ? { signal } : {}) });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new OpenCodeHttpError(res.status);
    }
    return res;
  }

  private async request(method: 'POST' | 'DELETE' | 'PATCH', path: string, body?: unknown): Promise<Response> {
    const url = new URL(path, this.opts.url);
    const headers: Record<string, string> = { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) };
    if (this.opts.password !== undefined) headers.Authorization = `Basic ${Buffer.from(`opencode:${this.opts.password}`).toString('base64')}`;
    const res = await this.fetchImpl(url, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new OpenCodeHttpError(res.status);
    }
    return res;
  }
}

/**
 * Lê um stream SSE e chama `onEvent` com o JSON de cada `data:` (comentários, como o heartbeat, e linhas `event:`/`id:`
 * são ignorados; JSON inválido também). Resolve quando o stream acaba; lança se ficar mudo por `stallMs`.
 */
export async function readSse(body: ReadableStream<Uint8Array>, onEvent: (data: unknown) => void, stallMs: number): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const chunk = await readWithStall(reader, stallMs);
      if (chunk.done) return;
      buf += decoder.decode(chunk.value, { stream: true }).replace(/\r\n?/g, '\n');
      let end: number;
      while ((end = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, end);
        buf = buf.slice(end + 2);
        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, ''))
          .join('\n');
        if (!data) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          continue;
        }
        onEvent(parsed);
      }
      if (buf.length > MAX_EVENT_CHARS) throw new Error(tr('evento grande demais'));
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
}

async function readWithStall(reader: ReadableStreamDefaultReader<Uint8Array>, stallMs: number): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = reader.read();
  // Se o stall ganhar a corrida, a leitura pendente é descartada com o cancel do finally de readSse.
  read.catch(() => undefined);
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new OpenCodeStallError()), stallMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([read, stalled]);
  } finally {
    clearTimeout(timer);
  }
}
