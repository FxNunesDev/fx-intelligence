// Rotas locais /api/specialists/*: catálogo de perfis, convocação, acompanhamento, cancelamento e encerramento.
// A trava de loopback é conferida em server/http/app.ts antes de chamar este handler.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendJson } from '../http/app';
import { tr } from '../../shared/i18n';
import type { SpecialistService } from './service';
import { SpecialistError, sanitizeSpecialistProfile, sensitiveSpecialistProfileChanges, type SpecialistProfileDraft, type SpecialistStore } from './store';

function methodNotAllowed(res: ServerResponse, allow: string): void {
  res.setHeader('Allow', allow);
  sendJson(res, 405, { error: tr('método não permitido') });
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 256 * 1024) {
        reject(new SpecialistError(413, 'Corpo grande demais.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        const parsed = text ? JSON.parse(text) as unknown : {};
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return reject(new SpecialistError(400, 'Esperado um objeto JSON.'));
        resolve(parsed as Record<string, unknown>);
      } catch (error) {
        reject(error instanceof SpecialistError ? error : new SpecialistError(400, 'JSON inválido.'));
      }
    });
    req.on('error', reject);
  });
}

function fail(res: ServerResponse, error: unknown): void {
  if (res.headersSent) return void res.destroy();
  if (error instanceof SpecialistError) {
    sendJson(res, error.status, { error: error.message, ...(error.details !== undefined ? { details: error.details } : {}) });
    return;
  }
  sendJson(res, 500, { error: tr('erro interno') });
}

