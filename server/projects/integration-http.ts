// Rotas locais /api/project-integration/*: status e consulta da resolução
// de encaminhamento por projectId estável. Somente leitura e somente local (trava em http/app.ts).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendJson } from '../http/app';
import { tr } from '../../shared/i18n';
import type { ProjectIntegrationService } from './integration';

export function createProjectIntegrationRoutes(
  service: ProjectIntegrationService,
): (req: IncomingMessage, res: ServerResponse, url: URL) => void {
  return (req, res, url) => {
    const method = req.method ?? 'GET';
    const path = url.pathname;
    if (path === '/api/project-integration/status' && (method === 'GET' || method === 'HEAD')) {
      sendJson(res, 200, service.status());
      return;
    }
    if (path === '/api/project-integration/resolve' && (method === 'GET' || method === 'HEAD')) {
      if (!service.enabled) {
        sendJson(res, 503, { enabled: false, error: tr('Integração de projetos desligada (FX_PROJECT_INTEGRATION_ENABLED=0).') });
        return;
      }
      const projectId = (url.searchParams.get('projectId') ?? '').trim();
      if (!projectId) {
        sendJson(res, 400, { enabled: true, error: tr('Informe o projectId estável do projeto.') });
        return;
      }
      const resolution = service.resolveForwarding({
        projectId,
        ...(url.searchParams.get('directorId')?.trim() ? { directorId: url.searchParams.get('directorId')!.trim() } : {}),
        ...(url.searchParams.get('computerId')?.trim() ? { computerId: url.searchParams.get('computerId')!.trim() } : {}),
        ...(url.searchParams.get('pc')?.trim() ? { pc: url.searchParams.get('pc')!.trim() } : {}),
        ...(url.searchParams.get('path')?.trim() ? { path: url.searchParams.get('path')!.trim() } : {}),
        ...(url.searchParams.get('locationId')?.trim() ? { locationId: url.searchParams.get('locationId')!.trim() } : {}),
      });
      sendJson(res, 200, { enabled: true, resolution });
      return;
    }
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST' && method !== 'PATCH' && method !== 'DELETE') {
      res.setHeader('Allow', 'GET, HEAD');
      sendJson(res, 405, { error: tr('método não permitido') });
      return;
    }
    req.resume();
    sendJson(res, 404, { error: tr('rota desconhecida') });
  };
}
