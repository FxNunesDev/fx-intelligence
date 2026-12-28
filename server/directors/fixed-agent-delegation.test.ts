// Diretor -> agente fixo -> retorno, com WorkerManager, lista, runner e entrega reais.
// Só o modelo do diretor e o processo do Worker são simulados.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FixedAgentRecord } from '../fixed-agents';
import { WorkerManager } from '../workers/manager';
import { startHandoffRunner, type HandoffContext, type HandoffDispatchInput } from './handoff-runner';
import { DirectorInbox } from './inbox';
import { buildHandoffRoster, handoffRosterText } from './roster';
import { DirectorStore } from './store';
import { sendToFixedAgent } from './worker-delivery';

const PROJECT = 'C:\\Rede\\sigma_reverse';
const LIMIT = 'You’ve hit your usage limit. Upgrade to Pro, visit https://chatgpt.com/settings/usage to purchase more credits or try again at 6:21 PM.';
const REVIEW_LIMIT = 'exec_command failed: Rejected("Automatic approval review failed: ' + LIMIT + '")';
const at = (hour: number, minute: number, day = 27) => new Date(2026, 11, day, hour, minute).getTime();
const roots: string[] = [];
const stops: Array<() => void> = [];

beforeEach(() => { vi.useFakeTimers({ now: at(17, 30) }); });
afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function office(files?: { directors: string; inbox: string }) {
  const root = await mkdtemp(join(tmpdir(), 'fx-fixo-'));
  roots.push(root);
  const manager = new WorkerManager(join(root, 'workers.json'));
  manager.setGateway({ available: true, url: 'https://fx.ts.net' });
  const pair = manager.createPair({ id: 'n1', name: 'SRV', address: '100.100.1.2', dnsName: 'fx.ts.net' });
  const paired = manager.pair({ code: pair.code, nodeId: 'n1', name: 'SRV', os: 'Windows', version: '1.1.110' }, '100.100.1.2')!;
  const pc = paired.workerId;
  const beat = () => manager.heartbeat(manager.authenticate(pc, paired.token, '100.100.1.2')!, { version: '1.1.110', opencode: '2.6.4' });
  beat();
  const fernanda = manager.addTask(pc, { project: PROJECT, prompt: 'x', title: 'Notas JSL', state: 'idle', engine: 'codex', mode: 'build', agentName: 'Fernanda', sessionId: 'thread-fernanda' });
  const joao = manager.addTask(pc, { project: 'C:\\LojaApp', prompt: 'x', title: 'Loja', state: 'idle', engine: 'opencode', mode: 'build', agentName: 'João', sessionId: 'ses_joao' });
  const colega = manager.addTask(pc, { project: PROJECT, prompt: 'x', title: 'Outra', state: 'idle', engine: 'opencode', mode: 'plan', agentName: 'Fábio', sessionId: 'ses_fabio' });
  const fixo = (name: string, taskId: string, project: string): FixedAgentRecord => ({ id: name, name, pc, project,
    direct: { kind: 'fx', workerId: pc, taskId }, createdAt: 1, updatedAt: 1 });
  const fixed = [fixo('Fernanda', fernanda.id, PROJECT), fixo('João', joao.id, 'C:\\LojaApp')];
  const paths = files ?? { directors: join(root, 'directors.json'), inbox: join(root, 'inbox.json') };
  const store = new DirectorStore(paths.directors);
  const created = store.create({ pc, pcName: 'SRV', name: 'ORION', engine: 'claude', modelID: 'sonnet', effort: 'medium',
    mode: 'plan', directory: 'C:\\Rede', ref: { kind: 'fx', workerId: pc, taskId: 'coordenador' } });
  if (!created.ok) throw new Error(created.error);
  const inbox = new DirectorInbox(paths.inbox);
  const seen: HandoffContext[] = [];
  const dispatched: HandoffDispatchInput[] = [];
  const roster = () => {
    const worker = manager.list().find(item => item.id === pc)!;
    return buildHandoffRoster(store.get(pc)!, { directors: store.list(), fixed, localAgents: [], workerTasks: manager.allTasksFor(pc),
      worker: { name: 'SRV', status: worker.status }, locations: [] });
  };
  const run = (stores = store) => {
    const stop = startHandoffRunner({ inbox, directors: stores, roster, warn: () => {},
      execute: async (_director, _item, context) => {
        seen.push(context);
        const target = context.roster.find(entry => entry.targetName === 'Fernanda') ?? context.roster[0];
        return 'Vou encaminhar.\n```delegacao\n' + JSON.stringify({ alvo: target.key, projeto: target.projectName, instrucao: 'Tentar de novo o envio das notas.' }) + '\n```';
      },
      dispatch: async input => {
        dispatched.push(input);
        await sendToFixedAgent(manager, { directorName: input.director.name, agentName: input.target.targetName, taskId: input.target.taskId!,
          delegationId: input.delegationId, trace: input.trace, target: input.target, instruction: input.instruction, prompt: input.instruction,
          mode: input.mode, update: input.update });
        return { started: true };
      } });
    stops.push(stop);
    return stop;
  };
  let turn = 0;
  return { manager, pc, fernanda, joao, colega, store, inbox, seen, dispatched, roster, run, beat, paths, fixed,
    ask: (text: string, extra = {}) => inbox.put(pc, { id: 'pedido' + ++turn, text, createdAt: Date.now(), status: 'pending', recorded: false, ...extra }),
    fail: (message: string, taskId = fernanda.id) => manager.event(pc, { taskId, kind: 'provider_error', text: message, errorType: 'codex.error', errorMessage: message, engine: 'codex' }),
    thread: () => store.get(pc)!.thread.map(message => message.text),
    delegation: () => store.get(pc)!.delegations.at(-1),
    /** Faz o papel do Worker: confirma o comando e devolve a sessão. */
    accept: async () => {
      const [command] = await manager.poll(pc, 0);
      if (command) manager.respond(command.id, { ok: true, sessionId: 'thread-fernanda' });
      await vi.advanceTimersByTimeAsync(50);
      return command;
    },
    wait: async (ms: number) => { for (let left = ms; left > 0; left -= 10_000) { beat(); await vi.advanceTimersByTimeAsync(Math.min(left, 10_000)); } },
  };
}
const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');

