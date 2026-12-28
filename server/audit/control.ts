import type { AuditEvent, AuditKind, AuditSink } from './journal';
import type { DirectorDelegation, DirectorRecord, DirectorStore } from '../directors/store';

export interface ControlAlert {
  trace: string;
  state: 'incomplete' | 'stalled' | 'failed';
  missing: string[];
  lastAt: number;
  suggestion: string;
}

const DEFAULT_STALL_MS = 10 * 60_000;
const businessAreas = new Set(['director', 'worker', 'specialist', 'meeting', 'automation']);
const terminalKinds = new Set<string>(['delivered', 'closed', 'failed', 'refused', 'cancelled']);

/** Diagnóstico baseado em eventos reais. Ausência de evento não prova ausência de execução. */
export function operationalAlerts(events: AuditEvent[], options: { now?: number; stallMs?: number; limit?: number } = {}): ControlAlert[] {
  const now = options.now ?? Date.now();
  const stallMs = options.stallMs ?? DEFAULT_STALL_MS;
  const groups = new Map<string, AuditEvent[]>();
  for (const event of events) {
    if (!event.trace || event.trace.startsWith('office:') || !businessAreas.has(event.area)
      || event.kind === 'observed' || !Number.isFinite(event.at) || event.at > now) continue;
    const group = groups.get(event.trace) ?? [];
    group.push(event);
    groups.set(event.trace, group);
  }
  const alerts: ControlAlert[] = [];
  for (const [trace, group] of groups) {
    if (!group.some(e => ['requested', 'forwarded', 'accepted', 'started', 'reported', 'delivered', 'failed', 'refused', 'cancelled'].includes(e.kind))) continue;
    // O diário fornece os eventos mais recentes primeiro. Em empate, preserve a ordem recebida.
    group.sort((a, b) => b.at - a.at);
    const lastAt = group[0].at;
    const latestByReference = new Map<string, AuditEvent>();
    for (const event of group) if (terminalKinds.has(event.kind) && !latestByReference.has(event.reference))
      latestByReference.set(event.reference, event);
    const finalDelivery = group.find(e => (e.kind === 'delivered' && e.target === 'CEO') || e.kind === 'closed');
    const failures = [...latestByReference.values()].filter(e => ['failed', 'refused', 'cancelled'].includes(e.kind)
      && (!finalDelivery || e.at > finalDelivery.at));
    const missing = new Set<string>();
    if (!group.some(e => e.kind === 'requested' || e.kind === 'opened')) missing.add('requested');
    const forwards = new Set(group.filter(e => e.kind === 'forwarded').map(e => e.reference));
    for (const ref of forwards) {
      const branch = group.filter(e => e.reference === ref);
      const has = (kind: AuditKind) => branch.some(e => e.kind === kind);
      const stopped = has('failed') || has('refused') || has('cancelled');
      if (!has('accepted') && !stopped) missing.add('accepted');
      if (has('accepted') && !has('started') && !stopped) missing.add('started');
      if (has('started') && !has('reported') && !stopped) missing.add('reported');
    }
    const rootDone = !!finalDelivery || failures.length > 0;
    const delivered = !!finalDelivery;
    if (!delivered && !failures.length) missing.add('delivered');
    // Uma falha registrada é acionável imediatamente. Etapas de tarefas em andamento
    // só viram alertas após o prazo, para não marcar uma execução normal como erro.
    if (failures.length) {
      alerts.push({ trace, state: 'failed', missing: [...missing], lastAt,
        suggestion: 'Revise a falha registrada e confirme o estado real antes de retomar. Evite duplicar a tarefa.' });
    } else if (missing.size && (now - lastAt >= stallMs || rootDone)) {
      alerts.push({ trace, state: rootDone ? 'incomplete' : 'stalled', missing: [...missing], lastAt,
        suggestion: 'Confira a última etapa registrada e o estado do executor antes de reenviar ou concluir.' });
    }
  }
  return alerts.sort((a, b) => b.lastAt - a.lastAt).slice(0, Math.max(1, options.limit ?? 100));
}

/**
 * Repara apenas a entrega local de resultados já persistidos. Nunca chama um
 * executor, reabre tarefa ou repete uma operação externa. O identificador do
 * retorno torna a operação idempotente inclusive após reinício do servidor.
 */
