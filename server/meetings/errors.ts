// Erro de domínio da Sala de Reunião, com status HTTP associado.
export class MeetingError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'MeetingError';
  }
}