it('agente fixo que falhou continua na lista, com o motivo; agente comum com falha não polui a lista', async () => {
  const fx = await office();
  fx.fail('Falha qualquer no Codex');
  fx.manager.event(fx.pc, { taskId: fx.colega.id, kind: 'error', text: 'quebrou' });
  const names = fx.roster().map(target => target.targetName);
  expect(names).toContain('Fernanda');
  expect(names).not.toContain('Fábio');
  expect(handoffRosterText(fx.roster())).toMatch(/nome: Fernanda.*ocioso, pode receber nova tentativa.*Falha qualquer no Codex/);
});

it('ponta a ponta: MANDA A FERNANDA TENTAR DE NOVO entra na conversa real dela e o retorno chega ao diretor', async () => {
  const fx = await office();
  fx.fail('Falha qualquer no Codex');
  fx.run();
  fx.ask('MANDA A FERNANDA TENTAR DE NOVO');
  await fx.wait(2_100);
  expect(fx.seen[0].roster.map(target => target.targetName)).toEqual(['Fernanda']);
  const command = await fx.accept();
  expect(command).toMatchObject({ kind: 'prompt', payload: { taskId: fx.fernanda.id, sessionId: 'thread-fernanda', engine: 'codex' } });
  expect(fx.manager.task(fx.fernanda.id)!.events.at(-1)!.text).toContain('[DELEGAÇÃO DA DIRETORIA · ORION]');
  fx.manager.event(fx.pc, { taskId: fx.fernanda.id, kind: 'state', text: 'working', engine: 'codex' });
  fx.manager.event(fx.pc, { taskId: fx.fernanda.id, kind: 'answer', engine: 'codex', text: Buffer.from('FX_STATUS=OK\nResumo: notas conferidas.').toString('base64') });
  fx.manager.event(fx.pc, { taskId: fx.fernanda.id, kind: 'state', text: 'idle', engine: 'codex' });
  await fx.wait(2_000);
  expect(fx.delegation()).toMatchObject({ status: 'done', taskId: fx.fernanda.id });
  expect(fx.store.get(fx.pc)!.thread.at(-1)).toMatchObject({ role: 'agent', author: 'Fernanda', text: 'Resumo: notas conferidas.' });
  expect(fx.inbox.list(fx.pc)).toHaveLength(0);
});

