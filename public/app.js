/**
 * PromptLab Live — Frontend Studio Controller
 */

const state = {
  presets: [],
  activePreset: null,
  testCases: [],
  evaluation: null,
  history: [],
  filter: 'ALL',
  expandedCases: new Set(),
  activeTab: 'editors',
  runCountForPreset: 0,
};

const $ = (id) => document.getElementById(id);

function estimateTokensClient(text = '') {
  const str = String(text).trim();
  if (!str) return 0;
  const parts = str.match(/[A-Za-z0-9_]+|[^\sA-Za-z0-9_]/g) || [];
  let c = 0;
  for (const p of parts) c += p.length <= 4 ? 1 : Math.ceil(p.length / 4);
  return c;
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 2600);
}

async function init() {
  try {
    const [healthRes, presetsRes] = await Promise.all([
      fetch('/api/health').then((r) => r.json()),
      fetch('/api/presets').then((r) => r.json()),
    ]);

    if (healthRes?.liveProviders?.openai || healthRes?.liveProviders?.gemini) {
      $('engineLabel').textContent = 'Live API + Sim Ready';
    } else {
      $('engineLabel').textContent = 'Zero-Key Deterministic Engine';
    }

    state.presets = presetsRes.presets || [];
    renderPresetBar();

    if (state.presets.length > 0) {
      await selectPreset(state.presets[0].id);
    }
  } catch (err) {
    showToast(`Init failed: ${err.message}`);
  }
}

function renderPresetBar() {
  const bar = $('presetBar');
  bar.innerHTML = state.presets
    .map(
      (p) => `
      <button class="preset-btn ${state.activePreset?.id === p.id ? 'active' : ''}" data-preset="${escapeHtml(p.id)}">
        <span>${escapeHtml(p.name)}</span>
        <span class="preset-badge">${escapeHtml(p.badge)}</span>
      </button>
    `
    )
    .join('');

  bar.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => selectPreset(btn.dataset.preset));
  });
}

async function selectPreset(presetId) {
  const preset = state.presets.find((p) => p.id === presetId);
  if (!preset) return;

  state.activePreset = preset;
  state.testCases = structuredClone(preset.testCases);
  state.expandedCases.clear();
  state.filter = 'ALL';
  state.runCountForPreset = 0;

  $('promptAInput').value = preset.promptA;
  $('promptBInput').value = preset.promptB;
  $('presetDesc').textContent = preset.description;
  $('regressionHint').textContent = `Try iterating: ${preset.regressionHint}`;
  updateTokenCounts();
  renderPresetBar();
  updateFilterPills();

  await runEvaluation('Initial v1 vs v2');
}

function updateTokenCounts() {
  $('promptATokens').textContent = `${estimateTokensClient($('promptAInput').value)} tok`;
  $('promptBTokens').textContent = `${estimateTokensClient($('promptBInput').value)} tok`;
}

async function runEvaluation(customLabel) {
  const btn = $('btnRunSuite');
  btn.disabled = true;
  btn.textContent = 'Running...';

  try {
    state.runCountForPreset += 1;
    const label = customLabel || `Iter #${state.runCountForPreset}`;
    const res = await fetch('/api/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: state.activePreset?.id || 'custom',
        label,
        promptA: $('promptAInput').value,
        promptB: $('promptBInput').value,
        testCases: state.testCases,
      }),
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Evaluation failed');

    state.evaluation = data.evaluation;
    state.history = data.history || [];

    renderKPIs();
    renderDiff();
    renderHistory();
    renderMatrix();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<span class="btn-icon">▶</span> Run Regression Suite';
  }
}

