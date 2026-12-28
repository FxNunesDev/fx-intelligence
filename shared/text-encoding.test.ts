import { describe, expect, it } from 'vitest';
import { repairUtf8Mojibake } from './text-encoding';

describe('repairUtf8Mojibake', () => {
  it('corrige mensagens antigas de Workers', () => {
    expect(repairUtf8Mojibake('A pasta informada agrupa vÃ¡rios projetos (pasta-mÃ£e).')).toBe('A pasta informada agrupa vários projetos (pasta-mãe).');
  });
  it('preserva português válido e texto não conversível', () => {
    expect(repairUtf8Mojibake('A pasta-mãe não está acessível.')).toBe('A pasta-mãe não está acessível.');
    expect(repairUtf8Mojibake('Não há vários vÃ¡rios 漢字')).toBe('Não há vários vários 漢字');
  });
});
