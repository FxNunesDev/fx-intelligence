import { describe, expect, it } from 'vitest';
import {
  claudePrompt,
  claudePromptArgs,
  parseClaudePromptResult,
  type ClaudeRunResult,
  type ClaudeRunner,
} from './local';

const ok = (result: string, sessionId: string): ClaudeRunResult => ({
  stdout: JSON.stringify({
    type: 'result', is_error: false, result, session_id: sessionId, total_cost_usd: 0.01,
    usage: { input_tokens: 2, output_tokens: 4, cache_read_input_tokens: 10, cache_creation_input_tokens: 3 },
  }),
  stderr: '',
  code: 0,
});

describe('executor local do Claude', () => {
  it('monta os argumentos de nova sessão e de retomada no modo certo', () => {
    const fresh = claudePromptArgs({ sessionId: 'novo', model: 'sonnet', effort: 'low', mode: 'plan' });
    expect(fresh).toEqual(['-p', '--output-format', 'json', '--permission-mode', 'plan', '--session-id', 'novo', '--model', 'sonnet', '--effort', 'low']);
    const resumed = claudePromptArgs({ threadId: 'antigo', model: 'opus', effort: 'medium', mode: 'build' });
    expect(resumed).toEqual(['-p', '--output-format', 'json', '--permission-mode', 'acceptEdits', '--resume', 'antigo', '--model', 'opus', '--effort', 'medium']);
    expect(claudePromptArgs({ threadId: 'x', effort: 'default' })).not.toContain('--effort');
  });

  it('interpreta a resposta JSON e o erro sem confundir texto vazio', () => {
    expect(parseClaudePromptResult(ok('OK', 'sess-1'))).toEqual({
      answer: 'OK', threadId: 'sess-1', costUSD: 0.01, tokensIn: 15, tokensOut: 4,
    });
    expect(() => parseClaudePromptResult({ stdout: JSON.stringify({ type: 'result', is_error: true, result: 'sem permissão' }), stderr: '', code: 0 }))
      .toThrow('sem permissão');
    expect(() => parseClaudePromptResult({ stdout: JSON.stringify({ type: 'result', result: '' }), stderr: '', code: 0 }))
      .toThrow();
    expect(() => parseClaudePromptResult({ stdout: 'não é json', stderr: 'falhou', code: 1 })).toThrow('falhou');
  });

  it('explica que o login do Claude precisa ser feito neste PC quando o OAuth falha', () => {
    const authFailure: ClaudeRunResult = {
      stdout: JSON.stringify({ type: 'result', is_error: true, result: 'Failed to authenticate: OAuth session expired and could not be refreshed' }),
      stderr: '', code: 0,
    };
    expect(() => parseClaudePromptResult(authFailure)).toThrow(/claude auth login/);
    expect(() => parseClaudePromptResult(authFailure)).toThrow(/cada computador/);
  });

  it('cria uma sessão nova com id conhecido e envia o pedido pelo stdin', async () => {
    const seen: Array<{ args: string[]; input: string; cwd: string }> = [];
    const run: ClaudeRunner = async (_bin, args, input, cwd) => {
      seen.push({ args, input, cwd });
      return ok('OK', args[args.indexOf('--session-id') + 1]);
    };
    const ids: string[] = [];
    const result = await claudePrompt('claude', {
      directory: 'C:\\Projetos\\App', prompt: 'Responda OK', model: 'sonnet', effort: 'low', mode: 'plan',
      onSessionId: (id) => ids.push(id),
    }, { run, newId: () => 'uuid-fixo' });
    expect(result).toMatchObject({ answer: 'OK', threadId: 'uuid-fixo' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ input: 'Responda OK', cwd: 'C:\\Projetos\\App' });
    expect(seen[0].args).toContain('--session-id');
    expect(seen[0].args[seen[0].args.indexOf('--session-id') + 1]).toBe('uuid-fixo');
    expect(ids).toEqual(['uuid-fixo']);
  });

  it('retoma a sessão existente e cai para sessão nova quando a antiga não existe', async () => {
    const calls: string[][] = [];
    const run: ClaudeRunner = async (_bin, args) => {
      calls.push(args);
      if (args.includes('--resume')) return { stdout: '', stderr: 'No conversation found with session ID: antiga', code: 1 };
      return ok('OK', 'nova-sessao');
    };
    let counter = 0;
    const result = await claudePrompt('claude', {
      directory: 'C:\\Projetos\\App', prompt: 'Oi', threadId: 'antiga', model: 'sonnet', effort: 'low', mode: 'plan',
    }, { run, newId: () => `nova-${++counter}` });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('antiga');
    expect(calls[1]).toContain('--session-id');
    expect(calls[1][calls[1].indexOf('--session-id') + 1]).toBe('nova-1');
    expect(result).toMatchObject({ answer: 'OK', threadId: 'nova-sessao' });
  });
});