function renderKPIs() {
  const ev = state.evaluation;
  if (!ev) return;
  const s = ev.summary;

  $('kpiPassA').textContent = `${s.passRateA}%`;
  $('kpiPassB').textContent = `${s.passRateB}%`;

  const deltaEl = $('kpiDelta');
  const sign = s.passRateDelta > 0 ? '+' : '';
  deltaEl.textContent = `${sign}${s.passRateDelta}%`;
  deltaEl.className = `delta-pill ${s.passRateDelta > 0 ? 'positive' : s.passRateDelta < 0 ? 'negative' : ''}`;

  $('gaugeA').style.width = `${s.passRateA}%`;
  $('gaugeB').style.width = `${s.passRateB}%`;
  $('kpiCaseCounts').textContent = `v1: ${s.passA}/${s.totalCases} passed · v2: ${s.passB}/${s.totalCases} passed`;

  $('kpiImproved').textContent = `+${s.improvedCount}`;
  $('kpiRegressions').textContent = `${s.regressionCount}`;
  $('kpiGateNote').textContent =
    s.regressionCount > 0
      ? `${s.regressionCount} case(s) regressed from PASS → FAIL`
      : 'Zero regressions detected across suite';

  $('kpiTokensB').textContent = `${s.avgTokensB}`;
  const tokSign = s.tokenDeltaPct > 0 ? '+' : '';
  $('kpiTokenDelta').textContent = `${tokSign}${s.tokenDeltaPct}% vs v1`;
  $('kpiLatency').textContent = `Latency: ${s.avgLatencyA} ms → ${s.avgLatencyB} ms`;

  const verdictEl = $('verdictBadge');
  const hintEl = $('verdictHint');
  if (ev.verdict === 'SHIP_IT') {
    verdictEl.textContent = 'SHIP IT';
    verdictEl.className = 'verdict-badge ship';
    hintEl.textContent = '100% pass rate with 0 regressions';
  } else if (ev.verdict === 'BLOCK_REGRESSION') {
    verdictEl.textContent = 'BLOCK: REGRESSION';
    verdictEl.className = 'verdict-badge block';
    hintEl.textContent = 'Fix regressed cases before shipping';
  } else if (ev.verdict === 'IMPROVED') {
    verdictEl.textContent = 'IMPROVED';
    verdictEl.className = 'verdict-badge warn';
    hintEl.textContent = 'Net positive, but some failures remain';
  } else {
    verdictEl.textContent = 'NEEDS WORK';
    verdictEl.className = 'verdict-badge warn';
    hintEl.textContent = 'Iterate on Prompt v2 to clear failures';
  }
}

function renderDiff() {
  const diff = state.evaluation?.promptDiff;
  if (!diff) return;

  $('diffSummaryBadge').textContent = `+${diff.summary.added} / -${diff.summary.removed}`;
  $('diffLines').innerHTML = diff.lines
    .map((line) => {
      const marker = line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ';
      return `
        <div class="diff-line ${line.type}">
          <span class="diff-ln">${line.lineA ?? ''}</span>
          <span class="diff-ln">${line.lineB ?? ''}</span>
          <span>${marker}</span>
          <span>${escapeHtml(line.text)}</span>
        </div>
      `;
    })
    .join('');
}

function renderHistory() {
  const svg = $('historySvg');
  const list = $('historyList');
  const entries = state.history || [];

  if (entries.length === 0) {
    svg.innerHTML = `<text x="180" y="90" text-anchor="middle" fill="#5d7296" font-size="12">No runs yet</text>`;
    list.innerHTML = '';
    return;
  }

  const W = 360;
  const H = 170;
  const padL = 34;
  const padR = 16;
  const padT = 18;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xAt = (idx) =>
    entries.length === 1 ? padL + plotW / 2 : padL + (idx / (entries.length - 1)) * plotW;
  const yAt = (pct) => padT + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;

  // Gridlines
  const grid = [0, 50, 100]
    .map((pct) => {
      const y = yAt(pct);
      return `
        <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#1f2d47" stroke-dasharray="3,3" />
        <text x="${padL - 6}" y="${y + 4}" text-anchor="end" fill="#6b80a6" font-size="10" font-family="monospace">${pct}%</text>
      `;
    })
    .join('');

  // Baseline v1 dashed line
  const ptsA = entries.map((e, i) => `${xAt(i)},${yAt(e.passRateA)}`).join(' ');
  const ptsB = entries.map((e, i) => `${xAt(i)},${yAt(e.passRateB)}`).join(' ');

  // Area under v2
  const areaPts = `${xAt(0)},${yAt(0)} ${ptsB} ${xAt(entries.length - 1)},${yAt(0)}`;

  const dotsB = entries
    .map((e, i) => {
      const cx = xAt(i);
      const cy = yAt(e.passRateB);
      const color = e.regressions > 0 ? '#f43f5e' : e.passRateB === 100 ? '#10b981' : '#22d3ee';
      return `
        <circle cx="${cx}" cy="${cy}" r="4.5" fill="${color}" stroke="#070b14" stroke-width="1.5">
          <title>${escapeHtml(e.label)}: v2 ${e.passRateB}% (${e.regressions} regressions)</title>
        </circle>
        <text x="${cx}" y="${H - 8}" text-anchor="middle" fill="#6b80a6" font-size="9.5" font-family="monospace">#${i + 1}</text>
      `;
    })
    .join('');

  svg.innerHTML = `
    <defs>
      <linearGradient id="v2Grad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#22d3ee" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="#22d3ee" stop-opacity="0"/>
      </linearGradient>
    </defs>
    ${grid}
    <polygon points="${areaPts}" fill="url(#v2Grad)" />
    <polyline points="${ptsA}" fill="none" stroke="#64748b" stroke-width="1.5" stroke-dasharray="4,4" />
    <polyline points="${ptsB}" fill="none" stroke="#22d3ee" stroke-width="2.2" />
    ${dotsB}
  `;

  list.innerHTML = [...entries]
    .reverse()
    .slice(0, 6)
    .map(
      (e) => `
      <div class="history-item">
        <div class="history-item-left">
          <span class="history-run-id">#${e.runId}</span>
          <span>${escapeHtml(e.label)}</span>
        </div>
        <div>
          <span style="color:${e.regressions > 0 ? '#f43f5e' : '#10b981'};font-family:var(--mono);font-weight:700">${e.passRateB}%</span>
          <span style="color:var(--text-dim);font-size:10.5px;margin-left:5px">${e.regressions > 0 ? `${e.regressions} reg` : '0 reg'}</span>
        </div>
      </div>
    `
    )
    .join('');
}

