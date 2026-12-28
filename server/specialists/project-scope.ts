import type { ProjectForwardingResolver } from '../projects/integration';

/** A junta valida o alvo no catálogo sem exigir que o solicitante seja o diretor operacional dele. */
export function specialistProjectResolver(resolve: ProjectForwardingResolver): ProjectForwardingResolver {
  return ({ directorId: _directorId, ...target }) => resolve(target);
}