export function recoverRecordedResults(deps: {
  directors: DirectorStore; audit?: AuditSink;
  wasDelivered?: (reference: string, recipient: string) => boolean;
  now?: () => number;
}): number {
  const now = deps.now?.() ?? Date.now();
  let repaired = 0;
  for (const director of deps.directors.list()) {
    for (const d of director.delegations) {
      if (d.status !== 'done' || !d.trace || !d.result?.trim() || !d.finishedAt || d.finishedAt > now
        || now - d.finishedAt > 24 * 60 * 60_000) continue;
      const recipients = [director.id, ...(d.handoffAncestors ?? [])];
      for (const recipientId of new Set(recipients)) {
        const recipient = deps.directors.get(recipientId);
        const own = recipientId === director.id;
        const ref = own ? d.id : 'handoff-result:' + d.id;
        const target = (own && !d.handoffAncestors?.length) || recipientId === d.handoffAncestors?.[0] ? 'CEO' : recipient?.name;
        if (!recipient || !target || deps.wasDelivered?.(d.id, target)) continue;
        if (recipient.thread.some(m => m.delegationId === ref && m.kind === 'return')) {
          // A mensagem foi salva antes de uma possível interrupção do diário.
          if (deps.wasDelivered) deps.audit?.({ area: 'director', kind: 'delivered', reference: d.id,
            trace: d.trace, project: d.project, actor: director.name, target, reason: 'recovered-delivery-record' });
          continue;
        }
        // O retorno integral prevalece sobre o resumo curto (que pode estar truncado).
        const result = (d.result || d.summary || '').trim().slice(0, 18_000);
        if (!result) continue;
        const saved = deps.directors.append(recipientId, { role: own ? 'agent' : 'director', kind: 'return',
          author: own ? d.targetName : director.name, delegationId: ref, trace: d.trace,
          text: own ? result : 'Retorno de ' + d.targetName + ' via ' + director.name + '\n' + result });
        if (!saved?.thread.some(m => m.delegationId === ref && m.kind === 'return')) continue;
        deps.audit?.({ area: 'director', kind: 'delivered', reference: d.id, trace: d.trace,
          project: d.project, actor: director.name, target,
          reason: 'recovered-local-delivery' });
        repaired++;
      }
    }
  }
  return repaired;
}

function resultHeadline(result: string, max = 260): string {
  const marker = /Resumo:\s*([^\n]+)/i.exec(result);
  const line = marker?.[1] ?? result.split(/\r?\n/).map((item) => item.trim()).find(Boolean) ?? result;
  const clean = line.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Relato determinístico de conclusão (usado quando o painel não gerou o relato em tempo hábil). */
export function deterministicReport(delegation: Pick<DirectorDelegation, 'targetName' | 'project' | 'projectName'>, result: string): string {
  const project = delegation.projectName || delegation.project || 'projeto';
  return `Relato: ${delegation.targetName} concluiu ${project}: ${resultHeadline(result)}`;
}

/**
 * Garante os efeitos locais de uma delegação já concluída mesmo sem a aba da Diretoria aberta:
 * documenta o projeto (se o callback confirmar) e, após o prazo de graça para o relato do diretor,
 * grava um relato determinístico. Idempotente entre reinícios/abas.
 */
export function recoverDirectorDeliveries(deps: {
  directors: DirectorStore;
  document?: (director: DirectorRecord, delegation: DirectorDelegation) => boolean;
  now?: () => number;
  documentGraceMs?: number;
  reportGraceMs?: number;
}): { documented: number; reported: number } {
  const now = deps.now?.() ?? Date.now();
  const documentGraceMs = deps.documentGraceMs ?? 20_000;
  const reportGraceMs = deps.reportGraceMs ?? 60_000;
  let documented = 0;
  let reported = 0;
  for (const director of deps.directors.list()) {
    for (const delegation of director.delegations) {
      if (delegation.status !== 'done') continue;
      const result = (delegation.result || delegation.summary || '').trim();
      if (!result) continue;
      const finishedAt = delegation.finishedAt ?? delegation.createdAt;
      const age = now - finishedAt;
      // Omissões antigas (>24 h) ficam como histórico: não reescrever retorno/relato/documentação com data de hoje.
      if (age > 24 * 60 * 60_000) continue;
      if (!delegation.docRecorded && deps.document && age >= documentGraceMs) {
        try {
          if (deps.document(director, delegation)
            && deps.directors.updateDelegation(director.id, delegation.id, { docRecorded: true })) {
            documented++;
          }
        } catch { /* documentação é auxiliar */ }
      }
      if (!delegation.report && age >= reportGraceMs) {
        const report = deterministicReport(delegation, result);
        const updated = deps.directors.updateDelegation(director.id, delegation.id, { report });
        if (updated) {
          deps.directors.append(director.id, { role: 'director', kind: 'report', delegationId: delegation.id,
            trace: delegation.trace, author: director.name, text: report });
          reported++;
        }
      }
    }
  }
  return { documented, reported };
}
