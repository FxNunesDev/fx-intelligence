import { createHash } from 'node:crypto';
import {
  asksAboutProgress, handoffIntent, noDispatch, needsLookup, researchOnly, promisesDispatch, planModeRefusal, unverifiedLookup, requestTopic, interpretDelegationResult, parseDelegationProposal, resolveHandoffTarget, scopeHandoffAgents, scopeHandoffProjects, withoutNegatedCommands,
  type DirectorHandoffIntent,
} from '../../shared/director-handoff';
import { quotaTimeLabel } from '../../shared/engine-quota';
import type { PromptImage } from '../../shared/prompt-images';
import { applyInboxCommand } from './inbox-commands';
import type { DirectorInbox, InboxItem } from './inbox';
import type { DirectorDelegation, DirectorRecord, DirectorStore } from './store';
import type { AuditSink } from '../audit/journal';

export type HandoffTargetKind = 'local-opencode' | 'local-codex' | 'fx';

/** Alvo delegável no PC do diretor destinatário (agentes locais ou tarefas de Worker). */
export interface HandoffTarget {
  key: string;
  targetKind: HandoffTargetKind;
  targetName: string;
  project: string;
  projectName: string;
  status?: string;
  detail?: string;
  agentId?: string;
  sessionId?: string;
  workerId?: string;
  taskId?: string;
  engine?: 'opencode' | 'codex' | 'claude';
  modelID?: string;
  providerID?: string;
  effort?: string;
  mode?: 'plan' | 'build';
  /** Pasta que reúne projetos cadastrados e não deve receber execução direta. */
  container?: boolean;
  /** Agente fixo titular deste projeto neste PC. */
  fixed?: boolean;
  availability?: HandoffAvailability;
  /** Última execução com falha de um agente fixo; não impede nova tentativa. */
  lastFailure?: { at: number; message: string };
}

/** Impedimento real do agente no momento; ausente quando ele pode receber o pedido. */
export interface HandoffAvailability {
  kind: 'busy' | 'quota' | 'offline' | 'missing';
  /** Complemento de "porque": aparece para o diretor e para o CEO. */
  reason: string;
  /** Hora em que a cota volta, informada pelo próprio motor. */
  until?: number;
}

export interface HandoffContext {
  intent: DirectorHandoffIntent;
  roster: HandoffTarget[];
  topic?: string;
}

export interface HandoffDispatchInput {
  director: DirectorRecord;
  delegationId: string;
  trace?: string;
  target: HandoffTarget;
  instruction: string;
  request?: string;
  mode: 'plan' | 'build';
  files?: PromptImage[];
  update: (patch: Record<string, unknown>) => void;
}

export interface HandoffDispatchOutcome {
  /** Resultado final do agente (execução concluída antes do retorno). */
  result?: string;
  summary?: string;
  /** Execução longa iniciada em segundo plano; o retorno real chega via updateDelegation/handoffAncestors. */
  started?: boolean;
}

export interface HandoffRunnerDeps {
  inbox: DirectorInbox;
  audit?: AuditSink;
  directors: DirectorStore;
  execute: (director: DirectorRecord, item: InboxItem, context: HandoffContext) => Promise<string>;
  /** Roster do PC do diretor destinatário. */
  roster?: (director: DirectorRecord) => HandoffTarget[];
  /** Dispara a delegação real no alvo escolhido (Worker/OpenCode/Codex local). */
  dispatch?: (input: HandoffDispatchInput) => Promise<HandoffDispatchOutcome>;
  warn: (message: string) => void;
}

