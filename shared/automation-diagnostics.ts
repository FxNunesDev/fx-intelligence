import type { AutomationHistoryEvent, AutomationTask } from './automations';

export type AutomationDiagnosticAction =
  | 'restore-connection' | 'refresh-inventory' | 'inspect-scheduler' | 'review-evidence'
  | 'renew-evidence' | 'configure-criteria' | 'verify-access' | 'inspect-rotina';

export interface AutomationDiagnosis {
  actions: AutomationDiagnosticAction[];
  /** Mudanças observadas pelo FX, não contagem de execuções do Agendador. */
  observedFailures: number;
}

export function diagnoseAutomation(task: AutomationTask, history: readonly AutomationHistoryEvent[]): AutomationDiagnosis {
  const actions: AutomationDiagnosticAction[] = [];
  const add = (action: AutomationDiagnosticAction) => { if (!actions.includes(action)) actions.push(action); };
  if (!task.online || task.evidence?.offline) add('restore-connection');
  if (task.stale || task.evidence?.stale) add('refresh-inventory');
  if (task.technicalStatus === 'error') add('inspect-scheduler');
  const reason = task.businessReason ?? task.evidence?.reason;
  if (reason?.startsWith('job-') && reason !== 'job-validation-unavailable') add('inspect-rotina');
  if (reason === 'access-denied' || reason === 'path-not-authorized' || reason === 'job-validation-unavailable') add('verify-access');
  else if (task.businessStatus === 'verified-failed') add('review-evidence');
  if (task.businessStatus === 'evidence-expired') add('renew-evidence');
  if (reason === 'no-criteria') add('configure-criteria');
  return {
    actions,
    observedFailures: history.filter((event) => event.kind === 'business-failed').length,
  };
}
