import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TailnetStatus } from '../tailnet/status';
import type { WorkerGateway } from './gateway';
import type { GatewayStatus, WorkerManager } from './manager';
import { superviseWorkerGateway } from './gateway-supervisor';

function tailnetAt(address: string, dnsName = 'pc.tail.ts.net'): () => Promise<TailnetStatus> {
  return async () => ({
    available: true, state: 'running', checkedAt: 0,
    self: { id: 'self', name: 'pc', dnsName, addresses: [address], online: true, self: true },
    peers: [],
  });
}

function fakeGateway(address = '100.64.0.10', dnsName = 'pc.tail.ts.net'): WorkerGateway {
  return {
    server: { listening: true },
    address,
    dnsName,
    close: vi.fn(async () => undefined),
    status: () => ({ available: true, url: `https://${dnsName}:4752` }),
  } as unknown as WorkerGateway;
}

function capture(): { manager: WorkerManager; states: GatewayStatus[] } {
  const states: GatewayStatus[] = [];
  return { states, manager: { setGateway: (value: GatewayStatus) => states.push(value) } as unknown as WorkerManager };
}

afterEach(() => { vi.useRealTimers(); });

describe('superviseWorkerGateway', () => {
  it('repete com backoff quando o Tailscale ainda não tem o endereço no boot', async () => {
    vi.useFakeTimers();
    const { manager, states } = capture();
    let attempts = 0;
    const start = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('listen EADDRNOTAVAIL: address not available 100.64.0.10:4752');
      return fakeGateway();
    });

    const supervisor = superviseWorkerGateway({
      manager, dataDir: 'C:/dados', tailnet: tailnetAt('100.64.0.10'), start: start as never,
      now: () => 1_000, retryBaseMs: 1_000, retryMaxMs: 4_000, checkMs: 60_000,
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(start).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toMatchObject({ available: false, attempts: 1, nextRetryAt: 2_000 });
    expect(states.at(-1)?.message).toContain('EADDRNOTAVAIL');

    await vi.advanceTimersByTimeAsync(1_000);

    expect(start).toHaveBeenCalledTimes(2);
    expect(states.at(-1)).toMatchObject({ available: true, attempts: 2, url: 'https://pc.tail.ts.net:4752' });
    supervisor.stop();
  });

  it('limita o backoff ao máximo configurado', async () => {
    vi.useFakeTimers();
    const { manager, states } = capture();
    const start = vi.fn(async () => { throw new Error('Tailscale parado'); });
    let clock = 0;
    const advance = async (ms: number) => { clock += ms; await vi.advanceTimersByTimeAsync(ms); };

    const supervisor = superviseWorkerGateway({
      manager, dataDir: 'C:/dados', tailnet: tailnetAt('100.64.0.10'), start: start as never,
      now: () => clock, retryBaseMs: 1_000, retryMaxMs: 2_000, checkMs: 60_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    await advance(1_000);
    await advance(2_000);
    await advance(2_000);

    expect(start).toHaveBeenCalledTimes(4);
    expect(states.at(-1)?.nextRetryAt).toBe(7_000);
    supervisor.stop();
  });

  it('religa quando o endereço Tailscale muda', async () => {
    vi.useFakeTimers();
    const { manager, states } = capture();
    let current = '100.64.0.10';
    const tailnet = async () => tailnetAt(current)();
    const first = fakeGateway();
    const second = fakeGateway('100.64.0.11');
    let calls = 0;
    const start = vi.fn(async () => {
      calls += 1;
      return calls === 1 ? first : second;
    });

    const supervisor = superviseWorkerGateway({
      manager, dataDir: 'C:/dados', tailnet: tailnet as never, start: start as never,
      retryBaseMs: 1_000, retryMaxMs: 4_000, checkMs: 5_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toMatchObject({ available: true, attempts: 1 });

    current = '100.64.0.11';
    await vi.advanceTimersByTimeAsync(5_000);
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toMatchObject({ available: false, attempts: 1 });

    await vi.advanceTimersByTimeAsync(1_000);
    expect(start).toHaveBeenCalledTimes(2);
    expect(states.at(-1)).toMatchObject({ available: true, attempts: 2 });
    supervisor.stop();
  });

  it('retry() antecipa a tentativa e zera o backoff', async () => {
    vi.useFakeTimers();
    const { manager, states } = capture();
    let calls = 0;
    const start = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('sem Tailscale');
      return fakeGateway();
    });

    const supervisor = superviseWorkerGateway({
      manager, dataDir: 'C:/dados', tailnet: tailnetAt('100.64.0.10'), start: start as never,
      retryBaseMs: 60_000, retryMaxMs: 60_000, checkMs: 60_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toMatchObject({ available: false, attempts: 1 });

    await supervisor.retry();

    expect(start).toHaveBeenCalledTimes(2);
    expect(states.at(-1)).toMatchObject({ available: true, attempts: 1 });
    supervisor.stop();
  });

  it('para de tentar depois de stop()', async () => {
    vi.useFakeTimers();
    const { manager } = capture();
    const start = vi.fn(async () => { throw new Error('sem Tailscale'); });

    const supervisor = superviseWorkerGateway({
      manager, dataDir: 'C:/dados', tailnet: tailnetAt('100.64.0.10'), start: start as never,
      retryBaseMs: 1_000, retryMaxMs: 4_000, checkMs: 60_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    supervisor.stop();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(start).toHaveBeenCalledTimes(1);
  });
});
