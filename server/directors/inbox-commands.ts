import type { DirectorInbox } from './inbox';
import type { DirectorStore } from './store';
import { parsePromptImages } from '../../shared/prompt-images';
import { createHash } from 'node:crypto';
import type { AuditSink } from '../audit/journal';

/** Maior que o prazo de 15 min do OpenCode local (waitOpenCodeAnswer), para não cortar um turno legítimo. */
export const DIRECTOR_SEND_TIMEOUT_MS = 20 * 60_000;

/** Conversas comuns são processadas pelo servidor, inclusive quando uma aba antiga está aberta. */
export function isServerOwnedInboxCommand(inbox: DirectorInbox, id: string, raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const { action, key } = raw as Record<string, unknown>;
  if (typeof key !== 'string' || !['claim', 'check', 'complete', 'fail', 'handoff'].includes(String(action))) return false;
  const item = inbox.list(id).find(entry => entry.id === key);
  return !!item && !item.cooperation;
}

/** Libera envios abandonados sem repetir uma execução de resultado desconhecido. */
export function repairDirectorInbox(inbox: DirectorInbox, id: string, now = Date.now()): number {
  const stale = inbox.list(id).filter(item =>
    item.status === 'sending' && typeof item.startedAt === 'number' && now - item.startedAt > DIRECTOR_SEND_TIMEOUT_MS);
  for (const item of stale) {
    inbox.put(id, { ...item, status: 'failed', error: 'timeout', dispatchStarted: true });
  }
  return stale.length;
}

// Um emissor por diretor. Abas concorrentes podem ler a fila, mas só uma reserva a cabeça.
export function listInbox(inbox: DirectorInbox, id: string) {
  repairDirectorInbox(inbox, id);
  return inbox.list(id);
}

