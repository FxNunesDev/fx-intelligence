import { describe, expect, it } from 'vitest';
import { operationalHealth } from './operations';

describe('saúde operacional local', () => {
  it('distingue fonte ausente de fonte vazia', () => {
    const missing = operationalHealth({ now: 1, features: {} });
    expect(missing.workers.state).toBe('unknown');
    expect(missing.gateway.state).toBe('unknown');
    expect(missing.queues.state).toBe('unknown');
    const empty = operationalHealth({ now: 2, workers: [], directors: [], gatewayAvailable: false, features: {} });
    expect(empty.workers).toMatchObject({ state: 'available', online: 0, lastSeen: null });
    expect(empty.gateway.state).toBe('unavailable');
    expect(empty.queues).toMatchObject({ state: 'available', working: 0 });
  });
  it('agrega apenas estados e horários', () => {
    const result = operationalHealth({
      now: 100, features: { meetings: true },
      workers: [{ status: 'online', lastSeen: 95 }, { status: 'offline', lastSeen: 20 }, { status: 'setup-required', lastSeen: 0 }],
      directors: [{ delegations: [{ status: 'working' }, { status: 'failed' }] as DirectorDelegations }],
    });
    expect(result.workers).toMatchObject({ online: 1, offline: 1, setupRequired: 1, lastSeen: 95 });
    expect(result.queues).toMatchObject({ working: 1, failed: 1 });
  });
});

type DirectorDelegations = NonNullable<Parameters<typeof operationalHealth>[0]['directors']>[number]['delegations'];
