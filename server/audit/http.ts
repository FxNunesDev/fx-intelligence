import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AuditSink } from './journal';

// Somente a família da rota é registrada. Caminhos, consultas e corpos podem conter dados privados.
export function auditedAction(path: string, method: string): string | undefined {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return undefined;
  const match = /^\/api\/(directors|conversations|specialists|meetings|projects|project-catalog|project-docs|automations|share|deliveries|fx-workers|opencode|local|pty|spawn|agents|rooms|permissions|updates|world)(?:\/|$)/.exec(path);
  return match ? method + ' /api/' + match[1] : undefined;
}

export function observeHttpAction(req: IncomingMessage, res: ServerResponse, path: string, audit: AuditSink): void {
  const route = auditedAction(path, req.method ?? 'GET');
  if (!route) return;
  const trace = 'http:' + randomUUID();
  res.setHeader('X-FX-Request-Id', trace);
  audit({ area: 'http', kind: 'requested', reference: trace, trace, actor: 'HTTP', target: route });
  let finished = false;
  res.once('finish', () => {
    finished = true;
    audit({ area: 'http', kind: res.statusCode >= 400 ? 'failed' : 'observed',
      reference: trace, trace, actor: 'HTTP', target: route, summary: 'HTTP ' + res.statusCode });
  });
  res.once('close', () => {
    if (!finished) audit({ area: 'http', kind: 'cancelled', reference: trace, trace, actor: 'HTTP', target: route,
      reason: 'Conexão encerrada antes da resposta HTTP.' });
  });
}