export function applyInboxCommand(inbox: DirectorInbox, store: DirectorStore, id: string, raw: unknown, audit?: AuditSink): boolean {
  const director = store.get(id);
  if (!director || !raw || typeof raw !== 'object') return false;
  const { action, key, text, error, targetId } = raw as Record<string, unknown>;
  if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{1,110}$/.test(key)) return false;
  const items = listInbox(inbox, id);
  const reference = 'inbox:' + key;
  const recorded = director.thread.find(m => m.delegationId === reference);
  if (action === 'enqueue') {
    if (typeof text !== 'string' || !text.trim() || text.length > 20000) return false;
    const files = parsePromptImages((raw as Record<string, unknown>).files);
    if (!files) return false;
    const executionMode = (raw as Record<string, unknown>).executionMode;
    if (executionMode !== undefined && executionMode !== 'plan' && executionMode !== 'build') return false;
    const existing = items.find(i => i.id === key);
    if (existing) return existing.text === text.trim() && existing.executionMode === executionMode
      && JSON.stringify(existing.files ?? []) === JSON.stringify(files);
    if (recorded) return false;
    const saved = !!inbox.put(id, { id: key, trace: key, text, ...(executionMode ? { executionMode } : {}), ...(files.length ? { files } : {}), status: 'pending', recorded: false, createdAt: Date.now() });
    if (saved) audit?.({ area: 'director', kind: 'requested', reference: key, trace: key, actor: 'CEO', target: director.name });
    return saved;
  }
  const failed = items.find(item => item.id === key && item.status === 'failed');
  if (failed) {
    if (action === 'retry') return !failed.dispatchStarted && !items.some(item => item.status === 'sending')
      ? !!inbox.put(id, { ...failed, status: 'pending', error: undefined }) : false;
    if (action === 'discard') return inbox.remove(id, key);
  }
  // Falhas ficam visíveis para revisão e não bloqueiam mensagens posteriores.
  const head = items.find(item => item.status !== 'failed');
  if (!head || head.id !== key) return false;
  if (action === 'check') return head.status === 'sending';
  if (action === 'handoff' && head.status === 'sending') {
    if (typeof targetId !== 'string' || typeof text !== 'string' || !text.trim() || text.length > 12_000) return false;
    const files = parsePromptImages((raw as Record<string, unknown>).files);
    if (!files) return false;
    const target = store.get(targetId);
    const chain = head.handoff?.chain ?? [id];
    if (!target || targetId === id || chain.includes(targetId) || chain.length >= 5) return false;
    const childKey = 'handoff_' + createHash('sha256').update(id + ':' + key + ':' + targetId).digest('hex').slice(0, 32);
    const ref = 'handoff:' + childKey;
    if (store.get(id)?.thread.some(m => m.delegationId === ref)) return true;
    const prior = inbox.list(targetId).find(item => item.id === childKey);
    // Uma ordem dirigida ao remetente não deve ser interpretada novamente pelo destinatário.
    const escapedTarget = target.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const directed = new RegExp('^.{0,80}?[, :]\\s*(?:passe|passa|encaminhe|mande|envie|direcione)\\s+(?:ao|a|para o|para a|pro|pra)\\s+diretor(?:a)?\\s+' + escapedTarget + '\\b[,: ]*', 'i');
    const request = text.trim().replace(directed, '').trim();
    const incoming = 'Solicitação encaminhada por ' + director.name + ' para ' + target.name +
      '. Responda diretamente ao pedido. O painel entregará a resposta ao remetente.\n' + (request || text.trim());
    if (!prior && !inbox.put(targetId, {
      id: childKey, trace: head.trace || head.id, text: incoming.slice(0, 12000), createdAt: Date.now(), status: 'pending', recorded: false,
      ...(head.executionMode ? { executionMode: head.executionMode } : {}),
      ...(files.length ? { files } : {}),
      handoff: { sourceId: id, targetId, chain: [...chain, targetId] },
    })) return false;
    if (!store.get(id)?.thread.some(m => m.delegationId === ref)) {
      store.append(id, { role: 'system', kind: 'note', delegationId: ref, text: 'Encaminhado ao diretor ' + target.name + ' (' + target.pcName + '). Aguardando retorno.' });
      audit?.({ area: 'director', kind: 'forwarded', reference: childKey, trace: head.trace || head.id, actor: director.name, target: target.name });
    }
    return true;
  }
  if (action === 'claim' && head.status === 'pending') {
    const message = recorded ?? store.append(id, {
      role: head.cooperation || head.handoff ? 'director' : 'ceo', text: head.text, delegationId: reference, trace: head.trace || head.id,
      ...(head.cooperation || head.handoff ? { author: store.get((head.handoff ?? head.cooperation)!.sourceId)?.name ?? '' } : {}),
    })?.thread.at(-1);
    if (!message) return false;
    const saved = !!inbox.put(id, { ...head, status: 'sending', startedAt: Date.now(), recorded: true, recordedAt: message.at });
    if (saved) audit?.({ area: 'director', kind: 'accepted', reference: key, trace: head.trace || head.id, actor: director.name });
    return saved;
  }
  if (head.status === 'sending') {
    if (action === 'complete') {
      if (head.cooperation) return false;
      let delivered = false;
      // Encaminhamento ou trabalho em segundo plano ainda não é a resposta final.
      if (head.handoff && (raw as Record<string, unknown>).deferReturn !== true) {
        // Abas abertas antes da atualização podem concluir sem enviar o texto.
        const savedReply = store.get(id)?.thread.findLast(message =>
          message.role === 'director' && message.at > (head.startedAt ?? Infinity) && message.delegationId !== reference)?.text;
        const reply = typeof text === 'string' && text.trim() ? text.trim() : savedReply;
        if (!reply) return false;
        const author = director.name;
        for (const ancestor of head.handoff.chain.slice(0, -1)) {
          const ref = 'return:' + key;
          if (!store.get(ancestor)?.thread.some(m => m.delegationId === ref)) {
            if (!store.append(ancestor, { role: 'director', kind: 'return', author, delegationId: ref,
              trace: head.trace || head.id, text: reply.slice(0, 20_000) })) return false;
          }
          delivered = true;
        }
      }
      const removed = inbox.remove(id, key);
      if (removed && delivered) audit?.({ area: 'director', kind: 'delivered', reference: key,
        trace: head.trace || head.id, actor: director.name, target: 'CEO' });
      return removed;
    }
    if (action === 'fail') {
      const saved = !!inbox.put(id, { ...head, status: 'failed', error: typeof error === 'string' ? error : undefined });
      if (saved) audit?.({ area: 'director', kind: 'failed', reference: key, trace: head.trace || head.id,
        actor: director.name, reason: typeof error === 'string' ? error : 'inbox-failed' });
      return saved;
    }
  }
  return false;
}
