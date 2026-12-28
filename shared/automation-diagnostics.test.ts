import { describe, expect, it } from 'vitest';
import type { AutomationHistoryEvent, AutomationTask } from './automations';
import { diagnoseAutomation } from './automation-diagnostics';

function task(overrides: Partial<AutomationTask> = {}): AutomationTask {
  return {
    id: 't', computerId: 'local', computerName: 'NOTEBOOK', taskName: 'ROTINA', taskPath: '\\',
    enabled: true, state: 'Ready', collectedAt: 1, online: true, stale: false,
    source: 'windows-scheduler', technicalStatus: 'ok', businessStatus: 'unknown',
    relevance: 'relevant', classification: 'auto', ...overrides,
  };
}
function event(kind: AutomationHistoryEvent['kind']): AutomationHistoryEvent {
  return { id: kind, computerId: 'local', at: 1, kind, message: '' };
}
describe('diagnóstico de automações', () => {
  it('separa erro técnico, falha ROTINA e indisponibilidade', () => {
    const result = diagnoseAutomation(task({
      online: false, stale: true, technicalStatus: 'error', businessStatus: 'verified-failed', businessReason: 'job-failed',
    }), [event('business-failed'), event('result-changed')]);
    expect(result.actions).toEqual(['restore-connection', 'refresh-inventory', 'inspect-scheduler', 'inspect-rotina', 'review-evidence']);
    expect(result.observedFailures).toBe(1);
  });
  it('não trata falta de acesso como falha comprovada', () => {
    expect(diagnoseAutomation(task({ businessReason: 'access-denied' }), []).actions).toEqual(['verify-access']);
    expect(diagnoseAutomation(task({ businessReason: 'no-criteria' }), []).actions).toEqual(['configure-criteria']);
  });
  it('não inventa falhas quando há apenas mudanças técnicas', () => {
    expect(diagnoseAutomation(task({ businessStatus: 'verified-ok' }), [event('result-changed')])).toEqual({ actions: [], observedFailures: 0 });
  });
});
