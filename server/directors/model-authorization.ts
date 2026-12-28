import { modelPriceState } from '../../shared/model-normalize';
import { tr } from '../../shared/i18n';

export type DirectorModelPrice = 'free' | 'paid' | 'unknown';
export interface DirectorCatalogModel { id: string; providerID: string; free?: boolean; cost?: unknown; price?: DirectorModelPrice }

/** Consentimento pertence à combinação de computador, motor, provedor e modelo. */
export async function authorizeDirectorModel(
  input: Record<string, unknown>,
  current: Record<string, unknown> | undefined,
  catalog: (pc: string, directory: string) => Promise<readonly DirectorCatalogModel[]>,
): Promise<{ ok: true; paidApproved: boolean } | { ok: false; status: number; error: string }> {
  const merged: Record<string, unknown> = { ...current, ...input, ...(current ? { pc: current.pc } : {}) };
  const ref = merged.ref && typeof merged.ref === 'object' ? merged.ref as { kind?: unknown; workerId?: unknown } : undefined;
  if ((ref?.kind === 'local-opencode' && merged.engine !== 'opencode')
    || (ref?.kind === 'local-codex' && merged.engine !== 'codex')
    || (ref?.kind === 'local-claude' && merged.engine !== 'claude')
    || (ref?.kind === 'fx' && ref.workerId !== merged.pc)) {
    return { ok: false, status: 400, error: tr('Sessão e motor do diretor divergentes.') };
  }
  if (merged.engine === 'codex' || merged.engine === 'claude') return { ok: true, paidApproved: false };
  if (merged.engine !== 'opencode' || typeof merged.pc !== 'string' || typeof merged.directory !== 'string'
    || typeof merged.modelID !== 'string' || typeof merged.providerID !== 'string' || !merged.providerID) {
    return { ok: false, status: 400, error: tr('Informe computador, pasta, provedor e modelo do diretor.') };
  }
  const models = await catalog(merged.pc, merged.directory).catch(() => []);
  const model = models.find((item) => item.id === merged.modelID && item.providerID === merged.providerID);
  if (!model) return { ok: false, status: 400, error: tr('Modelo do diretor indisponível no catálogo deste computador.') };
  const price = model.price === 'unknown' || (model.price === undefined && model.cost === undefined && model.free !== true)
    ? 'unknown' : modelPriceState(model);
  if (price === 'unknown') return { ok: false, status: 403, error: tr('Preço desconhecido: modelo do diretor bloqueado.') };
  const unchanged = !!current && ['pc', 'directory', 'engine', 'modelID', 'providerID'].every((key) => merged[key] === current[key]);
  const approved = input.paidApproved === true || (unchanged && current?.paidApproved === true && input.paidApproved !== false);
  if (price === 'paid' && !approved) return { ok: false, status: 403, error: tr('Modelo pago exige autorização explícita do operador.') };
  return { ok: true, paidApproved: price === 'paid' && approved };
}
