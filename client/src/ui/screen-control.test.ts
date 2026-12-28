import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeScreen } from './screen-control';

afterEach(() => vi.unstubAllGlobals());

describe('visibilidade dos painéis', () => {
  it('envia apenas mudanças observadas, na mesma sessão', async () => {
    let notify = () => {};
    class Observer {
      constructor(callback: () => void) { notify = callback; }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('MutationObserver', Observer);
    vi.stubGlobal('location', { hostname: '127.0.0.1' });
    const fetcher = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', fetcher);
    const element = { hidden: true, tagName: 'SECTION', hasAttribute: () => false };
    const stop = observeScreen('directors', element as unknown as HTMLElement);
    notify();
    expect(fetcher).not.toHaveBeenCalled();
    element.hidden = false; notify();
    element.hidden = true; notify();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    const bodies = fetcher.mock.calls.map(call => JSON.parse((call as unknown as [string, { body: string }])[1].body));
    expect(bodies.map(b => b.phase)).toEqual(['opened', 'closed']);
    expect(bodies[0].session).toBe(bodies[1].session);
    stop();
  });
});
