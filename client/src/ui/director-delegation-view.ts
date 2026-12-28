import { tr } from '../../../shared/i18n';
import { quotaTimeLabel } from '../../../shared/engine-quota';

/** Pedido que espera a cota do motor. Passada a hora, falta só o agente ou o PC ficar disponível. */
export function queuedDelegationLabel(resumeAt: number | undefined, now = Date.now()): string {
  return resumeAt && resumeAt > now ? tr('Na fila, sem cota até {0}', [quotaTimeLabel(resumeAt, now)]) : tr('Na fila, aguardando o agente');
}

export type DelegationViewStatus = 'pending' | 'active' | 'returned' | 'blocked' | 'cancelled';
export type DelegationFailureKind = 'transport' | 'path' | 'permission' | 'project-rule' | 'executor' | 'timeout' | 'validation';
export type DelegationViewFilter = 'all' | DelegationViewStatus | `blocked:${DelegationFailureKind}`;

export const DELEGATION_FAILURE_KINDS: readonly DelegationFailureKind[] = [
  'transport', 'path', 'permission', 'project-rule', 'executor', 'timeout', 'validation',
];
export const DELEGATION_FAILURE_FILTERS: readonly DelegationViewFilter[] = DELEGATION_FAILURE_KINDS.map(
  (kind) => `blocked:${kind}` as const,
);

export function isDelegationFailureKind(value: unknown): value is DelegationFailureKind {
  return typeof value === 'string' && (DELEGATION_FAILURE_KINDS as readonly string[]).includes(value);
}

export function delegationViewStatus(item: {
  status: string; auto: boolean; mode?: string; error?: string;
}): DelegationViewStatus {
  if (item.status === 'failed' || (item.error && item.status !== 'done')) return 'blocked';
  if (item.status === 'cancelled') return 'cancelled';
  if (item.status === 'done') return 'returned';
  if (item.status === 'dispatching' || item.status === 'sent' || item.status === 'working') return 'active';
  return 'pending';
}

/** Classifica a causa da falha: usa o campo persistido e, em delegações antigas, infere pelo erro. */
export function delegationFailureKind(item: { failureKind?: string; error?: string }): DelegationFailureKind | undefined {
  if (isDelegationFailureKind(item.failureKind)) return item.failureKind;
  const error = item.error ?? '';
  if (!error) return undefined;
  // Retorno explícito do agente com FX_STATUS=ERRO é falha relatada pelo executor, nunca transporte
  // (o texto do relatório pode citar "sem conexão" no CDP/banco/portal sem ser falha de rede do painel).
  if (/FX_STATUS\s*=\s*ERRO|agente respondeu.*mas n[ãa]o concluiu/i.test(error)) return 'executor';
  if (/governan|plano aprovado|regra do projeto|autoriza[çc][ãa]o/i.test(error)) return 'project-rule';
  if (/permiss|acesso negado|access denied|access is denied|unauthorized|0x80070005|acl/i.test(error)) return 'permission';
  if (/unidade .*(n[ãa]o existe|ausente|indispon)|pasta (do projeto|solicitada).*(n[ãa]o existe|inexistente|n[ãa]o est[áa] acess|[áa] acess)|caminho do projeto|raiz da unidade|pasta-m[ãa]e|pasta que agrupa|n[ãa]o [ée] uma pasta de projeto/i.test(error)) return 'path';
  if (/tempo esgotado|timeout|timed out|n[ãa]o respondeu a tempo/i.test(error)) return 'timeout';
  if (/\bcodex\b|sandbox|executor|provedor|provider|open ?code/i.test(error)) return 'executor';
  if (/falha ao enviar|envio ao agente|falha de (?:rede|transporte|conex[ãa]o)|erro de (?:rede|transporte|conex[ãa]o)|\bnetwork\b|\bfetch\b|\bECONN(?:REFUSED|RESET|ABORTED)\b|desconect|worker.*n[ãa]o respondeu|http \d/i.test(error)) return 'transport';
  if (/n[ãa]o confirm|sem confirmar|retorno|respondeu.*n[ãa]o concluiu|formato|valida/i.test(error)) return 'validation';
  return undefined;
}

export function delegationFailureLabel(kind?: DelegationFailureKind): string {
  switch (kind) {
    case 'transport': return tr('falha de transporte');
    case 'path': return tr('pasta do projeto inválida ou indisponível');
    case 'permission': return tr('sem permissão na pasta do projeto');
    case 'project-rule': return tr('bloqueio por regra do projeto');
    case 'executor': return tr('falha do executor');
    case 'timeout': return tr('tempo esgotado');
    case 'validation': return tr('retorno não confirmado');
    default: return tr('falha não classificada');
  }
}

/** Rótulo da causa + detalhe do erro, para o cartão da delegação bloqueada. */
export function delegationFailureDetail(item: {
  status: string; auto: boolean; mode?: string; error?: string; failureKind?: string;
}): string | undefined {
  if (delegationViewStatus(item) !== 'blocked') return undefined;
  const label = delegationFailureLabel(delegationFailureKind(item));
  const cause = (item.error ?? '').trim();
  return cause && cause !== label ? `${label}: ${cause}` : label;
}

export function delegationMatchesFilter(item: {
  status: string; auto: boolean; mode?: string; error?: string; failureKind?: string;
}, filter: DelegationViewFilter): boolean {
  if (filter === 'all') return true;
  const status = delegationViewStatus(item);
  if (!filter.startsWith('blocked:')) return status === filter;
  if (status !== 'blocked') return false;
  return delegationFailureKind(item) === filter.slice('blocked:'.length);
}
