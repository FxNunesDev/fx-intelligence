import type { DirectorRecord } from '../directors/store';
import type { WorkerInfo } from '../workers/manager';

export interface OperationalHealthInput {
  now: number;
  workers?: readonly Pick<WorkerInfo, 'status' | 'lastSeen'>[];
  directors?: readonly Pick<DirectorRecord, 'delegations'>[];
  gatewayAvailable?: boolean;
  features: Record<string, boolean>;
}

/** Apenas agregados locais. Ausência de fonte não equivale a zero registros. */
export function operationalHealth(input: OperationalHealthInput) {
  const queues = input.directors?.flatMap((director) => director.delegations);
  const workers = input.workers;
  return {
    collectedAt: input.now,
    server: { state: 'available' as const },
    workers: workers ? {
      state: 'available' as const,
      online: workers.filter((w) => w.status === 'online').length,
      offline: workers.filter((w) => w.status === 'offline').length,
      setupRequired: workers.filter((w) => w.status === 'setup-required').length,
      lastSeen: Math.max(0, ...workers.map((w) => w.lastSeen)) || null,
    } : { state: 'unknown' as const },
    gateway: { state: input.gatewayAvailable === undefined ? 'unknown' : input.gatewayAvailable ? 'available' : 'unavailable' },
    queues: queues ? {
      state: 'available' as const,
      proposed: queues.filter((d) => d.status === 'proposed').length,
      sent: queues.filter((d) => d.status === 'sent' || d.status === 'dispatching').length,
      working: queues.filter((d) => d.status === 'working').length,
      failed: queues.filter((d) => d.status === 'failed').length,
    } : { state: 'unknown' as const },
    features: Object.entries(input.features).map(([name, configured]) => ({ name, configured })),
  };
}