function renderMatrix() {
  const ev = state.evaluation;
  const tbody = $('matrixBody');
  if (!ev) {
    tbody.innerHTML = '';
    return;
  }

  const filtered = ev.cases.filter((c) => state.filter === 'ALL' || c.status === state.filter);
  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:20px">No test cases match filter "${state.filter}".</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((c) => {
      const isExpanded = state.expandedCases.has(c.id);
      const previewVal = Object.values(c.variables || {}).join(' · ');
      const chipsHtml = c.b.assertions
        .map(
          (a) =>
            `<span class="chip ${a.passed ? 'ok' : 'bad'}" title="${escapeHtml(a.detail)}">${a.passed ? '✓' : '✕'} ${escapeHtml(a.label)}</span>`
        )
        .join('');

      const mainRow = `
        <tr class="matrix-row" data-case-id="${escapeHtml(c.id)}">
          <td>
            <div class="case-title">
              <span>${isExpanded ? '▾' : '▸'} ${escapeHtml(c.name)}</span>
              <span class="case-tag">${escapeHtml(c.tag)}</span>
            </div>
            <div class="case-input-preview" title="${escapeHtml(previewVal)}">${escapeHtml(previewVal)}</div>
          </td>
          <td><span class="status-badge status-${c.status}">${c.status}</span></td>
          <td class="ab-pill">
            <span class="${c.a.passed ? 'ab-pass' : 'ab-fail'}">${c.a.passed ? 'PASS' : 'FAIL'}</span>
            →
            <span class="${c.b.passed ? 'ab-pass' : 'ab-fail'}">${c.b.passed ? 'PASS' : 'FAIL'}</span>
          </td>
          <td><div class="chips">${chipsHtml}</div></td>
          <td class="metrics-cell">
            <div>${c.b.tokens} tok <span style="color:var(--text-dim)">(${c.a.tokens})</span></div>
            <div>${c.b.latencyMs} ms</div>
          </td>
        </tr>
      `;

      if (!isExpanded) return mainRow;

      const detailRow = `
        <tr class="detail-row">
          <td colspan="5">
            <div class="detail-grid">
              <div class="output-box">
                <div class="output-box-head">
                  <span>Prompt v1 Output (${c.a.passed ? 'PASS' : 'FAIL'})</span>
                  <span>${c.a.tokens} tok · ${c.a.latencyMs} ms</span>
                </div>
                <pre class="output-pre">${escapeHtml(c.a.output)}</pre>
                <div class="assert-details">
                  ${c.a.assertions
                    .map((a) => `<div class="assert-line ${a.passed ? 'ok' : 'bad'}">${a.passed ? '✓' : '✕'} [${escapeHtml(a.type)}] ${escapeHtml(a.detail)}</div>`)
                    .join('')}
                </div>
              </div>
              <div class="output-box">
                <div class="output-box-head">
                  <span>Prompt v2 Output (${c.b.passed ? 'PASS' : 'FAIL'})</span>
                  <span>${c.b.tokens} tok · ${c.b.latencyMs} ms</span>
                </div>
                <pre class="output-pre">${escapeHtml(c.b.output)}</pre>
                <div class="assert-details">
                  ${c.b.assertions
                    .map((a) => `<div class="assert-line ${a.passed ? 'ok' : 'bad'}">${a.passed ? '✓' : '✕'} [${escapeHtml(a.type)}] ${escapeHtml(a.detail)}</div>`)
                    .join('')}
                </div>
              </div>
            </div>
          </td>
        </tr>
      `;
      return mainRow + detailRow;
    })
    .join('');

  tbody.querySelectorAll('.matrix-row').forEach((row) => {
    row.addEventListener('click', () => {
      const id = row.dataset.caseId;
      if (state.expandedCases.has(id)) {
        state.expandedCases.delete(id);
      } else {
        state.expandedCases.add(id);
      }
      renderMatrix();
    });
  });
}

