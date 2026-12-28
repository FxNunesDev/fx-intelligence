import type { SpecialistInvocation } from '../../../shared/specialists';

/** A continuação leva apenas o contexto visível da resposta escolhida. */
export function specialistFollowUpObjective(message: string, previous?: Pick<SpecialistInvocation, 'requestText' | 'objective' | 'summary' | 'result'>): string {
  const next = message.trim();
  if (!previous) return next;
  const question = (previous.requestText || previous.objective).slice(0, 3000);
  const answer = (previous.result || previous.summary || '').slice(0, 9000);
  return `${next}\n\nContexto da conversa anterior (referência):\nPedido: ${question}\nResposta: ${answer}`.slice(0, 20000);
}
