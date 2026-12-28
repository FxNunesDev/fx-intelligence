import { describe, expect, it } from 'vitest';
import { authorizeDirectorModel } from './model-authorization';

const base = { pc: 'local', directory: 'C:\\Projeto', engine: 'opencode', modelID: 'free', providerID: 'p', ref: { kind: 'local-opencode', sessionId: 's' } };
const catalog = async () => [
  { id: 'free', providerID: 'p', cost: { input: 0, output: 0 } },
  { id: 'paid', providerID: 'p', cost: { input: 1, output: 1 } },
  { id: 'unknown', providerID: 'p', free: false, price: 'unknown' as const },
];

describe('autorização do modelo do diretor', () => {
  it('bloqueia modelo ausente, provedor errado, desconhecido e sessão divergente', async () => {
    for (const patch of [{ modelID: 'missing' }, { providerID: 'other' }, { modelID: 'unknown', paidApproved: true }, { engine: 'codex' }]) {
      expect(await authorizeDirectorModel({ ...base, ...patch }, undefined, catalog)).toMatchObject({ ok: false });
    }
    expect(await authorizeDirectorModel(base, undefined, catalog)).toEqual({ ok: true, paidApproved: false });
  });
  it('exige consentimento para o modelo pago e não o transfere a outra seleção', async () => {
    expect(await authorizeDirectorModel({ ...base, modelID: 'paid' }, undefined, catalog)).toMatchObject({ ok: false, status: 403 });
    const paid = { ...base, modelID: 'paid', paidApproved: true };
    expect(await authorizeDirectorModel({}, paid, catalog)).toEqual({ ok: true, paidApproved: true });
    expect(await authorizeDirectorModel({ paidApproved: true }, { ...paid, paidApproved: false }, catalog)).toEqual({ ok: true, paidApproved: true });
    expect(await authorizeDirectorModel({ directory: 'C:\\Outro' }, paid, catalog)).toMatchObject({ ok: false, status: 403 });
    expect(await authorizeDirectorModel({ paidApproved: false }, paid, catalog)).toMatchObject({ ok: false, status: 403 });
  });
  it('falha fechado sem catálogo e mantém Codex separado', async () => {
    const unavailable = async () => { throw new Error('offline'); };
    expect(await authorizeDirectorModel(base, undefined, unavailable)).toMatchObject({ ok: false });
    expect(await authorizeDirectorModel({ ...base, engine: 'codex', ref: { kind: 'local-codex' } }, undefined, unavailable)).toEqual({ ok: true, paidApproved: false });
  });
  it('aceita Claude local como motor de plano e recusa vínculo divergente', async () => {
    const unavailable = async () => { throw new Error('offline'); };
    const claude = { pc: 'local', directory: 'C:\\Projeto', engine: 'claude', modelID: 'sonnet', effort: 'medium', ref: { kind: 'local-claude', directory: 'C:\\Projeto' } };
    expect(await authorizeDirectorModel(claude, undefined, unavailable)).toEqual({ ok: true, paidApproved: false });
    expect(await authorizeDirectorModel({ ...claude, engine: 'codex' }, undefined, unavailable)).toMatchObject({ ok: false, status: 400 });
  });
});
