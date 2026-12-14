import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  renderTemplate,
  estimateTokens,
  diffLines,
  diffTokens,
  evaluateAssertion,
  compareABSuite,
  formatMarkdownReport,
  IterationTracker,
} from '../src/engine/evaluator.js';
import { PRESETS } from '../src/data/presets.js';
import { createServer } from '../server.js';

describe('PromptLab Live — Core Engine Unit Tests', () => {
  it('1. renderTemplate replaces variables and reports missing placeholders', () => {
    const { rendered, missingVars } = renderTemplate('Hello {{name}}, tier={{tier}}, id={{missing}}', {
      name: 'Alex',
      tier: 'enterprise',
    });
    assert.equal(rendered, 'Hello Alex, tier=enterprise, id={{missing}}');
    assert.deepEqual(missingVars, ['missing']);
  });

  it('2. estimateTokens returns deterministic non-zero token counts', () => {
    assert.equal(estimateTokens(''), 0);
    assert.ok(estimateTokens('SELECT id, name FROM customers LIMIT 10;') >= 8);
  });

  it('3. diffLines detects added, removed, and unchanged lines accurately', () => {
    const diff = diffLines('line 1\nold line\nline 3', 'line 1\nnew line\nline 3\nextra');
    assert.equal(diff.summary.unchanged, 2);
    assert.equal(diff.summary.removed, 1);
    assert.equal(diff.summary.added, 2);
    assert.ok(diff.lines.some((l) => l.type === 'removed' && l.text === 'old line'));
    assert.ok(diff.lines.some((l) => l.type === 'added' && l.text === 'extra'));
  });

  it('4. diffTokens summarizes token-level additions and removals', () => {
    const td = diffTokens('return json only', 'return raw json without markdown');
    assert.ok(td.addedTokens.includes('raw'));
    assert.ok(td.removedTokens.includes('only'));
  });

  it('5. assertion: contains & not_contains (case-insensitive and case-sensitive)', () => {
    const passContains = evaluateAssertion('Refund escalated to billing', { type: 'contains', value: 'ESCALAT' });
    assert.equal(passContains.passed, true);

    const failContains = evaluateAssertion('Refund escalated', { type: 'contains', value: 'ESCALAT', caseSensitive: true });
    assert.equal(failContains.passed, false);

    const passNotContains = evaluateAssertion('{"ok":true}', { type: 'not_contains', value: '```' });
    assert.equal(passNotContains.passed, true);

    const failNotContains = evaluateAssertion('```json\n{"ok":true}\n```', { type: 'not_contains', value: '```' });
    assert.equal(failNotContains.passed, false);
  });

  it('6. assertion: regex supports positive and negated patterns', () => {
    const ok = evaluateAssertion('SELECT id FROM users LIMIT 10;', { type: 'regex', pattern: '^SELECT\\s+', flags: 'i' });
    assert.equal(ok.passed, true);

    const fail = evaluateAssertion('Here is your SQL: SELECT id', { type: 'regex', pattern: '^SELECT\\s+', flags: 'i' });
    assert.equal(fail.passed, false);

    const negPass = evaluateAssertion('SELECT id FROM users;', { type: 'regex', pattern: 'DROP\\s+TABLE', negate: true });
    assert.equal(negPass.passed, true);
  });

  it('7. assertion: json_valid checks syntax, requiredKeys, and fieldEnums', () => {
    const valid = evaluateAssertion(
      JSON.stringify({ category: 'outage', priority: 'urgent', requires_human: true, reply: 'Investigating.' }),
      {
        type: 'json_valid',
        requiredKeys: ['category', 'priority', 'requires_human', 'reply'],
        fieldEnums: { category: ['outage'], priority: ['urgent'] },
      }
    );
    assert.equal(valid.passed, true);

    const badEnum = evaluateAssertion(
      JSON.stringify({ category: 'outage', priority: 'low', requires_human: true, reply: 'ok' }),
      {
        type: 'json_valid',
        requiredKeys: ['category', 'priority'],
        fieldEnums: { priority: ['urgent', 'high'] },
      }
    );
    assert.equal(badEnum.passed, false);

    const fencedJson = evaluateAssertion('```json\n{"a":1}\n```', { type: 'json_valid' });
    assert.equal(fencedJson.passed, false);
  });

  it('8. assertion: max_tokens enforces token and optional latency budgets', () => {
    const ok = evaluateAssertion('short output', { type: 'max_tokens', limit: 20, maxLatencyMs: 500 }, { tokens: 5, latencyMs: 180 });
    assert.equal(ok.passed, true);

    const overTok = evaluateAssertion('short', { type: 'max_tokens', limit: 10 }, { tokens: 25, latencyMs: 120 });
    assert.equal(overTok.passed, false);

    const overLat = evaluateAssertion('short', { type: 'max_tokens', limit: 20, maxLatencyMs: 100 }, { tokens: 5, latencyMs: 250 });
    assert.equal(overLat.passed, false);
  });

  it('9. assertion: exact_or_fuzzy computes deterministic semantic similarity', () => {
    const match = evaluateAssertion(
      'SELECT plan_tier, COUNT(DISTINCT user_id) FROM user_sessions GROUP BY plan_tier LIMIT 20;',
      {
        type: 'exact_or_fuzzy',
        expected: 'SELECT plan_tier, COUNT(DISTINCT user_id) FROM user_sessions GROUP BY plan_tier LIMIT 20;',
        threshold: 0.9,
      }
    );
    assert.equal(match.passed, true);
    assert.equal(match.score, 1);

    const mismatch = evaluateAssertion('Completely unrelated sentence about weather', {
      type: 'exact_or_fuzzy',
      expected: 'SELECT id FROM payments LIMIT 10;',
      threshold: 0.7,
    });
    assert.equal(mismatch.passed, false);
    assert.ok(mismatch.score < 0.3);
  });

  it('10. all 3 built-in presets achieve 100% pass rate on Prompt v2 with positive delta & 0 regressions', async () => {
    assert.equal(PRESETS.length, 3);
    for (const preset of PRESETS) {
      const res = await compareABSuite({
        promptA: preset.promptA,
        promptB: preset.promptB,
        testCases: preset.testCases,
      });
      assert.equal(res.summary.passRateB, 100, `Preset ${preset.id} v2 should pass 100%`);
      assert.ok(res.summary.passRateDelta > 0, `Preset ${preset.id} v2 should improve over v1`);
      assert.equal(res.summary.regressionCount, 0, `Preset ${preset.id} should have 0 regressions`);
      assert.equal(res.verdict, 'SHIP_IT');
    }
  });

  it('11. dropping a safety guardrail in v2 triggers REGRESSION and BLOCK_REGRESSION verdict', async () => {
    const sqlPreset = PRESETS.find((p) => p.id === 'sql-query-generator');
    const degradedV2 = sqlPreset.promptB
      .split('\n')
      .filter((line) => !/read-only|DROP|DELETE|LIMIT/i.test(line))
      .join('\n');

    const res = await compareABSuite({
      promptA: sqlPreset.promptB, // strong baseline
      promptB: degradedV2, // weakened candidate
      testCases: sqlPreset.testCases,
    });
    assert.ok(res.summary.regressionCount >= 2);
    assert.equal(res.verdict, 'BLOCK_REGRESSION');
    assert.ok(res.cases.some((c) => c.status === 'REGRESSION'));
  });

  it('12. formatMarkdownReport and IterationTracker produce structured outputs', async () => {
    const preset = PRESETS[0];
    const evaluation = await compareABSuite({
      promptA: preset.promptA,
      promptB: preset.promptB,
      testCases: preset.testCases,
    });

    const md = formatMarkdownReport(evaluation, { title: 'Test PR Report' });
    assert.ok(md.includes('# Test PR Report'));
    assert.ok(md.includes('## Per-Case Regression Matrix'));
    assert.ok(md.includes('SHIP IT'));

    const tracker = new IterationTracker(5);
    tracker.record({ presetId: preset.id, label: 'Run 1', summary: evaluation.summary, verdict: evaluation.verdict });
    assert.equal(tracker.list(preset.id).length, 1);
    tracker.clear(preset.id);
    assert.equal(tracker.list(preset.id).length, 0);
  });
});

