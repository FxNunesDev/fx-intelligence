import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../test/fixtures';
import { AuditJournal } from './journal';
import { ReviewedKnowledgeExporter } from './obsidian-export';

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); });

describe('exportação de conhecimento revisado', () => {
  it('só salva resultados aprovados e editados na pasta configurada', () => {
    const tmp = tempDir('fx-export-'); cleanup.push(tmp.cleanup);
    const root = join(tmp.dir, 'vault'); mkdirSync(join(root, 'Aprovados'), { recursive: true });
    const journal = new AuditJournal(join(tmp.dir, 'audit'));
    journal.record({ area: 'director', kind: 'reported', reference: 'task', project: 'Monitor', summary: 'Resultado inicial' });
    const report = journal.query('Monitor')[0];
    expect(journal.verifiedResult(report.id)).toBeUndefined();
    expect(journal.review(report.id, true, 'Fábio', 'Teste passou', 'Solução revisada')).toBe(true);
    const verified = journal.knowledge('Monitor')[0];
    const exporter = new ReviewedKnowledgeExporter(root, 'Aprovados');
    expect(exporter.save(report)).toBe('unavailable');
    expect(exporter.save(verified)).toBe('saved');
    expect(exporter.save(verified)).toBe('exists');
    const content = readFileSync(join(root, 'Aprovados', readdirSync(join(root, 'Aprovados'))[0]), 'utf8');
    expect(content).toContain('Solução revisada');
    expect(content).toContain('Teste passou');
    expect(new ReviewedKnowledgeExporter(root, '../fora').available()).toBe(false);
    expect(new ReviewedKnowledgeExporter(root).available()).toBe(false);
    expect(journal.review(report.id, false, 'Fábio', 'Revisão revogada')).toBe(true);
    expect(journal.verifiedResult(verified.id)).toBeUndefined();
  });
});
