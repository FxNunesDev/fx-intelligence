import type { OfficeSnapshot } from '../../shared/types';
import type { AuditSink } from './journal';

/** Observes actual office transitions without copying commands or transcripts. */
export class OfficeAuditObserver {
  private states = new Map<string, { key: string; status: string }>();
  private errors = new Set<string>();
  private activities = new Set<string>();
  constructor(private readonly record: AuditSink) {}
  ingest(snapshot: OfficeSnapshot): void {
    if (snapshot.meta.demo) return;
    const rooms = new Map(snapshot.rooms.map(room => [room.id, room.path]));
    const live = new Set<string>();
    for (const agent of snapshot.agents) {
      live.add(agent.id);
      const previous = this.states.get(agent.id);
      const state = `${agent.sessionId}:${agent.status}:${agent.statusSince}`;
      const project = rooms.get(agent.roomId);
      if (previous && previous.key !== state) {
        this.record({ area: 'worker', kind: 'observed', reference: agent.id + ':' + agent.statusSince,
          trace: 'office:' + agent.id + ':' + agent.sessionId, project, actor: agent.name,
          summary: previous.status + ' → ' + agent.status });
      }
      this.states.set(agent.id, { key: state, status: agent.status });
      for (const activity of agent.recent) {
        const key = agent.id + ':' + activity.id;
        if (!this.activities.has(key)) {
          this.activities.add(key);
          // A fonte informa a atividade observada, sem confirmar o efeito no arquivo.
          // Não copiar comandos, caminhos, argumentos ou saída da ferramenta.
          if (previous && activity.tool) {
            const tool = activity.tool.replace(/[^\p{L}\p{N}_.-]/gu, '').slice(0, 80);
            if (tool) this.record({ area: 'worker', kind: 'observed', reference: key,
              trace: 'office:' + agent.id + ':' + agent.sessionId, project, actor: agent.name,
              summary: activity.kind + ': ' + tool });
          }
        }
        if (activity.kind === 'error' && !this.errors.has(key)) {
          this.errors.add(key);
          // Existing activities on first sight are historical, so do not present them as new failures.
          if (previous) this.record({ area: 'worker', kind: 'failed', reference: key, project,
            actor: agent.name, reason: 'agent-activity-error' });
        }
      }
    }
    for (const id of this.states.keys()) if (!live.has(id)) this.states.delete(id);
    if (this.errors.size > 50_000) this.errors.clear();
    if (this.activities.size > 50_000) this.activities.clear();
  }
}
