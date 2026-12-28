// Rotas locais da base de conhecimento: somente GET status/search, sem caminho vindo do navegador.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { KnowledgeSearchQuery } from '../../shared/knowledge';
import { tr } from '../../shared/i18n';
import type { KnowledgeStore } from './store';

const MAX_QUERY = 2_000;
const MAX_FILTER = 200;
const MAX_LIMIT = 50;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  res.end(data);
}

function methodNotAllowed(res: ServerResponse, allow: string): void {
  res.setHeader('Allow', allow);
  sendJson(res, 405, { error: tr('método não permitido') });
}

export function createKnowledgeRoutes(store: KnowledgeStore): (req: IncomingMessage, res: ServerResponse, url: URL) => void {
  return (req, res, url) => {
    const method = req.method ?? 'GET';
    if (url.pathname === '/api/knowledge/diagnostics') {
      if (method !== 'GET' && method !== 'HEAD') { req.resume(); methodNotAllowed(res, 'GET, HEAD'); return; }
      sendJson(res, 200, store.diagnostics());
      return;
    }
    if (url.pathname === '/api/knowledge/status') {
      if (method !== 'GET' && method !== 'HEAD') { req.resume(); methodNotAllowed(res, 'GET, HEAD'); return; }
      sendJson(res, 200, store.status());
      return;
    }
    if (url.pathname === '/api/knowledge/search') {
      if (method !== 'GET' && method !== 'HEAD') { req.resume(); methodNotAllowed(res, 'GET, HEAD'); return; }
      const q = (url.searchParams.get('q') ?? '').trim();
      if (!q) { sendJson(res, 400, { error: tr('Informe o texto da busca (q).') }); return; }
      if (q.length > MAX_QUERY) { sendJson(res, 400, { error: tr('Consulta grande demais (máximo {0} caracteres).', [MAX_QUERY]) }); return; }
      const projectRaw = url.searchParams.get('project');
      const computerRaw = url.searchParams.get('computer') ?? url.searchParams.get('pc');
      const project = projectRaw?.trim() || undefined;
      const computer = computerRaw?.trim() || undefined;
      if ((project && project.length > MAX_FILTER) || (computer && computer.length > MAX_FILTER)) {
        sendJson(res, 400, { error: tr('Filtro de projeto ou computador inválido.') });
        return;
      }
      const limitRaw = url.searchParams.get('limit');
      let limit: number | undefined;
      if (limitRaw !== null && limitRaw.trim() !== '') {
        if (!/^\d+$/.test(limitRaw.trim())) { sendJson(res, 400, { error: tr('Limite inválido: use um inteiro entre 1 e {0}.', [MAX_LIMIT]) }); return; }
        limit = Number.parseInt(limitRaw.trim(), 10);
        if (limit < 1 || limit > MAX_LIMIT) { sendJson(res, 400, { error: tr('Limite inválido: use um inteiro entre 1 e {0}.', [MAX_LIMIT]) }); return; }
      }
      const query: KnowledgeSearchQuery = {
        q,
        ...(project ? { project } : {}),
        ...(computer ? { computer } : {}),
        ...(limit !== undefined ? { limit } : {}),
      };
      sendJson(res, 200, store.search(query));
      return;
    }
    if (url.pathname === '/api/knowledge/context') {
      if (method !== 'GET' && method !== 'HEAD') { req.resume(); methodNotAllowed(res, 'GET, HEAD'); return; }
      const q = (url.searchParams.get('q') ?? '').trim();
      if (!q) { sendJson(res, 400, { error: tr('Informe o texto da busca (q).') }); return; }
      if (q.length > MAX_QUERY) { sendJson(res, 400, { error: tr('Consulta grande demais (máximo {0} caracteres).', [MAX_QUERY]) }); return; }
      const project = (url.searchParams.get('project') ?? '').trim();
      const computer = (url.searchParams.get('computer') ?? url.searchParams.get('pc') ?? '').trim();
      if (!project || !computer) { sendJson(res, 400, { error: tr('Informe o projeto e o computador para o contexto.') }); return; }
      if (project.length > MAX_FILTER || computer.length > MAX_FILTER) {
        sendJson(res, 400, { error: tr('Filtro de projeto ou computador inválido.') });
        return;
      }
      const economyRaw = (url.searchParams.get('economy') ?? '').trim().toLowerCase();
      const economy = economyRaw === '1' || economyRaw === 'true' || economyRaw === 'sim';
      const destination = (url.searchParams.get('destination') ?? '').trim().slice(0, 400);
      sendJson(res, 200, store.context({ q, project, computer, economy, destination }));
      return;
    }
    req.resume();
    sendJson(res, 404, { error: tr('rota desconhecida') });
  };
}
