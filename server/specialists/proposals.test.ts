import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { SpecialistStore } from './store';

describe('propostas de projetos novos', () => {
  it('persiste somente contexto de proposta sem criar perfil, alvo ou invocação', () => {
    const tmp = tempDir('fx-proposal-');
    try {
      const file = join(tmp.dir, 'specialists.json');
      const store = new SpecialistStore(file);
      const proposal = store.createProposal({ name: 'Projeto novo', objective: 'Planejar integração', role: 'investigacao', context: 'Contexto', actor: 'Fábio', path: 'C:\\ignorar' });
      expect(proposal).not.toHaveProperty('path');
      const restored = new SpecialistStore(file);
      expect(restored.listProposals()).toEqual([proposal]);
      expect(restored.listProfiles()).toEqual([]);
      expect(restored.listInvocations()).toEqual([]);
      expect(restored.removeProposal(proposal.id)).toBe(true);
      expect(new SpecialistStore(file).listProposals()).toEqual([]);
    } finally { tmp.cleanup(); }
  });
});
