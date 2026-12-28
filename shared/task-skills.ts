import type { SpecialistRole } from './specialists';

/** Habilidades internas curtas. O papel do perfil seleciona uma única habilidade. */
export const TASK_SKILLS: Readonly<Record<SpecialistRole, { readonly id: string; readonly guidance: string }>> = {
  investigacao: {
    id: 'investigacao',
    guidance: 'Inspecione as fontes autorizadas em modo somente leitura. Separe fatos de hipóteses, cite caminhos e evidências, e indique o que falta verificar.',
  },
  implementacao: {
    id: 'implementacao',
    guidance: 'Identifique os arquivos e testes relevantes. Faça apenas as mudanças necessárias no escopo autorizado, valide com testes locais e relate o resultado real e as limitações.',
  },
  revisao: {
    id: 'revisao',
    guidance: 'Revise em modo somente leitura de forma independente. Procure regressões e riscos, priorize achados por impacto e cite evidências e caminhos; informe quando não houver achados.',
  },
};

/** Não aceita instruções, caminhos ou nomes de skills fornecidos pela tarefa. */
export function taskSkillForRole(role: SpecialistRole): string {
  const skill = Object.prototype.hasOwnProperty.call(TASK_SKILLS, role) ? TASK_SKILLS[role] : undefined;
  return skill ? `[HABILIDADE INTERNA: ${skill.id}]\n${skill.guidance}` : '';
}
