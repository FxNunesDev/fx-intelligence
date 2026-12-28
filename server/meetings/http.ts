// Rotas locais /api/meetings/*: a trava de loopback é conferida em server/http/app.ts.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendJson } from '../http/app';
import { MeetingError } from './errors';
import type { MeetingService } from './service';

function methodNotAllowed(res: ServerResponse, allow: string): void {
  res.setHeader('Allow', allow);
  sendJson(res, 405, { error: 'método não permitido' });
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 512 * 1024) {
        reject(new MeetingError(413, 'Corpo grande demais.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        const parsed = text ? JSON.parse(text) as unknown : {};
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return reject(new MeetingError(400, 'Esperado um objeto JSON.'));
        resolve(parsed as Record<string, unknown>);
      } catch (error) {
        reject(error instanceof MeetingError ? error : new MeetingError(400, 'JSON inválido.'));
      }
    });
    req.on('error', reject);
  });
}

function fail(res: ServerResponse, error: unknown): void {
  if (res.headersSent) return void res.destroy();
  if (error instanceof MeetingError) {
    sendJson(res, error.status, { error: error.message, ...(error.details !== undefined ? { details: error.details } : {}) });
    return;
  }
  sendJson(res, 500, { error: 'erro interno' });
}

export function createMeetingRoutes(service: MeetingService): (req: IncomingMessage, res: ServerResponse, url: URL) => void {
  return (req, res, url) => {
    const method = req.method ?? 'GET';
    const path = url.pathname;
    const readOnly = method === 'GET' || method === 'HEAD';
    if (path === '/api/meetings/status' && readOnly) {
      sendJson(res, 200, service.status());
      return;
    }
    if (!service.enabled) {
      req.resume();
      if (readOnly && path === '/api/meetings') {
        sendJson(res, 200, { enabled: false, meetings: [] });
        return;
      }
      if (readOnly && path === '/api/meetings/options') {
        sendJson(res, 200, { enabled: false, directors: [], specialists: [], workers: [], knowledge: { enabled: false, available: false } });
        return;
      }
      sendJson(res, 503, { enabled: false, error: 'Sala de Reunião desligada (FX_MEETINGS_ENABLED=0).' });
      return;
    }
    if (path === '/api/meetings/options' && readOnly) {
      service.getOptions().then((value) => sendJson(res, 200, value), (error) => fail(res, error));
      return;
    }
    if (path === '/api/meetings') {
      if (readOnly) {
        const meetings = service.list({
          ...(url.searchParams.get('status') ? { status: url.searchParams.get('status')! } : {}),
          ...(url.searchParams.get('q') ? { q: url.searchParams.get('q')! } : {}),
          ...(url.searchParams.get('archived') === '1' ? { includeArchived: true } : {}),
          ...(url.searchParams.get('limit') ? { limit: Number.parseInt(url.searchParams.get('limit')!, 10) || 200 } : {}),
        });
        sendJson(res, 200, { enabled: true, meetings });
        return;
      }
      if (method === 'POST') {
        readBody(req).then(async (body) => {
          const meeting = await service.create(body);
          sendJson(res, 201, { ok: true, meeting });
        }).catch((error) => fail(res, error));
        return;
      }
      methodNotAllowed(res, 'GET, POST');
      return;
    }
    const actionMatch = /^\/api\/meetings\/([^/]+)\/(start|pause|resume|stop|close|archive)$/.exec(path);
    if (actionMatch && method === 'POST') {
      const id = decodeURIComponent(actionMatch[1]);
      const action = actionMatch[2];
      req.resume();
      const run = (async () => {
        if (action === 'start') return service.start(id);
        if (action === 'pause') return service.pause(id);
        if (action === 'resume') return service.resume(id);
        if (action === 'stop') return service.stop(id, 'user-stopped');
        if (action === 'close') return service.close(id);
        return service.archive(id);
      })();
      run.then((meeting) => sendJson(res, 200, { ok: true, meeting }), (error) => fail(res, error));
      return;
    }
    const messagesMatch = /^\/api\/meetings\/([^/]+)\/messages$/.exec(path);
    if (messagesMatch && method === 'POST') {
      readBody(req).then(async (body) => {
        const meeting = await service.addHumanMessage(decodeURIComponent(messagesMatch[1]), body);
        sendJson(res, 200, { ok: true, meeting });
      }).catch((error) => fail(res, error));
      return;
    }
    const approvalMatch = /^\/api\/meetings\/([^/]+)\/approvals\/([^/]+)$/.exec(path);
    if (approvalMatch && method === 'POST') {
      readBody(req).then(async (body) => {
        const meeting = await service.approve(decodeURIComponent(approvalMatch[1]), decodeURIComponent(approvalMatch[2]), body);
        sendJson(res, 200, { ok: true, meeting });
      }).catch((error) => fail(res, error));
      return;
    }
    const decisionMatch = /^\/api\/meetings\/([^/]+)\/decisions\/([^/]+)$/.exec(path);
    if (decisionMatch && method === 'POST') {
      readBody(req).then(async (body) => {
        const meeting = await service.decide(decodeURIComponent(decisionMatch[1]), decodeURIComponent(decisionMatch[2]), body);
        sendJson(res, 200, { ok: true, meeting });
      }).catch((error) => fail(res, error));
      return;
    }
    const handOffMatch = /^\/api\/meetings\/([^/]+)\/actions\/([^/]+)\/hand-off$/.exec(path);
    if (handOffMatch && method === 'POST') {
      readBody(req).then(async (body) => {
        const meeting = await service.handOff(decodeURIComponent(handOffMatch[1]), decodeURIComponent(handOffMatch[2]), body);
        sendJson(res, 200, { ok: true, meeting });
      }).catch((error) => fail(res, error));
      return;
    }
    const oneMatch = /^\/api\/meetings\/([^/]+)$/.exec(path);
    if (oneMatch) {
      const id = decodeURIComponent(oneMatch[1]);
      if (readOnly) {
        try { sendJson(res, 200, { meeting: service.get(id) }); } catch (error) { fail(res, error); }
        return;
      }
      if (method === 'PATCH') {
        readBody(req).then(async (body) => {
          const meeting = await service.updateDraft(id, body);
          sendJson(res, 200, { ok: true, meeting });
        }).catch((error) => fail(res, error));
        return;
      }
      methodNotAllowed(res, 'GET, PATCH');
      return;
    }
    req.resume();
    sendJson(res, 404, { error: 'rota desconhecida' });
  };
}