it('a falha antiga não aparece como resultado enquanto o Worker aceita o pedido novo', async () => {
  const fx = await office();
  fx.fail('Falha qualquer no Codex');
  fx.run();
  fx.ask('MANDA A FERNANDA TENTAR DE NOVO');
  await fx.wait(2_100);
  // O Worker ainda não respondeu: a aba do navegador lê este estado e não pode ver a falha anterior.
  expect(fx.manager.task(fx.fernanda.id)).toMatchObject({ state: 'starting' });
  expect(fx.manager.task(fx.fernanda.id)!.error).toBeUndefined();
  expect(fx.manager.task(fx.fernanda.id)!.providerError).toBeUndefined();
});

it('se o Worker recusar o pedido, o estado e a falha anteriores voltam', async () => {
  const fx = await office();
  fx.fail('Falha qualquer no Codex');
  fx.run();
  fx.ask('MANDA A FERNANDA TENTAR DE NOVO');
  await fx.wait(2_100);
  const [command] = await fx.manager.poll(fx.pc, 0);
  fx.manager.respond(command.id, { ok: false, error: 'Worker recusou.' });
  await fx.wait(1_000);
  expect(fx.manager.task(fx.fernanda.id)).toMatchObject({ state: 'failed', error: 'Falha qualquer no Codex' });
  expect(fx.delegation()).toMatchObject({ status: 'failed', error: expect.stringContaining('Worker recusou') });
});

it('sem cota: guarda na fila até a hora informada, envia sozinho uma vez e só à Fernanda', async () => {
  const fx = await office();
  fx.fail(REVIEW_LIMIT);
  expect(handoffRosterText(fx.roster())).toMatch(/nome: Fernanda.*SEM COTA.*volta às 18:21/);
  fx.run();
  fx.ask('MANDA A FERNANDA TENTAR DE NOVO');
  await fx.wait(5_000);
  expect(fx.dispatched).toHaveLength(0);
  expect(fx.delegation()).toMatchObject({ status: 'queued', targetName: 'Fernanda', resumeAt: at(18, 22) });
  expect(fx.thread().at(-1)).toMatch(/Fernanda está sem cota.*18:21.*na fila.*18:22/);
  await fx.wait(at(18, 21) - Date.now());
  expect(fx.dispatched).toHaveLength(0);
  await fx.wait(65_000);
  expect(fx.dispatched.map(input => input.target.taskId)).toEqual([fx.fernanda.id]);
  expect((await fx.accept())?.payload).toMatchObject({ taskId: fx.fernanda.id });
  expect(fx.delegation()?.status).toBe('working');
});

it('a cota é da conta: a falha de um agente Codex vale para outro, e uma resposta posterior libera', async () => {
  const fx = await office();
  const helena = fx.manager.addTask(fx.pc, { project: PROJECT, prompt: 'x', title: 'Teste', state: 'idle', engine: 'codex', agentName: 'Helena' });
  fx.fail(LIMIT, helena.id);
  const state = (name: string) => fx.roster().find(target => target.targetName === name)?.availability?.kind;
  expect(state('Fernanda')).toBe('quota');
  expect(state('João')).toBeUndefined();
  await fx.wait(1_000);
  fx.manager.event(fx.pc, { taskId: fx.fernanda.id, kind: 'answer', engine: 'codex', text: 'b2s=' });
  expect(state('Fernanda')).toBeUndefined();
});

