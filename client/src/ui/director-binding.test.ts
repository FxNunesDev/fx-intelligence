import { describe, expect, it } from 'vitest';
import { recoverDirectorBinding } from './director-binding';

describe('vínculo do diretor', () => {
  const director = { name: 'VEGA', directory: 'R:\\projeto', engine: 'codex', modelID: 'gpt-6-luna' };
  const task = { id: 't1', title: 'Diretor VEGA', project: 'R:/projeto', engine: 'codex', model: 'gpt-6-luna' };
  it('recupera somente identidade e configuração únicas', () => {
    expect(recoverDirectorBinding([task], director)).toBe('t1');
    expect(recoverDirectorBinding([{ ...task, engine: 'opencode' }], director)).toBeUndefined();
    expect(recoverDirectorBinding([task, { ...task, id: 't2' }], director)).toBeUndefined();
    expect(recoverDirectorBinding([{ ...task, title: 'Outro agente' }], director)).toBeUndefined();
  });
});
