// Cota esgotada do motor (Codex/Claude): extrai do erro a hora em que a cota volta.
// A hora vem no relógio do PC que executou o motor; os PCs do FX usam o mesmo fuso do painel.

export interface EngineQuota {
  /** Momento informado pelo motor; ausente quando o erro não traz a hora. */
  until?: number;
  at: number;
}

const LIMIT = /usage[_ ]limit|hit your (?:\w+ )?limit|limite de uso/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const UNIT_MS: Record<string, number> = { day: 86_400_000, hour: 3_600_000, minute: 60_000, second: 1_000 };

export function parseEngineQuota(message: string | undefined, at: number): EngineQuota | undefined {
  if (!message || !LIMIT.test(message)) return undefined;
  const relative = /try again in ((?:\d+ (?:day|hour|minute|second)s?[ ,]*(?:and )?)+)/i.exec(message);
  if (relative) {
    const total = [...relative[1].matchAll(/(\d+) (day|hour|minute|second)/gi)]
      .reduce((sum, part) => sum + Number(part[1]) * UNIT_MS[part[2].toLowerCase()], 0);
    return { at, until: at + total };
  }
  const clock = /(?:try again at|resets(?: at)?) (?:([a-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)?,? (?:(\d{4}),? )?(?:at )?)?(\d{1,2})(?::(\d{2}))? ?(am|pm)?/i.exec(message);
  if (!clock) return { at };
  const [, monthName, day, year, rawHour, minute, half] = clock;
  let hour = Number(rawHour);
  if (half) hour = hour % 12 + (half.toLowerCase() === 'pm' ? 12 : 0);
  const until = new Date(at);
  if (monthName) {
    const month = MONTHS.indexOf(monthName.toLowerCase());
    if (month < 0) return { at };
    until.setFullYear(year ? Number(year) : until.getFullYear(), month, Number(day));
  }
  until.setHours(hour, Number(minute ?? 0), 0, 0);
  // Sem data, uma hora que já passou se refere ao dia seguinte (tolerância de 1 min pelo arredondamento).
  if (!monthName && until.getTime() < at - 60_000) until.setDate(until.getDate() + 1);
  if (monthName && !year && until.getTime() < at - 86_400_000) until.setFullYear(until.getFullYear() + 1);
  return Number.isFinite(until.getTime()) ? { at, until: until.getTime() } : { at };
}

/** "18:21" no mesmo dia; "28/12 às 09:00" em outro dia. */
export function quotaTimeLabel(until: number, now = Date.now()): string {
  const date = new Date(until);
  const time = date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return date.toDateString() === new Date(now).toDateString() ? time
    : date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' às ' + time;
}