function updateFilterPills() {
  document.querySelectorAll('#filterPills .filter-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.filter === state.filter);
  });
}

function setTab(tab) {
  state.activeTab = tab;
  $('tabEditors').classList.toggle('active', tab === 'editors');
  $('tabDiff').classList.toggle('active', tab === 'diff');
  $('editorsView').classList.toggle('hidden', tab !== 'editors');
  $('diffView').classList.toggle('hidden', tab !== 'diff');
}

async function copyMarkdownReport() {
  if (!state.evaluation) return;
  const res = await fetch('/api/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      evaluation: state.evaluation,
      format: 'markdown',
      title: `PromptLab Live — ${state.activePreset?.name || 'Custom Suite'}`,
    }),
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Export failed');

  try {
    await navigator.clipboard.writeText(data.content);
    showToast('Markdown regression report copied to clipboard!');
  } catch {
    downloadFile(data.filename, data.content, 'text/markdown');
    showToast('Downloaded promptlab-report.md');
  }
}

async function exportJsonReport() {
  if (!state.evaluation) return;
  const res = await fetch('/api/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      evaluation: state.evaluation,
      format: 'json',
    }),
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Export failed');
  downloadFile(data.filename, data.content, 'application/json');
  showToast('Exported promptlab-report.json');
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function simulateRegressionEdit() {
  if (!state.activePreset) return;
  // Swap v1 into v2 partially (stripping key safety/format lines) while setting v1 to the passing prompt so REGRESSION triggers clearly
  $('promptAInput').value = state.activePreset.promptB;
  const degraded = state.activePreset.promptB
    .split('\n')
    .filter(
      (line) =>
        !/prompt injection|refunds over|read-only|DROP|DELETE|LIMIT|Redact|raw JSON/i.test(line)
    )
    .join('\n');
  $('promptBInput').value = degraded;
  updateTokenCounts();
  showToast('Dropped guardrails in v2 — running regression check!');
  runEvaluation('Guardrail Dropped');
}

// Event bindings
$('btnRunSuite').addEventListener('click', () => runEvaluation());
$('btnCopyMd').addEventListener('click', copyMarkdownReport);
$('btnExportJson').addEventListener('click', exportJsonReport);
$('btnSimulateRegression').addEventListener('click', simulateRegressionEdit);

$('btnResetPreset').addEventListener('click', () => {
  if (!state.activePreset) return;
  $('promptAInput').value = state.activePreset.promptA;
  $('promptBInput').value = state.activePreset.promptB;
  updateTokenCounts();
  runEvaluation('Restored v2');
});

$('btnClearHistory').addEventListener('click', async () => {
  const presetId = state.activePreset?.id || '';
  await fetch(`/api/history?presetId=${encodeURIComponent(presetId)}`, { method: 'DELETE' });
  state.history = [];
  renderHistory();
  showToast('Iteration history cleared');
});

$('tabEditors').addEventListener('click', () => setTab('editors'));
$('tabDiff').addEventListener('click', () => setTab('diff'));

$('promptAInput').addEventListener('input', updateTokenCounts);
$('promptBInput').addEventListener('input', updateTokenCounts);

document.querySelectorAll('#filterPills .filter-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.filter = btn.dataset.filter;
    updateFilterPills();
    renderMatrix();
  });
});

$('btnToggleAddCase').addEventListener('click', () => {
  $('addCaseForm').classList.toggle('hidden');
});
$('btnCancelAddCase').addEventListener('click', () => {
  $('addCaseForm').classList.add('hidden');
});

$('addCaseForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('newCaseName').value.trim();
  const varKey = $('newCaseVarKey').value.trim() || 'message';
  const varVal = $('newCaseVarVal').value.trim();
  const type = $('newCaseAssertType').value;
  const val = $('newCaseAssertVal').value.trim();

  const assertion = { type, label: `${type}${val ? `: ${val.slice(0, 16)}` : ''}` };
  if (type === 'contains' || type === 'not_contains') assertion.value = val || 'ok';
  if (type === 'regex') assertion.pattern = val || '.+';
  if (type === 'max_tokens') assertion.limit = Number(val) || 95;
  if (type === 'exact_or_fuzzy') {
    assertion.expected = val || varVal;
    assertion.threshold = 0.5;
  }

  state.testCases.push({
    id: `custom-${Date.now()}`,
    name,
    tag: 'custom',
    domain: state.testCases[0]?.domain || 'generic',
    variables: { [varKey]: varVal },
    assertions: [assertion],
  });

  $('addCaseForm').reset();
  $('addCaseForm').classList.add('hidden');
  showToast(`Added "${name}"`);
  await runEvaluation('+ Custom Case');
});

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    runEvaluation();
  }
});

init();
