import { describe, expect, it } from 'vitest';
import { directorTaskMatches, isDirectorExecutor } from './binding';

it('separa sessões de diretores dos agentes executores', () => {
  const refs = [
    { kind: 'fx' as const, workerId: 'srv', taskId: 'noah' },
    { kind: 'local-codex' as const, threadId: 'thread', directory: 'C:\\app' },
  ];
  expect(isDirectorExecutor(refs, { workerId: 'srv', taskId: 'noah' })).toBe(true);
  expect(isDirectorExecutor(refs, { workerId: 'srv', taskId: 'fabio' })).toBe(false);
  expect(isDirectorExecutor(refs, { workerId: 'outro', taskId: 'noah' })).toBe(false);
  expect(isDirectorExecutor(refs, { sessionId: 'thread' })).toBe(true);
});

describe('vínculo real do diretor', () => {
  const config = { engine: 'codex', modelID: 'gpt-6-luna', effort: 'medium', directory: 'R:\\PROJETOS-REMOTOS' };
  const task = { engine: 'codex', model: 'gpt-6-luna', effort: 'medium', project: 'R:\\PROJETOS-REMOTOS' };
  it('aceita a sessão correspondente, inclusive separadores equivalentes', () => {
    expect(directorTaskMatches(config, { ...task, project: 'r:/PROJETOS-REMOTOS/' })).toBe(true);
  });
  it('recusa sessões antigas, modelo, nível ou pasta divergentes', () => {
    expect(directorTaskMatches(config, undefined)).toBe(false);
    for (const patch of [{ engine: 'opencode' }, { model: 'outro' }, { effort: 'low' }, { project: 'C:\\outra' }]) {
      expect(directorTaskMatches(config, { ...task, ...patch })).toBe(false);
    }
  });
  it('confere vínculo Claude no Worker por modelo, nível, pasta e provedor claude', () => {
    const claude = { engine: 'claude', modelID: 'sonnet', effort: 'medium', directory: 'R:\\x' };
    const bound = { engine: 'claude', model: 'sonnet', provider: 'claude', effort: 'medium', project: 'R:\\x' };
    expect(directorTaskMatches(claude, bound)).toBe(true);
    expect(directorTaskMatches(claude, { ...bound, provider: 'codex' })).toBe(false);
    expect(directorTaskMatches(claude, { ...bound, model: 'opus' })).toBe(false);
    expect(directorTaskMatches({ ...claude, effort: 'high' }, bound)).toBe(false);
  });
  it('confere também o provedor do OpenCode', () => {
    const open = { engine: 'opencode', modelID: 'm', providerID: 'p', effort: 'low', directory: 'R:\\x' };
    const bound = { engine: 'opencode', model: 'm', provider: 'p', effort: 'low', project: 'R:\\x' };
    expect(directorTaskMatches(open, bound)).toBe(true);
    expect(directorTaskMatches(open, { ...bound, provider: 'outro' })).toBe(false);
  });
});