function summaryOf(text: string, max = 1_200): string {
  const value = text.trim();
  const marker = /(?:^|\n)\s*(?:#{1,6}\s*)?(?:\*\*)?Resumo(?:\*\*)?\s*[:\-]/i;
  const match = marker.exec(value);
  const start = match ? match.index + (match[0].startsWith('\n') ? 1 : 0) : 0;
  return value.slice(start).trim().slice(0, max);
}

function delegationIdFor(directorId: string, itemId: string, targetKey: string): string {
  return 'dlg_h_' + createHash('sha256').update(directorId + ':' + itemId + ':' + targetKey).digest('hex').slice(0, 24);
}

/** Folga após a hora informada pelo motor, que vem arredondada em minutos. */
export const QUOTA_MARGIN_MS = 60_000;
const MAX_QUEUE_ATTEMPTS = 3;
/** Depois disso o pedido na fila pode não valer mais e só o CEO decide repetir. */
const QUEUE_EXPIRES_MS = 12 * 60 * 60_000;

const ACTIVE_DELEGATION_STATUSES = ['proposed', 'queued', 'dispatching', 'sent', 'working'];

function activeDelegationsOf(director: DirectorRecord): DirectorDelegation[] {
  return director.delegations.filter(item => ACTIVE_DELEGATION_STATUSES.includes(item.status));
}

/** Agente da conversa direta mais recente que ainda existe no roster do diretor. */
function recentDirectAgent(
  director: DirectorRecord,
  targets: ReadonlyArray<{ targetName: string }>,
): string | undefined {
  const names = targets.map((target) => target.targetName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim());
  for (let index = director.thread.length - 1; index >= 0; index--) {
    const message = director.thread[index];
    if (!message.delegationId?.startsWith('direct-awareness:') || !message.author) continue;
    const author = message.author.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    if (names.includes(author)) return message.author;
  }
  return undefined;
}

function delegationStateLabel({ status, resumeAt }: Pick<DirectorDelegation, 'status' | 'resumeAt'>): string {
  return status === 'proposed' ? 'aguardando confirmação'
    : status === 'queued' ? 'na fila por falta de cota, envio às ' + quotaTimeLabel(resumeAt ?? Date.now())
    : status === 'dispatching' ? 'enviando ao agente'
    : status === 'sent' ? 'enviada ao agente' : 'em execução';
}

function describeActiveDelegations(delegations: DirectorDelegation[]): string {
  const rows = delegations.map((item) => {
    const since = item.startedAt || item.createdAt;
    const time = item.status === 'working' && since
      ? ' desde ' + new Date(since).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
    return item.targetName + ' (' + (item.projectName || item.project) + ') — ' + delegationStateLabel(item) + time;
  });
  return 'Situação atual: ' + rows.join('; ') + '. O retorno aparece nesta conversa assim que o agente concluir.';
}

export type HandoffRunnerResult = { ok: true } | { ok: false; error: string };
export type HandoffRunnerHandle = (() => void) & {
  /** Comando do servidor para enviar/retentar uma delegação já registrada (nunca executado pelo cliente). */
  dispatchNow(directorId: string, delegationId: string): Promise<HandoffRunnerResult>;
};

/** Processa encaminhamentos recebidos mesmo sem a interface aberta. */
export function startHandoffRunner(deps: HandoffRunnerDeps): HandoffRunnerHandle {
  const running = new Set<string>();
  let stopped = false;

  const deliverItemFailure = (director: DirectorRecord, item: InboxItem, message: string): void => {
    const chain = item.handoff?.chain ?? [];
    const ref = 'handoff-failure:' + item.id;
    for (const ancestor of chain.slice(0, -1)) {
      if (deps.directors.get(ancestor)?.thread.some(m => m.delegationId === ref)) continue;
      deps.directors.append(ancestor, { role: 'director', kind: 'return', author: director.name, delegationId: ref,
        text: 'Falha no encaminhamento via ' + director.name + ': ' + message.slice(0, 2_000) });
    }
  };

  const deliverDelegationFailure = (directorId: string, delegationId: string, message: string): void => {
    const current = deps.directors.get(directorId);
    const delegation = current?.delegations.find(entry => entry.id === delegationId);
    if (!current || !delegation) return;
    const ref = 'handoff-failure:' + delegationId;
    for (const ancestor of delegation.handoffAncestors ?? []) {
      if (deps.directors.get(ancestor)?.thread.some(m => m.delegationId === ref)) continue;
      deps.directors.append(ancestor, { role: 'director', kind: 'return', author: current.name, delegationId: ref,
        text: 'Falha na delegação de ' + delegation.targetName + ' via ' + current.name + ': ' + message.slice(0, 2_000) });
    }
  };

  /** Envia uma delegação já reservada e registra o desfecho. Lança erro quando ela não é concluída nem iniciada. */
  const launch = async (director: DirectorRecord, target: HandoffTarget, job: {
    delegationId: string; trace: string; instruction: string; request: string; mode: 'plan' | 'build';
    files?: PromptImage[]; onFailureDelivered?: () => void;
  }): Promise<{ started: true } | { started: false; summary: string }> => {
    const { delegationId, trace } = job;
    if (!deps.dispatch) throw new Error('Execução de correção indisponível neste servidor.');
    deps.audit?.({ area: 'director', kind: 'forwarded', reference: delegationId, trace, actor: director.name, target: target.targetName, project: target.project });
    let accepted = false;
    const recordAcceptance = () => {
      if (accepted) return;
      accepted = true;
      deps.audit?.({ area: 'director', kind: 'accepted', reference: delegationId, trace, actor: target.targetName, project: target.project });
    };
    const update = (incoming: Record<string, unknown>) => {
      let patch = incoming;
      if (patch.status === 'working') recordAcceptance();
      if (patch.status === 'queued') {
        const attempts = (deps.directors.get(director.id)?.delegations.find(d => d.id === delegationId)?.queueAttempts ?? 0) + 1;
        patch = attempts > MAX_QUEUE_ATTEMPTS
          ? { status: 'failed', failureKind: 'executor', finishedAt: Date.now(),
              error: 'A cota do motor acabou de novo depois de ' + MAX_QUEUE_ATTEMPTS + ' esperas. Nada foi executado; peça nova tentativa quando houver cota.' }
          : { ...patch, queueAttempts: attempts };
      }
      const updated = deps.directors.updateDelegation(director.id, delegationId, patch);
      if (patch.status === 'failed') {
        if (updated && typeof patch.result === 'string' && patch.result.trim()
          && !updated.thread.some(message => message.role === 'agent' && message.delegationId === delegationId)) {
          deps.directors.append(director.id, { role: 'agent', kind: 'return', author: target.targetName,
            delegationId, trace, text: patch.result.slice(0, 18_000) });
        }
        const error = typeof patch.error === 'string' && patch.error.trim()
          ? patch.error : deps.directors.get(director.id)?.delegations.find(d => d.id === delegationId)?.error || 'Falha na delegação.';
        deliverDelegationFailure(director.id, delegationId, error);
      }
      return updated;
    };
    let outcome: HandoffDispatchOutcome;
    try {
      outcome = await deps.dispatch({
        director, delegationId, trace, target, instruction: job.instruction, request: job.request, mode: job.mode,
        ...(job.files?.length ? { files: job.files } : {}), update,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.audit?.({ area: 'director', kind: 'refused', reference: delegationId, trace, actor: target.targetName, project: target.project, reason: message });
      update({ status: 'failed', error: message, finishedAt: Date.now() });
      job.onFailureDelivered?.();
      throw error instanceof Error ? error : new Error(message);
    }
    recordAcceptance();
    if (outcome.started) return { started: true };
    const rawResult = (outcome.result ?? '').trim();
    const interpreted = interpretDelegationResult(rawResult, true);
    if (!interpreted.ok) {
      const agentReportedError = /FX_STATUS\s*=\s*ERRO/i.test(interpreted.error || rawResult);
      update({
        status: 'failed', result: interpreted.text || rawResult, error: interpreted.error,
        ...(agentReportedError ? { failureKind: 'executor' } : {}), finishedAt: Date.now(),
      });
      job.onFailureDelivered?.();
      throw new Error(interpreted.error || 'Entrega não confirmada.');
    }
    const summary = outcome.summary?.trim() || summaryOf(interpreted.text);
    if (!update({ status: 'done', result: interpreted.text, summary, error: '', finishedAt: Date.now() }))
      throw new Error('Retorno da delegação não confirmado.');
    return { started: false, summary };
  };

  /** Envia pedidos que esperavam a cota. Agente ocupado ou PC desconectado mantém o pedido na fila. */
  const resumeQueued = () => {
    const now = Date.now();
    for (const director of deps.directors.list()) {
      const due = director.delegations.filter(item => item.status === 'queued' && (item.resumeAt ?? 0) <= now);
      if (!due.length) continue;
      const roster = deps.roster?.(director) ?? [];
      for (const item of due) {
        const fail = (error: string) => {
          deps.directors.updateDelegation(director.id, item.id, { status: 'failed', error, finishedAt: now });
          deliverDelegationFailure(director.id, item.id, error);
        };
        if (now - (item.resumeAt ?? 0) > QUEUE_EXPIRES_MS) {
          fail('O pedido esperou na fila por tempo demais e não foi enviado. Se ainda precisar, peça de novo.');
          continue;
        }
        const target = roster.find(entry => entry.key === item.targetKey);
        const availability = target?.availability;
        if (!target || availability?.kind === 'missing') {
          fail(item.targetName + ' não está mais disponível' + (availability ? ': ' + availability.reason : '') + '. O pedido da fila não foi enviado.');
          continue;
        }
        if (availability?.kind === 'quota') {
          deps.directors.updateDelegation(director.id, item.id, { resumeAt: (availability.until ?? now) + QUOTA_MARGIN_MS });
          continue;
        }
        if (availability || ['working', 'waiting', 'starting', 'shell'].includes(target.status ?? '')) continue;
        if (!deps.directors.updateDelegation(director.id, item.id, { status: 'dispatching', startedAt: now, error: '' }, { forwardAuditHandled: true })) continue;
        void launch(director, target, {
          delegationId: item.id, trace: item.trace || item.id, instruction: item.instruction,
          request: item.originalRequest ?? '', mode: item.mode === 'plan' ? 'plan' : 'build',
        }).catch(error => deps.warn('Falha ao retomar pedido da fila: ' + (error instanceof Error ? error.message : String(error))));
      }
    }
  };

  const tick = () => {
    if (stopped) return;
    resumeQueued();
    for (const director of deps.directors.list()) {
      if (running.has(director.id)) continue;
      const item = deps.inbox.list(director.id).find(entry => entry.status !== 'failed');
      const handoff = item?.handoff;
      if (!item || item.status !== 'pending' || item.cooperation) continue;
      if (!applyInboxCommand(deps.inbox, deps.directors, director.id, { action: 'claim', key: item.id }, deps.audit)) continue;
      running.add(director.id);
      const trace = item.trace || item.id;
      deps.audit?.({ area: 'director', kind: 'started', reference: item.id, trace, actor: director.name, target: director.pcName });
      void (async () => {
        let failureDelivered = false;
        const currentDirector = () => deps.directors.get(director.id) ?? director;
        const answer = (note: string) => {
          if (!deps.directors.append(director.id, { role: 'director', kind: 'return', delegationId: 'response:' + item.id, trace, text: note }))
            throw new Error('Resposta não foi salva na conversa.');
          deps.audit?.({ area: 'director', kind: 'delivered', reference: item.id, trace, actor: director.name, target: 'CEO' });
          if (!applyInboxCommand(deps.inbox, deps.directors, director.id, { action: 'complete', key: item.id, text: note }, deps.audit))
            throw new Error('Retorno não confirmado.');
        };
        try {
          const active = activeDelegationsOf(currentDirector());
          if (!handoff && active.length && asksAboutProgress(item.text)) {
            // Cobrança de andamento responde com o estado real e nunca cria outra delegação.
            const note = describeActiveDelegations(active);
            const saved = deps.directors.append(director.id, { role: 'director', kind: 'return', delegationId: 'response:' + item.id, trace, text: note });
            if (!saved) throw new Error('Resposta não foi salva na conversa.');
            deps.audit?.({ area: 'director', kind: 'delivered', reference: item.id, trace, actor: director.name, target: 'CEO' });
            if (!applyInboxCommand(deps.inbox, deps.directors, director.id, { action: 'complete', key: item.id, text: note }, deps.audit))
              throw new Error('Retorno não confirmado.');
            return;
          }
          const request = handoff ? item.text.replace(/^Solicitação encaminhada por [^\n]+\n/, '') : item.text;
          const prior = director.thread.findLast(m => m.role === 'ceo' && m.delegationId !== 'inbox:' + item.id);
          const topic = requestTopic(request, !handoff && prior && item.createdAt - prior.at < 3_600_000 ? prior.text : '');
          const lookup = needsLookup(request);
          const intent = noDispatch(request) ? 'consulta'
            : item.executionMode === 'build' || lookup ? 'correcao' : handoffIntent(request);
          const available = deps.roster?.(director) ?? [];
          const scope = noDispatch(request) ? { targets: available } : scopeHandoffProjects(available, topic);
          if ('requested' in scope && scope.requested && !scope.targets.length) {
            throw new Error('Projeto solicitado não disponível de forma única neste computador: ' + scope.requested
              + '. Nenhuma tarefa foi delegada.');
          }
          // Se o CEO nomeou um agente ou se corrigiu dizendo "ela/ele quem tratou", restringe
          // o roster a esse agente antes de chamar o diretor, evitando encaminhar ao agente errado.
          const recentAgent = recentDirectAgent(director, scope.targets);
          const agentScope = noDispatch(request) ? { targets: scope.targets }
            : scopeHandoffAgents(scope.targets, request, recentAgent ? { recentAgent } : undefined);
          const roster = agentScope.targets;
          const named = 'explicit' in agentScope && agentScope.explicit === true;
          if (!noDispatch(request)) {
            // O agente nomeado existe, mas é titular de outro projeto: não trocar por outra pessoa.
            const elsewhere = named ? undefined : scopeHandoffAgents(available, request);
            const holder = elsewhere?.explicit ? elsewhere.targets.find(entry => entry.fixed) : undefined;
            if (holder) {
              answer(holder.targetName + ' cuida de ' + holder.projectName + ', e o pedido cita outro projeto'
                + ('requested' in scope && scope.requested ? ' (' + scope.requested + ')' : '') + '. Nenhuma tarefa foi enviada. Confirme o agente ou o projeto.');
              return;
            }
            const blocked = named && roster.length === 1 && roster[0].fixed ? roster[0].availability : undefined;
            if (blocked && blocked.kind !== 'quota') {
              answer('Não enviei para ' + roster[0].targetName + ': ' + blocked.reason + '. Nenhuma tarefa foi enviada, e não passei o pedido a outro agente.');
              return;
            }
          }
          const context: HandoffContext = { intent, roster, ...(topic !== request ? { topic } : {}) };
          let reply = (await deps.execute(director, item, context)).trim();
          if (!reply) throw new Error('Diretor não devolveu resposta.');
          const explicitlyForwarded = named || /\b(delegue|delegar|encaminhe|encaminhar|direcione|direcionar|mande|mandar|passe|passa|passar|envie|enviar)\b/i
            .test(withoutNegatedCommands(item.text));
          let initial = parseDelegationProposal(reply);
          let retriedLookup = false;
          if (lookup && !initial.invalid && !initial.proposal && unverifiedLookup(reply) && !explicitlyForwarded) {
            // Uma segunda investigação somente no coordenador. Não repetir operações no executor.
            retriedLookup = true;
            reply = (await deps.execute(director, { ...item, executionMode: 'plan', text: item.text +
              '\nSegunda busca, somente leitura. A primeira não identificou a fonte. Tente uma referência alternativa no índice, docs, logs ou FX-Share autorizado. Se depender do agente, proponha delegacao em plan. Cite caminhos, resultado e causa de eventuais bloqueios.' }, context)).trim();
            if (!reply) throw new Error('Segunda busca sem resposta. Nenhuma operação iniciada.');
            initial = parseDelegationProposal(reply);
          }
          const planBlocked = intent === 'correcao' && !initial.proposal && !initial.invalid && planModeRefusal(initial.rest);
          if (!retriedLookup && (explicitlyForwarded || promisesDispatch(initial.rest) || planBlocked || (lookup && /^(vou|irei) /i.test(initial.rest.trim())))
            && !noDispatch(request) && !initial.proposal && !initial.invalid && (explicitlyForwarded || planBlocked || roster.length)) {
            if (!roster.length) throw new Error('Nenhum agente ou projeto disponível neste computador para encaminhamento.');
            reply = (await deps.execute(director, { ...item, text: item.text +
              '\nO painel precisa do bloco delegacao para enviar ao agente. Escolha o alvo exato e devolva o bloco. Não execute nem afirme que o agente respondeu.'
              + (planBlocked ? '\nVocê pode delegar mesmo em modo Planejar: o modo Planejar limita apenas as suas próprias edições; o agente executor recebe "modo":"build". Devolva o bloco delegacao com "modo":"build" agora.' : '') }, context)).trim();
            if (!parseDelegationProposal(reply).proposal)
              throw new Error('O diretor não confirmou o encaminhamento a um agente. Nenhuma delegação foi iniciada.');
          }
          const current = deps.inbox.list(director.id).find(entry => entry.id === item.id);
          if (current?.status !== 'sending') return;
          let parsed = parseDelegationProposal(reply);
          if (parsed.invalid) throw new Error('Bloco de delegação inválido na resposta do diretor.');
          if (noDispatch(request) && parsed.proposal) {
            // Um pedido de status nunca deve disparar uma nova execução por iniciativa do modelo.
            reply = 'Nenhuma tarefa foi enviada. A consulta não autoriza delegação e o diretor devolveu uma proposta em vez do resultado.';
            parsed = { rest: reply };
            deps.audit?.({ area: 'director', kind: 'refused', reference: item.id, trace, actor: director.name,
              reason: 'Delegação sugerida durante consulta somente leitura. Nenhuma execução iniciada.' });
          }
          if (parsed.proposal && !resolveHandoffTarget(roster, parsed.proposal.alvo, parsed.proposal.projeto)) {
            const rejected = parsed.proposal;
            reply = (await deps.execute(director, { ...item, text: item.text +
              '\nO alvo informado (' + rejected.alvo + ') e o projeto (' + rejected.projeto +
              ') não correspondem ao cadastro. Escolha uma linha da lista e copie exatamente seu alvo e nome do projeto no bloco delegacao.' }, context)).trim();
            parsed = parseDelegationProposal(reply);
            if (parsed.invalid || !parsed.proposal) throw new Error('O diretor não confirmou um destino válido para a delegação.');
          }
          if (parsed.proposal) {
            const proposedTarget = resolveHandoffTarget(roster, parsed.proposal.alvo, parsed.proposal.projeto);
            const fresh = deps.roster?.(director).find(entry => entry.key === proposedTarget?.key);
            const status = fresh?.status ?? proposedTarget?.status;
            if (proposedTarget && status && ['working', 'waiting', 'starting', 'shell'].includes(status)) {
              const rejected = parsed.proposal;
              reply = (await deps.execute(director, { ...item, text: item.text +
                '\nO alvo escolhido (' + rejected.alvo + ') está OCUPADO (' + status + '). Não delegue a ele agora. Escolha outro agente com estado idle na lista ou responda ao CEO explicando que é preciso aguardar o turno atual.' }, context)).trim();
              if (!reply) throw new Error('O diretor não devolveu resposta após aviso de alvo ocupado.');
              parsed = parseDelegationProposal(reply);
              if (parsed.invalid) throw new Error('Bloco de delegação inválido na resposta do diretor.');
              if (parsed.proposal) {
                const retryTarget = resolveHandoffTarget(roster, parsed.proposal.alvo, parsed.proposal.projeto);
                const retryFresh = deps.roster?.(director).find(entry => entry.key === retryTarget?.key);
                const retryStatus = retryFresh?.status ?? retryTarget?.status;
                if (retryTarget && retryStatus && ['working', 'waiting', 'starting', 'shell'].includes(retryStatus)) {
                  reply = 'Nenhuma tarefa foi enviada. O agente escolhido (' + retryTarget.targetName + ') está ocupado; aguarde o turno atual ou escolha outro agente.';
                  parsed = { rest: reply };
                  deps.audit?.({ area: 'director', kind: 'refused', reference: item.id, trace, actor: director.name,
                    reason: 'Alvo ocupado; nenhuma execução iniciada.' });
                }
              }
            }
          }
          if (parsed.proposal) {
            if (!deps.dispatch) throw new Error('Execução de correção indisponível neste servidor.');
            const proposal = parsed.proposal;
            const target = resolveHandoffTarget(roster, proposal.alvo, proposal.projeto);
            if (!target) throw new Error('O diretor indicou um alvo inválido (' + proposal.alvo + ', projeto ' + proposal.projeto + '); nada foi delegado.');
            const ancestors = handoff?.chain.slice(0, -1) ?? [];
            if (handoff && (!ancestors.length || handoff.chain.length > 5 || ancestors.includes(director.id)
              || new Set(ancestors).size !== ancestors.length)) {
              throw new Error('Cadeia de encaminhamento inválida ou acima do limite.');
            }
            // Regra estável: agente chamado pelo diretor inicia sempre Executar (build).
            // Só muda para Planejar quando o CEO escolhe Planejar no seletor do diretor (executionMode plan).
            const mode: 'plan' | 'build' = item.executionMode === 'plan' ? 'plan' : 'build';
            const complexity = proposal.complexidade === 'high' ? 'high' : proposal.complexidade === 'low' ? 'low' : 'medium';
            const delegationId = delegationIdFor(director.id, item.id, target.key);
            const existing = activeDelegationsOf(currentDirector()).find(item =>
              item.id !== delegationId && item.targetKey === target.key && item.project === target.project);
            if (existing) {
              const note = 'Já existe uma delegação ativa para ' + target.targetName + ' (' + target.projectName + '): '
                + delegationStateLabel(existing) + '. Nenhuma nova delegação foi criada; o retorno chegará nesta conversa.';
              const saved = deps.directors.append(director.id, { role: 'director', kind: 'return', delegationId: 'response:' + item.id, trace, text: note });
              if (!saved) throw new Error('Resposta não foi salva na conversa.');
              deps.audit?.({ area: 'director', kind: 'delivered', reference: item.id, trace, actor: director.name, target: 'CEO' });
              if (!applyInboxCommand(deps.inbox, deps.directors, director.id, { action: 'complete', key: item.id, text: note }, deps.audit))
                throw new Error('Retorno não confirmado.');
              return;
            }
            const quota = deps.roster?.(director).find(entry => entry.key === target.key)?.availability ?? target.availability;
            const resumeAt = quota?.kind === 'quota' && quota.until ? quota.until + QUOTA_MARGIN_MS : undefined;
            if (resumeAt && item.files?.length) {
              answer('Não enviei para ' + target.targetName + ': ' + quota!.reason + '. A fila de espera não guarda anexos; reenvie o pedido com os arquivos depois desse horário.');
              return;
            }
            if (!resumeAt) deps.directors.append(director.id, {
              role: 'director', kind: 'message', delegationId: 'response:' + item.id, trace,
              text: 'Encaminhando para ' + target.targetName + ' (' + target.projectName + '), ' + (mode === 'plan' ? 'somente leitura' : 'execução') + '.',
            });
            const added = deps.directors.addDelegation(director.id, {
              id: delegationId, trace, targetKey: target.key, targetKind: target.targetKind, targetName: target.targetName,
              project: target.project, projectName: target.projectName, instruction: proposal.instrucao, originalRequest: item.text,
              complexity, status: 'proposed', auto: true, round: 1, mode,
              ...(ancestors.length ? { handoffAncestors: ancestors } : {}),
              ...(target.agentId ? { agentId: target.agentId } : {}),
              ...(target.workerId ? { workerId: target.workerId } : {}),
              ...(target.modelID ? { modelID: target.modelID } : {}),
              ...(target.providerID ? { providerID: target.providerID } : {}),
              ...(target.engine ? { engine: target.engine } : {}),
            });
            if (!added.ok) throw new Error(added.error);
            if (resumeAt) {
              if (!deps.directors.updateDelegation(director.id, delegationId, { status: 'queued', resumeAt, queueReason: quota!.reason, queueAttempts: 1 }))
                throw new Error('Não foi possível guardar o pedido na fila.');
              answer(target.targetName + ' está sem cota: ' + quota!.reason + '. Guardei o pedido na fila e ele será enviado sozinho às '
                + quotaTimeLabel(resumeAt) + '. O retorno aparece nesta conversa.');
              return;
            }
            const sent = deps.directors.updateDelegation(director.id, delegationId, { status: 'dispatching', startedAt: Date.now() }, { forwardAuditHandled: true });
            if (!sent) {
              deps.directors.updateDelegation(director.id, delegationId, { status: 'failed', error: 'Destino já reservado. Nenhum novo envio.' });
              throw new Error('Não foi possível reservar a delegação.');
            }
            const beforeDispatch = deps.inbox.list(director.id).find(entry => entry.id === item.id);
            if (!beforeDispatch || beforeDispatch.status !== 'sending' || beforeDispatch.dispatchStarted ||
              !deps.inbox.put(director.id, { ...beforeDispatch, dispatchStarted: true })) {
              deps.directors.updateDelegation(director.id, delegationId, { status: 'failed', error: 'Envio não reservado.' });
              throw new Error('Não foi possível confirmar a reserva de envio.');
            }
            const outcome = await launch(director, target, {
              delegationId, trace, instruction: proposal.instrucao, request: item.text, mode,
              ...(item.files?.length ? { files: item.files } : {}), onFailureDelivered: () => { failureDelivered = true; },
            });
            const note = outcome.started
              ? 'Delegação iniciada para ' + target.targetName + ' (' + target.projectName + '). O retorno real chegará ao diretor de origem quando concluir.'
              : outcome.summary;
            if (!applyInboxCommand(deps.inbox, deps.directors, director.id, { action: 'complete', key: item.id, text: note }, deps.audit))
              throw new Error('Retorno não confirmado.');
            return;
          }
          // Consulta/status: resposta textual direta, sem executar nada.
          if (promisesDispatch(reply)) reply = 'Encaminhamento não confirmado. Nenhum agente recebeu uma tarefa por esta mensagem.';
          const saved = deps.directors.append(director.id, { role: 'director', kind: 'return', delegationId: 'response:' + item.id, trace, text: reply });
          if (!saved) throw new Error('Resposta não foi salva na conversa.');
          deps.audit?.({ area: 'director', kind: 'delivered', reference: item.id, trace, actor: director.name, target: 'CEO' });
          if (!applyInboxCommand(deps.inbox, deps.directors, director.id, { action: 'complete', key: item.id, text: reply }, deps.audit))
            throw new Error('Retorno não confirmado.');
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          applyInboxCommand(deps.inbox, deps.directors, director.id, { action: 'fail', key: item.id, error: message }, deps.audit);
          if (!failureDelivered) deliverItemFailure(director, item, message);
          deps.warn('Falha no encaminhamento entre diretores: ' + message);
        } finally { running.delete(director.id); }
      })();
    }
  };
  const targetOf = (director: DirectorRecord, delegation: DirectorDelegation): HandoffTarget | undefined => {
    const roster = deps.roster?.(director) ?? [];
    const found = roster.find((entry) => entry.key === delegation.targetKey && entry.targetKind === delegation.targetKind)
      ?? roster.find((entry) => entry.key === delegation.targetKey);
    if (found) return found;
    if (!delegation.project) return undefined;
    return {
      key: delegation.targetKey, targetKind: delegation.targetKind, targetName: delegation.targetName,
      project: delegation.project, projectName: delegation.projectName || delegation.project,
      ...(delegation.agentId ? { agentId: delegation.agentId } : {}),
      ...(delegation.sessionId ? { sessionId: delegation.sessionId } : {}),
      ...(delegation.workerId ? { workerId: delegation.workerId } : {}),
      ...(delegation.taskId ? { taskId: delegation.taskId } : {}),
      ...(delegation.engine ? { engine: delegation.engine } : {}),
      ...(delegation.modelID ? { modelID: delegation.modelID } : {}),
      ...(delegation.providerID ? { providerID: delegation.providerID } : {}),
      ...(delegation.mode ? { mode: delegation.mode } : {}),
    };
  };

  const dispatchNow = async (directorId: string, delegationId: string): Promise<HandoffRunnerResult> => {
    const director = deps.directors.get(directorId);
    const delegation = director?.delegations.find((item) => item.id === delegationId);
    if (!director || !delegation) return { ok: false, error: 'Delegação não encontrada.' };
    if (delegation.status !== 'proposed') return { ok: false, error: 'A delegação não está aguardando envio.' };
    const target = targetOf(director, delegation);
    if (!target) return { ok: false, error: 'Agente de destino não está mais disponível.' };
    const blocked = target.availability?.kind !== 'quota' && target.availability?.reason
      ? target.availability.reason
      : ['working', 'waiting', 'starting', 'shell'].includes(target.status ?? '')
        ? 'O agente de destino está ocupado neste momento.' : undefined;
    if (blocked) return { ok: false, error: blocked };
    if (target.availability?.kind === 'quota' && target.availability.until) {
      const resumeAt = target.availability.until + QUOTA_MARGIN_MS;
      if (!deps.directors.updateDelegation(director.id, delegation.id, {
        status: 'queued', resumeAt, queueReason: target.availability.reason, queueAttempts: 1, error: '',
      })) return { ok: false, error: 'Não foi possível guardar o pedido na fila.' };
      return { ok: true };
    }
    const sent = deps.directors.updateDelegation(director.id, delegation.id, {
      status: 'dispatching', startedAt: Date.now(), error: '', waitingFor: '',
    }, { forwardAuditHandled: true });
    if (!sent) return { ok: false, error: 'Destino já reservado ou delegação em andamento.' };
    void launch(director, target, {
      delegationId: delegation.id, trace: delegation.trace || delegation.id, instruction: delegation.instruction,
      request: delegation.originalRequest ?? '', mode: delegation.mode === 'plan' ? 'plan' : 'build',
    }).catch((error) => deps.warn('Falha ao despachar delegação manual: ' + (error instanceof Error ? error.message : String(error))));
    return { ok: true };
  };

  const timer = setInterval(tick, 2000);
  timer.unref();
  const stop = () => { stopped = true; clearInterval(timer); };
  return Object.assign(stop, { dispatchNow });
}