export function createSpecialistRoutes(
  service: SpecialistService,
  store: SpecialistStore,
): (req: IncomingMessage, res: ServerResponse, url: URL) => void {
  return (req, res, url) => {
    const method = req.method ?? 'GET';
    const path = url.pathname;
    if (path === '/api/specialists/status' && (method === 'GET' || method === 'HEAD')) {
      sendJson(res, 200, service.status());
      return;
    }
    if (!service.enabled) {
      req.resume();
      const readOnly = method === 'GET' || method === 'HEAD';
      if (readOnly && path === '/api/specialists') {
        sendJson(res, 200, { enabled: false, profiles: [], invocations: [] });
      } else if (readOnly && path === '/api/specialists/invocations') {
        sendJson(res, 200, { enabled: false, invocations: [] });
      } else if (readOnly && path === '/api/specialists/profiles/audit') {
        sendJson(res, 200, { enabled: false, audit: [] });
      } else {
        sendJson(res, 503, { enabled: false, error: tr('Especialistas estão desligados.') });
      }
      return;
    }
    if (path === '/api/specialists' && (method === 'GET' || method === 'HEAD')) {
      sendJson(res, 200, service.snapshot({
        ...(url.searchParams.get('directorId') ? { directorId: url.searchParams.get('directorId')! } : {}),
        ...(url.searchParams.get('profileId') ? { profileId: url.searchParams.get('profileId')! } : {}),
        ...(url.searchParams.get('status') ? { status: url.searchParams.get('status')! } : {}),
      }));
      return;
    }
    if (path === '/api/specialists/profiles/audit' && (method === 'GET' || method === 'HEAD')) {
      sendJson(res, 200, {
        enabled: true,
        audit: store.listProfileAudit(url.searchParams.get('profileId')?.trim() || undefined),
      });
      return;
    }
    if (path === '/api/specialists/proposals' && method === 'POST') {
      readBody(req).then((body) => {
        const proposal = store.createProposal(body);
        sendJson(res, 200, { ok: true, proposal });
      }).catch((error) => fail(res, error));
      return;
    }
    const proposalMatch = /^\/api\/specialists\/proposals\/([^/]+)$/.exec(path);
    if (proposalMatch && method === 'DELETE') {
      req.resume();
      const removed = store.removeProposal(decodeURIComponent(proposalMatch[1]));
      sendJson(res, removed ? 200 : 404, { ok: removed });
      return;
    }
    if (path === '/api/specialists/profiles' && method === 'POST') {
      readBody(req).then(async (body) => {
        const draft = sanitizeSpecialistProfile(body as SpecialistProfileDraft);
        if (draft.enabled) await service.validateProfileModel(draft);
        const profile = store.createProfile(body as SpecialistProfileDraft, {
          ...(typeof body.actor === 'string' ? { actor: body.actor } : {}),
        });
        sendJson(res, 200, { ok: true, profile });
      }).catch((error) => fail(res, error));
      return;
    }
    const profileMatch = /^\/api\/specialists\/profiles\/([^/]+)$/.exec(path);
    if (profileMatch) {
      const id = decodeURIComponent(profileMatch[1]);
      if (method === 'PATCH') {
        readBody(req).then(async (body) => {
          const existing = store.getProfile(id);
          if (!existing) throw new SpecialistError(404, tr('Perfil de especialista não encontrado.'));
          const draft = sanitizeSpecialistProfile({ ...body, id } as SpecialistProfileDraft, existing);
          const meta = {
            ...(typeof body.actor === 'string' ? { actor: body.actor } : {}),
            confirmSensitive: body.confirmSensitive === true,
          };
          const sensitive = existing.enabled ? sensitiveSpecialistProfileChanges(existing, draft) : [];
          if (existing.enabled && sensitive.length && !meta.confirmSensitive) {
            throw new SpecialistError(409, tr('Alterações sensíveis em perfil habilitado exigem confirmação explícita (modelo, política de custo ou escopo).'), {
              requiresConfirmation: true,
              changes: sensitive,
            });
          }
          if (draft.enabled && (!existing.enabled || sensitive.length > 0)) {
            await service.validateProfileModel(draft);
          }
          const profile = store.updateProfile(id, body as SpecialistProfileDraft, meta);
          sendJson(res, 200, { ok: true, profile });
        }).catch((error) => fail(res, error));
        return;
      }
      if (method === 'DELETE') {
        req.resume();
        const actor = url.searchParams.get('actor')?.trim() || undefined;
        const removed = store.removeProfile(id, actor ? { actor } : {});
        sendJson(res, removed ? 200 : 404, { ok: removed });
        return;
      }
    }
    if (path === '/api/specialists/invocations' && method === 'POST') {
      readBody(req).then(async (body) => {
        const invocation = await service.invoke({
          directorId: String(body.directorId ?? ''),
          profileId: String(body.profileId ?? ''),
          ...(typeof body.projectId === 'string' ? { projectId: body.projectId } : {}),
          ...(typeof body.locationId === 'string' ? { locationId: body.locationId } : {}),
          project: String(body.project ?? ''),
          pc: String(body.pc ?? ''),
          objective: String(body.objective ?? ''),
          ...(typeof body.requestText === 'string' ? { requestText: body.requestText } : {}),
          ...(typeof body.parentDelegationId === 'string' ? { parentDelegationId: body.parentDelegationId } : {}),
          ...(typeof body.chainId === 'string' ? { chainId: body.chainId } : {}),
          ...(body.complexity === 'low' || body.complexity === 'medium' || body.complexity === 'high' ? { complexity: body.complexity } : {}),
          ...(body.mode === 'plan' || body.mode === 'build' ? { mode: body.mode } : {}),
          ...(typeof body.paidApproved === 'boolean' ? { paidApproved: body.paidApproved } : {}),
          ...(typeof body.approvedBy === 'string' ? { approvedBy: body.approvedBy } : {}),
          ...(typeof body.maxCostUsd === 'number' ? { maxCostUsd: body.maxCostUsd } : {}),
        });
        sendJson(res, 202, { ok: true, invocation });
      }).catch((error) => fail(res, error));
      return;
    }
    if (path === '/api/specialists/invocations' && (method === 'GET' || method === 'HEAD')) {
      sendJson(res, 200, { invocations: store.listInvocations().slice(0, 200) });
      return;
    }
    const invocationMatch = /^\/api\/specialists\/invocations\/([^/]+)(?:\/(cancel|close))?$/.exec(path);
    if (invocationMatch) {
      const id = decodeURIComponent(invocationMatch[1]);
      const action = invocationMatch[2];
      if (!action && (method === 'GET' || method === 'HEAD')) {
        const invocation = service.getInvocation(id);
        if (!invocation) sendJson(res, 404, { error: tr('Invocação de especialista não encontrada.') });
        else sendJson(res, 200, { invocation });
        return;
      }
      if (action === 'cancel' && method === 'POST') {
        req.resume();
        service.cancelInvocation(id).then((invocation) => sendJson(res, 200, { ok: true, invocation }), (error) => fail(res, error));
        return;
      }
      if (action === 'close' && method === 'POST') {
        req.resume();
        service.closeInvocation(id).then((invocation) => sendJson(res, 200, { ok: true, invocation }), (error) => fail(res, error));
        return;
      }
    }
    req.resume();
    if (path.startsWith('/api/specialists')) {
      if (method !== 'GET' && method !== 'POST' && method !== 'PATCH' && method !== 'DELETE') return methodNotAllowed(res, 'GET, POST, PATCH, DELETE');
      sendJson(res, 404, { error: tr('rota desconhecida') });
      return;
    }
    sendJson(res, 404, { error: tr('rota desconhecida') });
  };
}