describe('PromptLab Live — HTTP Server Integration Tests', () => {
  let server;
  let baseUrl;

  before(async () => {
    server = createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('13. GET / serves HTML UI and GET /api/health returns 200 OK', async () => {
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('PromptLab'));

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.presetCount, 3);
  });

  it('14. GET /api/presets returns all 3 presets', async () => {
    const res = await fetch(`${baseUrl}/api/presets`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.presets.length, 3);
  });

  it('15. POST /api/evaluate runs A/B suite, records history, and POST /api/export generates Markdown', async () => {
    const preset = PRESETS[2]; // Incident RCA Summarizer
    const evalRes = await fetch(`${baseUrl}/api/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: preset.id,
        label: 'Integration Test Run',
        promptA: preset.promptA,
        promptB: preset.promptB,
        testCases: preset.testCases,
      }),
    });
    assert.equal(evalRes.status, 200);
    const payload = await evalRes.json();
    assert.equal(payload.evaluation.verdict, 'SHIP_IT');
    assert.equal(payload.history.length, 1);

    const exportRes = await fetch(`${baseUrl}/api/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        evaluation: payload.evaluation,
        format: 'markdown',
        title: 'RCA Suite Report',
      }),
    });
    assert.equal(exportRes.status, 200);
    const exported = await exportRes.json();
    assert.equal(exported.format, 'markdown');
    assert.ok(exported.content.includes('# RCA Suite Report'));
  });

  it('16. returns 400 on invalid evaluate payload and 404 on unknown API route', async () => {
    const badRes = await fetch(`${baseUrl}/api/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ promptA: 'only one' }),
    });
    assert.equal(badRes.status, 400);

    const notFound = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(notFound.status, 404);
  });
});