it.each([
  ['ocupada', (fx: Awaited<ReturnType<typeof office>>) => { fx.manager.updateTask(fx.fernanda.id, { state: 'working' }); }, /está em outro turno agora/],
  ['arquivada', (fx: Awaited<ReturnType<typeof office>>) => { fx.manager.archiveTask(fx.fernanda.id); }, /arquivada ou removida/],
  ['desconectada', () => { vi.setSystemTime(Date.now() + 10 * 60_000); }, /FX Worker de SRV está desconectado/],
])('agente nomeada %s: devolve o motivo real sem consultar o modelo nem trocar de agente', async (_name, arrange, reason) => {
  const fx = await office();
  arrange(fx);
  fx.run();
  fx.ask('MANDA A FERNANDA TENTAR DE NOVO');
  await vi.advanceTimersByTimeAsync(2_100);
  expect(fx.thread().at(-1)).toMatch(reason);
  expect(fx.seen).toHaveLength(0);
  expect(fx.store.get(fx.pc)!.delegations).toHaveLength(0);
});

it('não troca a agente nomeada quando o pedido cita o projeto de outro', async () => {
  const fx = await office();
  fx.run();
  fx.ask('Mande a Fernanda corrigir a tela no projeto LojaApp');
  await fx.wait(2_100);
  expect(fx.thread().at(-1)).toMatch(/Fernanda cuida de sigma_reverse.*LojaApp.*Nenhuma tarefa foi enviada/i);
  expect(fx.store.get(fx.pc)!.delegations).toHaveLength(0);
});

it('cota que acaba antes de qualquer ação volta para a fila; depois de agir, falha com aviso e não repete', async () => {
  const fx = await office();
  fx.run();
  fx.ask('MANDA A FERNANDA TENTAR DE NOVO');
  await fx.wait(2_100);
  await fx.accept();
  fx.fail(LIMIT);
  await fx.wait(1_500);
  expect(fx.delegation()).toMatchObject({ status: 'queued', resumeAt: at(18, 22), queueAttempts: 1 });
  await fx.wait(at(18, 22) - Date.now() + 4_000);
  await fx.accept();
  fx.manager.event(fx.pc, { taskId: fx.fernanda.id, kind: 'activity', engine: 'codex', text: 'Ferramenta: shell — salvar nota' });
  fx.fail(LIMIT.replace('6:21', '11:30'));
  await fx.wait(1_500);
  expect(fx.delegation()).toMatchObject({ status: 'failed', error: expect.stringMatching(/Volta às 23:30.*já tinha começado a agir/) });
  await fx.wait(10_000);
  expect(fx.dispatched).toHaveLength(2);
});

it('a fila sobrevive ao reinício, pode ser cancelada e expira em vez de executar pedido velho', async () => {
  const fx = await office();
  fx.fail(LIMIT);
  const stop = fx.run();
  fx.ask('MANDA A FERNANDA TENTAR DE NOVO');
  await fx.wait(2_100);
  stop();
  const reopened = new DirectorStore(fx.paths.directors);
  expect(reopened.get(fx.pc)!.delegations[0]).toMatchObject({ status: 'queued', resumeAt: at(18, 22) });
  vi.setSystemTime(at(12, 0, 28));
  fx.beat();
  fx.run(reopened);
  await vi.advanceTimersByTimeAsync(2_100);
  expect(reopened.get(fx.pc)!.delegations[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('tempo demais') });
  expect(fx.dispatched).toHaveLength(0);

  const other = await office();
  other.fail(LIMIT.replace('6:21 PM', '3:00 PM'));
  other.run();
  other.ask('MANDA A FERNANDA TENTAR DE NOVO');
  await other.wait(2_100);
  expect(other.store.updateDelegation(other.pc, other.delegation()!.id, { status: 'cancelled' })).toBeTruthy();
  await other.wait(at(15, 5, 28) - Date.now());
  expect(other.dispatched).toHaveLength(0);
});

it('não guarda na fila um pedido com anexo, para não enviá-lo incompleto', async () => {
  const fx = await office();
  fx.fail(LIMIT);
  fx.run();
  expect(fx.ask('MANDA A FERNANDA LER A IMAGEM', { files: [{ uri: png, name: 'a.png' }] })).toBeTruthy();
  await fx.wait(2_100);
  expect(fx.thread().at(-1)).toMatch(/não guarda anexos/);
  expect(fx.store.get(fx.pc)!.delegations).toHaveLength(0);
});
