import { directorExecutionKey, type DirectorCooperation } from '../../shared/director-cooperation';
import type { ProjectForwardingResolver } from '../projects/integration';
import type { DirectorInbox, InboxItem } from './inbox';
import type { DirectorRecord, DirectorStore } from './store';

export type CooperationCost = 'free' | 'paid' | 'codex-plan' | 'claude-plan' | 'unknown';
export interface CooperationDeps {
  directors: DirectorStore;
  inbox: DirectorInbox;
  resolveProject: ProjectForwardingResolver;
  modelCost: (director: DirectorRecord) => Promise<CooperationCost>;
}

export async function validateCooperation(deps: CooperationDeps, targetId: string, item: InboxItem): Promise<boolean> {
  const c = item.cooperation;
  if (!c || c.targetId !== targetId || !deps.directors.get(c.sourceId)) return false;
  const target = deps.directors.get(targetId);
  if (!target || target.mode !== 'plan' || directorExecutionKey(target) !== c.modelKey) return false;
  const project = deps.resolveProject({ projectId: c.projectId, pc: target.pc });
  if (project.status !== 'resolved' || project.path !== c.projectPath ||
      (project.directorId !== c.sourceId && project.directorId !== targetId)) return false;
  return await deps.modelCost(target).catch(() => 'unknown') === c.costKind;
}

const clean = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const reference = (key: string, part: string) => `coop:${key}:${part}`;

export async function requestCooperation(deps: CooperationDeps, raw: unknown): Promise<{ ok: boolean; error?: string; key?: string }> {
  const body = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const key = clean(body.key, 110);
  const sourceId = clean(body.sourceId, 120);
  const targetId = clean(body.targetId, 120);
  const projectId = clean(body.projectId, 120);
  const text = clean(body.text, 12_000);
  const actor = clean(body.actor, 120);
  if (!/^coop_[a-zA-Z0-9_-]{8,100}$/.test(key) || !sourceId || !targetId || sourceId === targetId ||
      !projectId || !text || !actor || body.authorized !== true || body.costApproved !== true) {
    return { ok: false, error: 'Informe origem, destino, projeto, consulta e aprovação explícita do modelo.' };
  }
  const source = deps.directors.get(sourceId);
  const target = deps.directors.get(targetId);
  if (!source || !target || target.mode !== 'plan' || body.modelKey !== directorExecutionKey(target)) {
    return { ok: false, error: 'Diretor ou configuração aprovada diverge. Use o modo de planejamento.' };
  }
  const resolved = deps.resolveProject({ projectId, pc: target.pc });
  if (resolved.status !== 'resolved' || (resolved.directorId !== sourceId && resolved.directorId !== targetId)) {
    return { ok: false, error: 'Projeto sem local autorizado ou sem vínculo com origem/destino.' };
  }
  const costKind = await deps.modelCost(target).catch(() => 'unknown' as const);
  if (costKind === 'unknown') return { ok: false, error: 'Preço do modelo não confirmado.' };
  // Revalida após a consulta de catálogo.
  const fresh = deps.directors.get(targetId);
  if (!fresh || directorExecutionKey(fresh) !== body.modelKey) return { ok: false, error: 'Modelo mudou durante a aprovação.' };
  const metadata: DirectorCooperation = { sourceId, targetId, projectId, projectPath: resolved.path, modelKey: directorExecutionKey(fresh), costKind };
  const existing = deps.inbox.list(targetId).find(item => item.id === key);
  if (existing) return JSON.stringify(existing.cooperation) === JSON.stringify(metadata) && existing.text.includes(text)
    ? { ok: true, key } : { ok: false, error: 'Identificador já utilizado.' };
  if (source.thread.some(m => m.delegationId === reference(key, 'request'))) return { ok: false, error: 'Consulta já registrada.' };
  const message = [
    `Consulta autorizada por ${actor} de ${source.name} para ${target.name}.`,
    `Projeto: ${resolved.projectName} (${projectId}).`,
    `Consulta: ${text}`,
    'Responda somente sobre este projeto, em modo de planejamento. Não execute alterações, não encaminhe a outros diretores e não inicie reuniões.',
  ].join('\n');
  const item: InboxItem = { id: key, text: message, createdAt: Date.now(), status: 'pending', recorded: false, cooperation: metadata };
  if (!deps.inbox.put(targetId, item)) return { ok: false, error: 'Fila do destino indisponível.' };
  deps.directors.append(sourceId, {
    role: 'system', kind: 'note', delegationId: reference(key, 'request'),
    text: `Consulta ${key} enviada a ${target.name} sobre ${resolved.projectName}. Aprovação: ${actor}; modelo: ${fresh.modelID}.`,
  });
  return { ok: true, key };
}

export function completeCooperation(deps: Pick<CooperationDeps, 'directors' | 'inbox'>, targetId: string, key: string, replyRaw: unknown): boolean {
  const item = deps.inbox.list(targetId).find(entry => entry.status !== 'failed');
  const reply = clean(replyRaw, 20_000);
  if (!item || item.id !== key || item.status !== 'sending' || !item.cooperation || !reply) return false;
  const { sourceId, targetId: expectedTarget, projectId } = item.cooperation;
  const source = deps.directors.get(sourceId);
  const target = deps.directors.get(targetId);
  if (!source || !target || expectedTarget !== targetId) return false;
  for (const [id, part] of [[targetId, 'target'], [sourceId, 'reply']] as const) {
    const director = deps.directors.get(id);
    if (!director?.thread.some(m => m.delegationId === reference(key, part))) {
      if (!deps.directors.append(id, {
        role: 'director', kind: 'return', author: target.name, delegationId: reference(key, part),
        text: `Retorno da consulta ${key} · projeto ${projectId}\n${reply}`,
      })) return false;
    }
  }
  return deps.inbox.remove(targetId, key);
}
