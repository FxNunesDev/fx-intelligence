import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountsService } from '../accounts/service';
import { setQuiet } from '../log';
import { NameStore } from '../model/names';
import { Office } from '../model/office';
import { tempDir } from '../test/fixtures';
import { createApiHandler, type ApiDeps } from './app';
import { Hub } from './sse';
import { DirectorStore } from '../directors/store';

setQuiet(true);

const roots: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of roots.splice(0)) cleanup();
});

async function start(opencode: NonNullable<ApiDeps['opencode']>, extra: Partial<ApiDeps> = {}): Promise<{ base: string }> {
  const tmp = tempDir();
  const dir = join(tmp.dir, '.claude');
  mkdirSync(join(dir, 'sessions'), { recursive: true });
  const late: { office?: Office } = {};
  const accounts = new AccountsService({ dirs: [dir], home: tmp.dir, env: {}, onChange: () => late.office?.markDirty() });
  const office = new Office({
    names: new NameStore(null),
    version: '9.9.9',
    startedAt: Date.now(),
    accounts: (s) => accounts.list(s),
    sources: () => [],
    accountName: () => undefined,
  });
  late.office = office;
  const hub = new Hub(office, { throttleMs: 10 });
  hub.start();
  const api = createApiHandler({ office, hub, accounts, sources: () => [], version: '9.9.9', inDocker: false, opencode, ...extra });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!api(req, res, url)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    }
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  roots.push(() => {
    hub.stop();
    server.closeAllConnections();
    server.close();
    tmp.cleanup();
  });
  return { base: `http://127.0.0.1:${port}` };
}

function fakeOpenCode(models: Awaited<ReturnType<NonNullable<ApiDeps['opencode']>['models']>>): NonNullable<ApiDeps['opencode']> {
  return {
    models: async () => models,
    providers: async () => ['opencode', 'deepseek'],
    selectModel: async () => undefined,
    switchAgent: async () => undefined,
    prompt: async () => undefined,
    messages: async () => [],
    sessionInfo: async () => undefined,
    createSession: async () => ({ id: 'ses_test' }),
    deleteSession: async () => undefined,
    archiveSession: async () => undefined,
    interruptSession: async () => true,
  };
}

const freeModels = Array.from({ length: 16 }, (_, index) => ({
  id: `free-${index}`, providerID: 'opencode', name: `Grátis ${index}`, cost: { input: 0, output: 0 }, status: 'active', type: 'chat' as const,
  capabilities: { tools: true, input: ['text'] },
}));
const catalog = [
  ...freeModels,
  { id: 'deepseek-flash', providerID: 'deepseek', name: 'DeepSeek Pago', cost: { input: 0.15, output: 0.6 }, status: 'active', type: 'chat' as const, capabilities: { tools: true, input: ['text'] } },
  { id: 'sem-preco', providerID: 'opencode', name: 'Sem preço', status: 'active', type: 'chat' as const, capabilities: { tools: true, input: ['text'] } },
];

