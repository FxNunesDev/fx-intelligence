import type { MeetingRecord } from '../../shared/meetings';

/** Consolida apenas material registrado na reunião para revisão do proprietário. */
export function productPlanDecision(meeting: MeetingRecord): MeetingRecord['decisions'][number] {
  const section = (title: string, lines: string[], limit: number) =>
    `${title}\n${lines.length ? lines.join('\n').slice(0, limit) : 'Não informado na reunião.'}`;
  const text = [
    section('Objetivo', [meeting.agenda.objective], 500),
    section('Propostas', meeting.proposals.map((p) => `• ${p.title}: ${p.text}`), 1500),
    section('Divergências e riscos', meeting.divergences.map((d) => `• ${d.topic}: ${d.positions.map((p) => p.text).join('; ')}`), 800),
    section('Próximos passos propostos', meeting.actions.map((a) => `• ${a.title}: ${a.description}`), 800),
  ].join('\n\n').slice(0, 4000);
  return {
    id: `${meeting.id}_product_plan`, title: 'Plano do produto', text,
    proposalIds: meeting.proposals.slice(0, 20).map((p) => p.id),
    status: 'proposed', requiresHumanApproval: true,
  };
}
