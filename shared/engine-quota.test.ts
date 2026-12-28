import { expect, it } from 'vitest';
import { parseEngineQuota, quotaTimeLabel } from './engine-quota';

const at = new Date(2026, 11, 27, 17, 41, 28).getTime();
const day = (d: number, h: number, m: number, month = 11, year = 2026) => new Date(year, month, d, h, m).getTime();
const codex = (when: string) => `You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at ${when}.`;

it('lê a hora em que a cota volta, inclusive com acentuação corrompida e dentro de outro erro', () => {
  expect(parseEngineQuota(codex('6:21 PM'), at)).toEqual({ at, until: day(27, 18, 21) });
  expect(parseEngineQuota('Rejected("Automatic approval review failed: YouΓÇÖve hit your usage limit. ... try again at 6:21 PM.\\nThe action was not executed', at)?.until).toBe(day(27, 18, 21));
});
it('entende meia-noite, virada do dia, data explícita e duração', () => {
  expect(parseEngineQuota(codex('12:05 AM'), at)?.until).toBe(day(28, 0, 5));
  expect(parseEngineQuota(codex('2:10 AM'), at)?.until).toBe(day(28, 2, 10));
  expect(parseEngineQuota(codex('Jan 3rd, 2027 9:15 AM'), at)?.until).toBe(day(3, 9, 15, 0, 2027));
  expect(parseEngineQuota("You've hit your usage limit. Try again in 2 hours 30 minutes.", at)?.until).toBe(at + 9_000_000);
});
it('não inventa hora nem confunde outros erros com cota', () => {
  expect(parseEngineQuota('Free usage limit reached.', at)).toEqual({ at });
  expect(parseEngineQuota('WARNING: This thread is configured to ask a human for approval.', at)).toBeUndefined();
  expect(parseEngineQuota(undefined, at)).toBeUndefined();
});
it('mostra só a hora no mesmo dia e a data nos demais', () => {
  expect(quotaTimeLabel(day(27, 18, 21), at)).toBe('18:21');
  expect(quotaTimeLabel(day(28, 9, 0), at)).toBe('28/12 às 09:00');
});