describe('API de modelos OpenCode', () => {
  it('diretoria valida catálogo e vincula consentimento ao modelo pago selecionado', async () => {
    const directors = new DirectorStore();
    const { base } = await start(fakeOpenCode(catalog), { directors });
    const director = { pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'opencode', directory: 'C:\\proj',
      modelID: 'deepseek-flash', providerID: 'deepseek', effort: 'default', ref: { kind: 'local-opencode', sessionId: 'ses_test' } };
    const request = (url: string, method: string, body: unknown) => fetch(`${base}${url}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    expect((await request('/api/directors', 'POST', director)).status).toBe(403);
    expect((await request('/api/directors', 'POST', { ...director, paidApproved: true })).status).toBe(200);
    expect(directors.get('local')?.paidApproved).toBe(true);
    expect((await request('/api/directors/local', 'PATCH', { modelID: 'sem-preco', providerID: 'opencode', paidApproved: true })).status).toBe(403);
    expect((await request('/api/directors/local', 'PATCH', { modelID: 'free-0', providerID: 'opencode' })).status).toBe(200);
    expect(directors.get('local')?.paidApproved).toBeUndefined();
    expect((await request('/api/directors/local', 'PATCH', { modelID: 'deepseek-flash', providerID: 'deepseek' })).status).toBe(403);
  });

  it('lista todos os gratuitos elegíveis sem teto e mantém pago e preço desconhecido separados', async () => {
    const { base } = await start(fakeOpenCode(catalog));
    const res = await fetch(`${base}/api/opencode/models?directory=${encodeURIComponent('C:\\proj')}`);
    expect(res.status).toBe(200);
    const body = await res.json() as { models: Array<{ id: string; free: boolean; price: string }> };
    expect(body.models.filter((model) => model.price === 'free')).toHaveLength(16);
    expect(body.models.filter((model) => model.price === 'paid').map((model) => model.id)).toEqual(['deepseek-flash']);
    expect(body.models.filter((model) => model.price === 'unknown').map((model) => model.id)).toEqual(['sem-preco']);
    expect(body.models.find((model) => model.id === 'free-15')?.free).toBe(true);
  });

  it('traduz 401 retornado pelo OpenCode sem esconder atrás de 503', async () => {
    const fake = fakeOpenCode(catalog);
    fake.models = async () => { throw Object.assign(new Error('HTTP 401'), { status: 401 }); };
    const { base } = await start(fake);
    const res = await fetch(`${base}/api/opencode/models?directory=${encodeURIComponent('C:\\proj')}`);
    expect(res.status).toBe(401);
    const body = await res.json() as { error: string; providerError: { kind: string; status: number } };
    expect(body.providerError).toMatchObject({ kind: 'auth', status: 401 });
    expect(body.error).toContain('401');
  });

  it('diagnostica 503 do OpenCode com mensagem de serviço indisponível/iniciando', async () => {
    const fake = fakeOpenCode(catalog);
    fake.models = async () => { throw Object.assign(new Error('HTTP 503'), { status: 503 }); };
    const { base } = await start(fake);
    const res = await fetch(`${base}/api/opencode/models?directory=${encodeURIComponent('C:\\proj')}`);
    expect(res.status).toBe(503);
    const body = await res.json() as { error: string; providerError: { kind: string; status: number } };
    expect(body.providerError).toMatchObject({ kind: 'unavailable', status: 503 });
    expect(body.error).toContain('503');
  });

  it('início local exige modelo disponível e bloqueia pago sem autorização e preço desconhecido', async () => {
    const fake = fakeOpenCode(catalog);
    let created = 0;
    fake.createSession = async () => { created += 1; return { id: `ses_${created}` }; };
    const { base } = await start(fake);
    const startLocal = (body: unknown) => fetch(`${base}/api/conversations/local/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect((await startLocal({ directory: 'C:\\proj', model: { id: 'free-0', providerID: 'opencode' } })).status).toBe(200);
    expect((await startLocal({ directory: 'C:\\proj', model: { id: 'deepseek-flash', providerID: 'deepseek' } })).status).toBe(403);
    expect((await startLocal({ directory: 'C:\\proj', model: { id: 'deepseek-flash', providerID: 'deepseek' }, paidApproved: true })).status).toBe(200);
    expect((await startLocal({ directory: 'C:\\proj', model: { id: 'sem-preco', providerID: 'opencode' } })).status).toBe(403);
    const missing = await startLocal({ directory: 'C:\\proj', model: { id: 'modelo-removido', providerID: 'opencode' } });
    expect(missing.status).toBe(400);
    expect((await missing.json() as { error: string }).error).toMatch(/não está mais disponível/);
    expect(created).toBe(2);
  });

  it('sessão isolada da Diretoria herda o modelo pago em uso pelo agente de origem', async () => {
    const fake = fakeOpenCode(catalog);
    const createdInputs: Array<Record<string, unknown>> = [];
    fake.createSession = async (input) => {
      createdInputs.push(input as unknown as Record<string, unknown>);
      return { id: `ses_${createdInputs.length}` };
    };
    fake.sessionInfo = async (sessionId) => sessionId === 'ses_origem'
      ? { id: sessionId, model: { id: 'deepseek-flash', providerID: 'deepseek' } }
      : undefined;
    const { base } = await start(fake);
    const res = await fetch(`${base}/api/conversations/local/start`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        directory: 'C:\\proj', title: 'Diretoria: Isabela', agent: 'build',
        delegation: true, sourceSessionId: 'ses_origem',
      }),
    });
    expect(res.status).toBe(200);
    expect(createdInputs[0]).toMatchObject({
      directory: 'C:\\proj', model: { id: 'deepseek-flash', providerID: 'deepseek' },
      metadata: { fx: 'delegation' },
    });
    // Sem fonte explícita, a conversa comum continua sem escolher modelo pago sozinha.
    const plain = await fetch(`${base}/api/conversations/local/start`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ directory: 'C:\\proj' }),
    });
    expect(plain.status).toBe(200);
    expect(createdInputs[1]).toMatchObject({ model: { id: 'free-0', providerID: 'opencode' } });
  });

  it('cacheia o catálogo local por diretório e não repete a consulta lenta ao OpenCode', async () => {
    const fake = fakeOpenCode(catalog);
    let calls = 0;
    fake.models = async () => { calls += 1; return catalog; };
    const { base } = await start(fake);
    const url = `${base}/api/opencode/models?directory=${encodeURIComponent('C:\\proj')}`;
    const first = await fetch(url);
    const second = await fetch(url);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const body = await second.json() as { models: Array<{ id: string; price: string }> };
    expect(body.models.filter((model) => model.price === 'free')).toHaveLength(16);
    expect(calls).toBe(1);
  });

  it('usa o catálogo do heartbeat do Worker sem enfileirar o comando lento de modelos', async () => {
    const models = [
      { id: 'opencode-free', providerID: 'opencode', name: 'Free', cost: { input: 0, output: 0 }, free: true, price: 'free' as const },
      { id: 'z-ai/glm-5.3:free', providerID: 'openrouter', name: 'OpenRouter Free', cost: { input: 0, output: 0 }, free: true, price: 'free' as const },
      { id: 'deepseek-flash', providerID: 'deepseek', name: 'DeepSeek Pago', cost: { input: 0.15, output: 0.6 }, free: false, price: 'paid' as const },
    ];
    const worker = { id: 'w1', name: 'PC Teste', status: 'online', lastSeen: Date.now(), currentTasks: [], models, modelsAt: Date.now() };
    const enqueue = vi.fn(async () => ({ ok: true, models: catalog }));
    const workers = { list: () => [worker], enqueue } as unknown as NonNullable<ApiDeps['workers']>;
    const { base } = await start(fakeOpenCode(catalog), { workers });
    const res = await fetch(`${base}/api/fx-workers/w1/models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ directory: 'C:\\proj' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { models: Array<{ id: string; providerID: string; price: string }>; cached?: boolean };
    expect(body.cached).toBe(true);
    expect(new Set(body.models.filter((model) => model.price === 'free').map((model) => `${model.providerID}/${model.id}`))).toEqual(new Set(['opencode/opencode-free', 'openrouter/z-ai/glm-5.3:free']));
    expect(body.models.filter((model) => model.price === 'paid').map((model) => model.id)).toEqual(['deepseek-flash']);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('sem catálogo recente no heartbeat, consulta o Worker e mantém curadoria/normalização', async () => {
    const worker = { id: 'w1', name: 'PC Teste', status: 'online', lastSeen: Date.now(), currentTasks: [], modelsAt: 0, models: [] };
    const enqueue = vi.fn(async (_workerId: string, _kind: string, _payload: Record<string, unknown>) => ({ ok: true, models: catalog }));
    const workers = { list: () => [worker], enqueue } as unknown as NonNullable<ApiDeps['workers']>;
    const { base } = await start(fakeOpenCode(catalog), { workers });
    const res = await fetch(`${base}/api/fx-workers/w1/models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ directory: 'C:\\proj' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { models: Array<{ price: string }>; cached?: boolean };
    expect(body.models.filter((model) => model.price === 'free')).toHaveLength(16);
    expect(body.cached).toBeUndefined();
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0]?.[1]).toBe('models');
  });
});
