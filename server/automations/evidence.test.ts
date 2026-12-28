import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import type { AutomationCollectorPayload, AutomationRawTask, AutomationEvidenceStat } from '../../shared/automations';
import { AutomationManager } from './manager';
import { authorizedEvidenceRoots, inspectLocalEvidenceFile, resolveAuthorizedEvidencePath, statLocalEvidence } from './evidence';

const roots: string[] = [];
async function workspace(): Promise<{ base: string; root: string; outside: string }> {
  const base = await mkdtemp(join(tmpdir(), 'fx-evidence-path-'));
  roots.push(base);
  const root = join(base, 'autorizado');
  const outside = join(base, 'fora');
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  return { base, root, outside };
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('proteção dos caminhos de evidência', () => {
  it.runIf(process.platform === 'win32')('EVP-01: valida caminho dentro da raiz e recusa UNC, escape relativo e raiz fora do escopo', async () => {
    const { root, outside } = await workspace();
    const file = join(root, 'saida.csv');
    await writeFile(file, 'conteudo', 'utf8');
    const task = { workingDirectory: root };
    expect(resolveAuthorizedEvidencePath('saida.csv', task)).toMatchObject({ ok: true, path: file });
    expect(resolveAuthorizedEvidencePath(file, task)).toMatchObject({ ok: true, path: file });
    expect(resolveAuthorizedEvidencePath('..\\fora\\saida.csv', task).ok).toBe(false);
    expect(resolveAuthorizedEvidencePath('\\\\servidor\\compartilhamento\\saida.csv', task).ok).toBe(false);
    expect(resolveAuthorizedEvidencePath('\\\\?\\C:\\Windows\\win.ini', task).ok).toBe(false);
    expect(resolveAuthorizedEvidencePath(join(outside, 'saida.csv'), task).ok).toBe(false);
    expect(authorizedEvidenceRoots(task, ['\\\\servidor\\compartilhamento\\pasta'])).toEqual([root]);
    const stats = await statLocalEvidence([{ criterionId: 'c1', path: file, root }]);
    expect(stats[0]).toMatchObject({ state: 'ok', reason: 'ok', exists: true });
    expect(stats[0].sizeBytes).toBeGreaterThan(0);
  });

  it('EVP-02: bloqueia junction/link que escapa da raiz e distingue inexistente de acesso negado', async () => {
    const { root, outside } = await workspace();
    await writeFile(join(outside, 'segredo.txt'), 'fora', 'utf8');
    const junction = join(root, 'atalho');
    await symlink(outside, junction, 'junction');

    const escapedFile = join(junction, 'segredo.txt');
    const existing = await inspectLocalEvidenceFile(escapedFile, root);
    expect(existing).toMatchObject({ state: 'denied', reason: 'path-not-authorized' });
    expect(existing.state).not.toBe('ok');

    const escapedMissing = await inspectLocalEvidenceFile(join(junction, 'nao-existe.txt'), root);
    expect(escapedMissing).toMatchObject({ state: 'denied', reason: 'path-not-authorized' });

    const missing = await inspectLocalEvidenceFile(join(root, 'ainda-nao-existe.csv'), root);
    expect(missing).toMatchObject({ state: 'missing', reason: 'missing', exists: false });

    await mkdir(join(root, 'pasta'));
    const dir = await inspectLocalEvidenceFile(join(root, 'pasta'), root);
    expect(dir).toMatchObject({ state: 'not-file', reason: 'not-file', exists: true });

    // Arquivo simbólico: quando o Windows permite criar (desenvolvedor/admin), também deve ser negado.
    const linkFile = join(root, 'link-arquivo.txt');
    try {
      await symlink(join(outside, 'segredo.txt'), linkFile, 'file');
      const linked = await inspectLocalEvidenceFile(linkFile, root);
      expect(linked).toMatchObject({ state: 'denied', reason: 'path-not-authorized' });
    } catch {
      // Sem privilégio para symlink de arquivo no Windows: a junction acima já cobre o redirecionamento.
    }
  });

  it('EVP-03: raiz inexistente, raiz arquivo, raiz UNC e UNC no caminho nunca resultam em sucesso', async () => {
    const { root, base } = await workspace();
    const file = join(root, 'saida.csv');
    await writeFile(file, 'ok', 'utf8');
    const rootIsFile = join(base, 'arquivo.txt');
    await writeFile(rootIsFile, 'x', 'utf8');
    expect(await inspectLocalEvidenceFile(file, join(base, 'nao-existe'))).toMatchObject({ state: 'denied', reason: 'path-not-authorized' });
    expect(await inspectLocalEvidenceFile(file, rootIsFile)).toMatchObject({ state: 'denied', reason: 'path-not-authorized' });
    expect(await inspectLocalEvidenceFile(file, '\\\\servidor\\compartilhamento\\raiz')).toMatchObject({ state: 'denied', reason: 'path-not-authorized' });
    expect(await inspectLocalEvidenceFile('\\\\servidor\\compartilhamento\\arquivo.txt', root)).toMatchObject({ state: 'denied', reason: 'path-not-authorized' });
  });

  it('EVP-05: rejeita raiz redirecionada por junction e raiz com diretório ancestral redirecionado', async () => {
    const { base, outside } = await workspace();
    // Raiz autorizada que é ela própria uma junction.
    const realRoot = join(outside, 'projeto-real');
    await mkdir(realRoot, { recursive: true });
    const file = join(realRoot, 'saida.csv');
    await writeFile(file, 'conteudo', 'utf8');
    const linkedRoot = join(base, 'raiz-link');
    await symlink(realRoot, linkedRoot, 'junction');
    expect(await inspectLocalEvidenceFile(join(linkedRoot, 'saida.csv'), linkedRoot)).toMatchObject({
      state: 'denied', reason: 'path-not-authorized',
    });

    // Raiz cujo diretório ancestral é uma junction.
    const realAncestor = join(outside, 'ancestral-real');
    const realProject = join(realAncestor, 'projeto');
    await mkdir(realProject, { recursive: true });
    await writeFile(join(realProject, 'saida.csv'), 'conteudo', 'utf8');
    const linkedAncestor = join(base, 'ancestral-link');
    await symlink(realAncestor, linkedAncestor, 'junction');
    const rootThroughAncestor = join(linkedAncestor, 'projeto');
    expect(await inspectLocalEvidenceFile(join(rootThroughAncestor, 'saida.csv'), rootThroughAncestor)).toMatchObject({
      state: 'denied', reason: 'path-not-authorized',
    });
  });

  it('EVP-04: automação com evidência apontando para junction não fica com resultado comprovado', async () => {
    const { root, outside } = await workspace();
    await writeFile(join(outside, 'saida.csv'), 'conteudo de fora', 'utf8');
    const junction = join(root, 'atalho');
    await symlink(outside, junction, 'junction');
    const task: AutomationRawTask = {
      taskName: 'Rotina com junction',
      taskPath: '\\FX\\',
      state: 'Ready',
      enabled: true,
      lastRunAt: Date.UTC(2026, 11, 18, 10, 0, 0),
      lastResultCode: 0,
      actions: [{ execute: 'cmd.exe', workingDirectory: root, scriptPath: join(root, 'rotina.bat') }],
    };
    const manager = new AutomationManager({
      file: join(root, '..', 'automations.json'),
      collectLocal: async (): Promise<AutomationCollectorPayload> => ({ ok: true, mode: 'full', complete: true, tasks: [task], collectedAt: Date.now() }),
      now: () => Date.now(),
    });
    await manager.refresh('full');
    const id = manager.snapshot().tasks[0].id;
    expect(manager.addCriterion(id, { path: join(junction, 'saida.csv') })).toMatchObject({ ok: true });
    await manager.verifyTask(id);
    const snap = manager.snapshot();
    expect(snap.tasks[0]).toMatchObject({ technicalStatus: 'ok', businessStatus: 'unknown', businessReason: 'path-not-authorized' });
    expect(snap.summary.businessVerified).toBe(0);
    expect(snap.attention.some((item) => item.kind === 'business-unverified' && item.evidencePath?.includes('saida.csv'))).toBe(true);

    // Acesso negado (simulado pelo coletor local injetado) também não pode comprovar resultado.
    const deniedManager = new AutomationManager({
      file: join(root, '..', 'automations-denied.json'),
      collectLocal: async (): Promise<AutomationCollectorPayload> => ({ ok: true, mode: 'full', complete: true, tasks: [task], collectedAt: Date.now() }),
      now: () => Date.now(),
      statLocalEvidence: async (requests): Promise<AutomationEvidenceStat[]> => requests.map((request) => ({
        criterionId: request.criterionId, path: request.path, state: 'denied', reason: 'access-denied', error: 'EACCES',
      })),
    });
    await deniedManager.refresh('full');
    const deniedId = deniedManager.snapshot().tasks[0].id;
    expect(deniedManager.addCriterion(deniedId, { path: join(root, 'saida.csv') })).toMatchObject({ ok: true });
    await deniedManager.verifyTask(deniedId);
    expect(deniedManager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'unknown', businessReason: 'access-denied' });
  });
});
