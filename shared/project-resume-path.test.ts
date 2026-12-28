import { describe, expect, it } from 'vitest';
import { explicitProjectChild } from './project-resume-path';

const children = [
  { name: 'APP_MONITOR_1.0.0', path: 'R:\\PROJETOS-REMOTOS\\APP_MONITOR_1.0.0' },
  { name: 'portal_gestor', path: 'R:\\PROJETOS-REMOTOS\\portal_gestor' },
];
describe('pasta explícita na retomada', () => {
  it('prioriza o projeto do título quando o pedido cita outro como referência', () => {
    expect(explicitProjectChild(children, 'Trabalhe no APP_MONITOR_1.0.0 localizado no R:', 'Verifique logs em portal_gestor')).toBe(children[0].path);
  });
  it('não escolhe entre vários projetos ou nomes parciais', () => {
    expect(explicitProjectChild(children, 'APP_MONITOR_1.0.0 e portal_gestor', '')).toBeUndefined();
    expect(explicitProjectChild(children, 'APP_MONITOR_1.0.01', '')).toBeUndefined();
  });
  it('localiza um projeto citado mesmo quando a busca trouxe uma subpasta aninhada', () => {
    const nested = [{ name: 'APP-RUNTIME', path: 'R:\\PROJETOS-REMOTOS\\produtos\\APP-RUNTIME' }];
    expect(explicitProjectChild(nested, 'Trabalhe no APP-RUNTIME localizado no R:', 'Investigue a integração')).toBe(nested[0].path);
  });
  it('continua sem adivinhar quando nomes homônimos aparecem em subpastas distintas', () => {
    const nested = [
      { name: 'APP-RUNTIME', path: 'R:\\PROJETOS-REMOTOS\\ativo\\APP-RUNTIME' },
      { name: 'APP-RUNTIME', path: 'R:\\PROJETOS-REMOTOS\\arquivo\\APP-RUNTIME' },
    ];
    expect(explicitProjectChild(nested, 'Trabalhe no APP-RUNTIME', '')).toBeUndefined();
  });
});
