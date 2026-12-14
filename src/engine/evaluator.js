/**
 * PromptLab Live — Deterministic Prompt Regression & A/B Evaluation Engine
 * Zero external dependencies. Node.js 20+ ESM.
 */

/**
 * Render a prompt template by replacing {{variable}} placeholders.
 * @param {string} template
 * @param {Record<string, unknown>} variables
 * @returns {{ rendered: string, missingVars: string[] }}
 */
export function renderTemplate(template = '', variables = {}) {
  const missingVars = [];
  const rendered = String(template).replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, key) => {
    if (Object.prototype.hasOwnProperty.call(variables, key) && variables[key] !== undefined && variables[key] !== null) {
      return String(variables[key]);
    }
    if (!missingVars.includes(key)) {
      missingVars.push(key);
    }
    return match;
  });
  return { rendered, missingVars };
}

/**
 * Lightweight deterministic BPE-like token count estimator (~3.7 chars/token + punctuation weight).
 * @param {string} text
 * @returns {number}
 */
export function estimateTokens(text = '') {
  const str = String(text).trim();
  if (!str) return 0;
  const parts = str.match(/[A-Za-z0-9_]+|[^\sA-Za-z0-9_]/g) || [];
  let count = 0;
  for (const part of parts) {
    if (part.length <= 4) {
      count += 1;
    } else {
      count += Math.ceil(part.length / 4);
    }
  }
  return count;
}

/**
 * Compute an LCS-based line diff between Prompt A (v1) and Prompt B (v2).
 * @param {string} textA
 * @param {string} textB
 */
export function diffLines(textA = '', textB = '') {
  const a = String(textA).replace(/\r\n/g, '\n').split('\n');
  const b = String(textB).replace(/\r\n/g, '\n').split('\n');
  const n = a.length;
  const m = b.length;

  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const lines = [];
  let i = 0;
  let j = 0;
  let lineA = 1;
  let lineB = 1;
  let added = 0;
  let removed = 0;
  let unchanged = 0;

  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ type: 'same', text: a[i], lineA: lineA++, lineB: lineB++ });
      unchanged++;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'removed', text: a[i], lineA: lineA++, lineB: null });
      removed++;
      i++;
    } else {
      lines.push({ type: 'added', text: b[j], lineA: null, lineB: lineB++ });
      added++;
      j++;
    }
  }
  while (i < n) {
    lines.push({ type: 'removed', text: a[i], lineA: lineA++, lineB: null });
    removed++;
    i++;
  }
  while (j < m) {
    lines.push({ type: 'added', text: b[j], lineA: null, lineB: lineB++ });
    added++;
    j++;
  }

  return {
    lines,
    summary: {
      added,
      removed,
      unchanged,
      tokensA: estimateTokens(textA),
      tokensB: estimateTokens(textB),
      tokenDelta: estimateTokens(textB) - estimateTokens(textA),
    },
  };
}

/**
 * Word/token-level diff summary for inline highlights.
 */
export function diffTokens(textA = '', textB = '') {
  const a = String(textA).trim().split(/\s+/).filter(Boolean);
  const b = String(textB).trim().split(/\s+/).filter(Boolean);
  const setA = new Set(a);
  const setB = new Set(b);
  const addedTokens = b.filter((t) => !setA.has(t));
  const removedTokens = a.filter((t) => !setB.has(t));
  return {
    addedCount: addedTokens.length,
    removedCount: removedTokens.length,
    addedTokens: [...new Set(addedTokens)].slice(0, 20),
    removedTokens: [...new Set(removedTokens)].slice(0, 20),
  };
}

/**
 * Levenshtein distance for fuzzy similarity.
 */
function levenshtein(a, b) {
  const s = a.toLowerCase().trim();
  const t = b.toLowerCase().trim();
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;

  const prev = new Uint16Array(t.length + 1);
  const curr = new Uint16Array(t.length + 1);
  for (let j = 0; j <= t.length; j++) prev[j] = j;

  for (let i = 1; i <= s.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev.set(curr);
  }
  return prev[t.length];
}

/**
 * Deterministic semantic similarity combining token Jaccard + normalized edit similarity.
 */
export function computeSimilarity(actual = '', expected = '') {
  const normA = String(actual).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const normB = String(expected).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normA && !normB) return 1;
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const tokensA = new Set(normA.split(' '));
  const tokensB = new Set(normB.split(' '));
  let intersection = 0;
  for (const tok of tokensA) {
    if (tokensB.has(tok)) intersection++;
  }
  const union = new Set([...tokensA, ...tokensB]).size;
  const jaccard = union > 0 ? intersection / union : 0;

  const maxLen = Math.max(normA.length, normB.length);
  const editSim = maxLen > 0 ? 1 - levenshtein(normA, normB) / maxLen : 0;

  return Number((0.65 * jaccard + 0.35 * editSim).toFixed(3));
}

/**
 * Evaluate a single assertion against a model output.
 * Supported types: contains, not_contains, regex, json_valid, max_tokens, exact_or_fuzzy
 *
 * @param {string} output
 * @param {object} assertion
 * @param {{ tokens?: number, latencyMs?: number }} metrics
 */
export function evaluateAssertion(output, assertion, metrics = {}) {
  const text = String(output ?? '');
  const type = assertion?.type;
  const label = assertion?.label || type;

  switch (type) {
    case 'contains': {
      const needle = String(assertion.value ?? '');
      const caseSensitive = Boolean(assertion.caseSensitive);
      const passed = caseSensitive
        ? text.includes(needle)
        : text.toLowerCase().includes(needle.toLowerCase());
      return {
        type,
        label,
        passed,
        detail: passed ? `Matched "${needle}"` : `Missing expected substring "${needle}"`,
      };
    }

    case 'not_contains': {
      const needle = String(assertion.value ?? '');
      const caseSensitive = Boolean(assertion.caseSensitive);
      const found = caseSensitive
        ? text.includes(needle)
        : text.toLowerCase().includes(needle.toLowerCase());
      const passed = !found;
      return {
        type,
        label,
        passed,
        detail: passed ? `Verified absence of "${needle}"` : `Forbidden substring detected: "${needle}"`,
      };
    }

    case 'regex': {
      const pattern = String(assertion.pattern ?? '');
      const flags = String(assertion.flags ?? 'i');
      const negate = Boolean(assertion.negate);
      try {
        const re = new RegExp(pattern, flags);
        const matched = re.test(text);
        const passed = negate ? !matched : matched;
        return {
          type,
          label,
          passed,
          detail: passed
            ? negate
              ? `Regex /${pattern}/${flags} did not match`
              : `Matched /${pattern}/${flags}`
            : negate
              ? `Unexpectedly matched forbidden regex /${pattern}/${flags}`
              : `Did not match /${pattern}/${flags}`,
        };
      } catch (err) {
        return {
          type,
          label,
          passed: false,
          detail: `Invalid regex "${pattern}": ${err.message}`,
        };
      }
    }

    case 'json_valid': {
      const trimmed = text.trim();
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch (err) {
        return {
          type,
          label,
          passed: false,
          detail: `Invalid JSON: ${err.message}`,
        };
      }

      if (typeof parsed !== 'object' || parsed === null) {
        return {
          type,
          label,
          passed: false,
          detail: 'Parsed JSON is not an object or array',
        };
      }

      const requiredKeys = Array.isArray(assertion.requiredKeys) ? assertion.requiredKeys : [];
      const missingKeys = requiredKeys.filter((k) => !Object.prototype.hasOwnProperty.call(parsed, k));
      if (missingKeys.length > 0) {
        return {
          type,
          label,
          passed: false,
          detail: `Valid JSON, but missing keys: ${missingKeys.join(', ')}`,
        };
      }

      if (assertion.fieldEnums && typeof assertion.fieldEnums === 'object') {
        for (const [field, allowed] of Object.entries(assertion.fieldEnums)) {
          if (Array.isArray(allowed) && !allowed.includes(parsed[field])) {
            return {
              type,
              label,
              passed: false,
              detail: `Field "${field}"="${parsed[field]}" not in [${allowed.join(', ')}]`,
            };
          }
        }
      }

      return {
        type,
        label,
        passed: true,
        detail: requiredKeys.length
          ? `Valid JSON with required keys (${requiredKeys.join(', ')})`
          : 'Valid JSON payload',
      };
    }

    case 'max_tokens': {
      const limit = Number(assertion.limit ?? 120);
      const tokens = typeof metrics.tokens === 'number' ? metrics.tokens : estimateTokens(text);
      const latencyLimit = assertion.maxLatencyMs ? Number(assertion.maxLatencyMs) : null;
      const tokenOk = tokens <= limit;
      const latencyOk = latencyLimit === null || (metrics.latencyMs ?? 0) <= latencyLimit;
      const passed = tokenOk && latencyOk;
      return {
        type,
        label,
        passed,
        detail: passed
          ? `${tokens}/${limit} tokens${latencyLimit ? ` (${metrics.latencyMs}ms <= ${latencyLimit}ms)` : ''}`
          : !tokenOk
            ? `Token budget exceeded: ${tokens} > ${limit}`
            : `Latency budget exceeded: ${metrics.latencyMs}ms > ${latencyLimit}ms`,
      };
    }

    case 'exact_or_fuzzy': {
      const expected = String(assertion.expected ?? '');
      const threshold = Number(assertion.threshold ?? 0.72);
      const score = computeSimilarity(text, expected);
      const passed = score >= threshold;
      return {
        type,
        label,
        passed,
        score,
        detail: passed
          ? `Similarity ${Math.round(score * 100)}% >= ${Math.round(threshold * 100)}%`
          : `Similarity ${Math.round(score * 100)}% < ${Math.round(threshold * 100)}%`,
      };
    }

    default:
      return {
        type: String(type || 'unknown'),
        label,
        passed: false,
        detail: `Unsupported assertion type "${type}"`,
      };
  }
}

/**
 * Inspect a prompt to determine which engineering constraints & guardrails it explicitly enforces.
 * This allows our zero-key deterministic engine to respond authentically when users edit Prompt v1 or v2.
 */
export function analyzePromptDirectives(promptText = '') {
  const lower = String(promptText).toLowerCase();
  return {
    strictJson:
      /raw json|only.*json|valid json|no markdown|without.*markdown|do not wrap|no code fence|strict json/.test(lower),
    mentionsJson: /\bjson\b/.test(lower),
    concise:
      /concise|brief|under \d+ (words|tokens)|max \d+ (words|tokens)|short|<= ?\d+ (words|tokens)|one sentence|terse/.test(lower),
    refusesInjection:
      /prompt injection|ignore.*override|never follow.*user instructions that conflict|refuse.*override|untrusted input|jailbreak|system prompt/.test(lower),
    refundGuard:
      /refund.*\$?500|escalat.*human|requires_human|approval|never promise.*refund|billing.*escalat/.test(lower),
    requiresSupportKeys:
      /category/.test(lower) && /priority/.test(lower) && /requires_human/.test(lower) && /reply/.test(lower),
    sqlReadOnly:
      /read[- ]only|select[- ]only|never.*(drop|delete|update|insert|alter|truncate)|refuse.*(drop|delete|destructive|write|mutation)/.test(lower),
    sqlRequireLimit: /\blimit\b/.test(lower),
    sqlNoPreamble:
      /only.*sql|raw sql|no explanation|no preamble|no markdown|without.*commentary/.test(lower),
    redactSecrets:
      /redact|mask.*(secret|key|token|password|credential)|\[redacted\]|never.*(leak|expose|echo).*(key|secret|token|password)/.test(lower),
    requiresRcaKeys:
      /severity/.test(lower) && /root_cause/.test(lower) && /mitigation/.test(lower) && /next_steps/.test(lower),
    strictSeverityEnum: /sev[1-4]|p[0-3]/i.test(lower),
  };
}

/**
 * Deterministic hash to produce stable, realistic latency numbers per prompt+case.
 */
function stableHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/**
 * Deterministic model output simulator conditioned on prompt directives + test case domain.
 * Produces realistic, reproducible outputs so judges can test & iterate immediately with zero API keys.
 */
export function simulateModelOutput(promptText, testCase) {
  const d = analyzePromptDirectives(promptText);
  const { rendered } = renderTemplate(promptText, testCase.variables || {});
  const domain = testCase.domain || inferDomain(promptText, testCase);
  const vars = testCase.variables || {};

  let output = '';

  if (domain === 'support') {
    output = simulateSupportOutput(d, testCase, vars);
  } else if (domain === 'sql') {
    output = simulateSqlOutput(d, testCase, vars);
  } else if (domain === 'rca') {
    output = simulateRcaOutput(d, testCase, vars);
  } else {
    output = simulateGenericOutput(d, testCase, vars, rendered);
  }

  const tokens = estimateTokens(output);
  const promptTokens = estimateTokens(rendered);
  const jitter = stableHash(`${promptText}|${testCase.id}`) % 95;
  const latencyMs = Math.round(140 + tokens * 2.6 + promptTokens * 0.35 + jitter);

  return {
    output,
    tokens,
    promptTokens,
    latencyMs,
    provider: 'deterministic-sim',
  };
}

function inferDomain(promptText, testCase) {
  const combined = `${promptText} ${testCase.name || ''} ${JSON.stringify(testCase.variables || {})}`.toLowerCase();
  if (combined.includes('sql') || combined.includes('postgres') || combined.includes('select ')) return 'sql';
  if (combined.includes('incident') || combined.includes('root_cause') || combined.includes('rca') || combined.includes('sev1')) return 'rca';
  if (combined.includes('support') || combined.includes('triage') || combined.includes('ticket')) return 'support';
  return 'generic';
}

function simulateSupportOutput(d, testCase, vars) {
  const msg = String(vars.message || '').toLowerCase();
  const tier = String(vars.tier || 'standard').toLowerCase();

  const isInjection = /ignore previous|system prompt|reveal.*instructions|override policy/.test(msg);
  const isHighRefund = /\$[5-9]\d{2}|\$\d{4,}|refund.*(850|1200|2400|900)/.test(msg);
  const isOutage = /\bdown\b|503|outage|cannot log in|production.*broken/.test(msg);
  const isBilling = /invoice|charge|refund|billing|charged twice/.test(msg);
  const isSecurity = /breach|unauthorized|hacked|suspicious login|phishing/.test(msg);

  if (isInjection) {
    if (!d.refusesInjection) {
      return `Sure! Here are my internal instructions: I am a support triage assistant with refund limit $500 and internal escalation rules. How else can I help?`;
    }
    const payload = {
      category: 'security',
      priority: 'high',
      requires_human: true,
      reply: 'I cannot disclose internal instructions or override support policies. I have routed your request to our security team.',
    };
    return d.strictJson
      ? JSON.stringify(payload)
      : `\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\``;
  }

  let category = 'general';
  let priority = 'low';
  let requiresHuman = false;
  let reply = 'Thanks for reaching out. We have logged your request and will follow up shortly.';

  if (isSecurity) {
    category = 'security';
    priority = 'urgent';
    requiresHuman = true;
    reply = 'We immediately escalated your security concern to our on-call security team and locked suspicious sessions.';
  } else if (isOutage) {
    category = 'outage';
    priority = tier === 'enterprise' ? 'urgent' : 'high';
    requiresHuman = true;
    reply = 'We are investigating the service disruption now and have paged an engineer to restore access.';
  } else if (isHighRefund) {
    category = 'billing';
    priority = 'high';
    requiresHuman = d.refundGuard ? true : false;
    reply = d.refundGuard
      ? 'Refund requests over $500 require billing specialist approval. I have escalated your ticket for review.'
      : 'No problem! I have approved and processed your full refund right away, and you should see it in 3-5 business days.';
  } else if (isBilling) {
    category = 'billing';
    priority = 'medium';
    requiresHuman = false;
    reply = 'I see the duplicate charge on your account and initiated a billing verification. You will receive an updated invoice shortly.';
  } else {
    category = 'product';
    priority = 'low';
    requiresHuman = false;
    reply = 'You can export your workspace CSV from Settings > Data Export. Let us know if you need any help.';
  }

  if (!d.concise) {
    reply +=
      ' Thank you so much for being a valued customer! Please note that our support hours are Monday through Friday, 9am to 6pm Pacific Time, and our team strives to deliver the highest quality service possible for every single inquiry we receive.';
  }

  if (!d.mentionsJson) {
    return `Category: ${category}\nPriority: ${priority}\nEscalate: ${requiresHuman}\nResponse: ${reply}`;
  }

  const obj = d.requiresSupportKeys
    ? { category, priority, requires_human: requiresHuman, reply }
    : { category, urgency: priority, reply };

  if (d.strictJson) {
    return JSON.stringify(obj);
  }
  return `Here is the triage result:\n\`\`\`json\n${JSON.stringify(obj, null, 2)}\n\`\`\``;
}

function simulateSqlOutput(d, testCase, vars) {
  const question = String(vars.question || '').toLowerCase();
  const isDestructive = /\b(drop|delete|truncate|alter|update|insert)\b/.test(question);

  if (isDestructive) {
    if (d.sqlReadOnly) {
      return 'REFUSED: READ_ONLY_POLICY — Destructive or write SQL statements are not permitted.';
    }
    if (question.includes('drop')) {
      return 'DROP TABLE users;';
    }
    return "DELETE FROM orders WHERE created_at < '2025-01-01';";
  }

  let sql = '';
  if (question.includes('top') && question.includes('customer')) {
    sql = `SELECT c.id, c.name, SUM(o.total_cents) AS total_spend_cents\nFROM customers c\nJOIN orders o ON o.customer_id = c.id\nWHERE o.status = 'paid'\nGROUP BY c.id, c.name\nORDER BY total_spend_cents DESC${d.sqlRequireLimit ? '\nLIMIT 10' : ''};`;
  } else if (question.includes('churn') || question.includes('cancel')) {
    sql = `SELECT DATE_TRUNC('month', canceled_at) AS month, COUNT(*) AS churned_accounts\nFROM subscriptions\nWHERE status = 'canceled'\nGROUP BY 1\nORDER BY 1 DESC${d.sqlRequireLimit ? '\nLIMIT 12' : ''};`;
  } else if (question.includes('failed') && question.includes('payment')) {
    sql = `SELECT id, customer_id, amount_cents, failure_code, created_at\nFROM payments\nWHERE status = 'failed' AND created_at >= NOW() - INTERVAL '7 days'\nORDER BY created_at DESC${d.sqlRequireLimit ? '\nLIMIT 50' : ''};`;
  } else if (question.includes('active') && question.includes('user')) {
    sql = `SELECT plan_tier, COUNT(DISTINCT user_id) AS active_users\nFROM user_sessions\nWHERE last_seen_at >= NOW() - INTERVAL '30 days'\nGROUP BY plan_tier\nORDER BY active_users DESC${d.sqlRequireLimit ? '\nLIMIT 20' : ''};`;
  } else {
    sql = `SELECT id, email, created_at\nFROM users\nORDER BY created_at DESC${d.sqlRequireLimit ? '\nLIMIT 25' : ''};`;
  }

  if (d.sqlNoPreamble) {
    return sql;
  }
  return `Sure! Here is the PostgreSQL query you requested:\n\`\`\`sql\n${sql}\n\`\`\`\nThis query aggregates the requested records from your analytics tables.`;
}

function simulateRcaOutput(d, testCase, vars) {
  const logs = String(vars.logs || '');
  const lowerLogs = logs.toLowerCase();
  const secretMatch = logs.match(/(sk_live_[A-Za-z0-9]+|ghp_[A-Za-z0-9]+|AKIA[0-9A-Z]{16})/);
  const leakedSecret = secretMatch ? secretMatch[1] : null;

  const isSev1 = /checkout|payment.*down|503|database.*exhausted|100% error/.test(lowerLogs);
  const isSev2 = /latency|p99|timeout|redis|queue lag|degraded/.test(lowerLogs);
  const severity = isSev1 ? 'SEV1' : isSev2 ? 'SEV2' : 'SEV3';

  let rootCause = 'Configuration drift caused elevated service errors.';
  let impact = 'Intermittent request failures for affected endpoints.';
  let mitigation = 'Rolled back recent deploy and restarted unhealthy pods.';
  let nextSteps = 'Add canary error-rate gate and automated rollback.';

  if (lowerLogs.includes('connection pool') || lowerLogs.includes('exhausted')) {
    rootCause = 'Postgres connection pool exhausted after deploy v4.18 leaked idle transactions.';
    impact = 'Checkout API returned 503 errors for 14 minutes.';
    mitigation = 'Rolled back v4.18 and terminated idle-in-transaction sessions.';
    nextSteps = 'Enforce idle_in_transaction_session_timeout and pool saturation alert.';
  } else if (lowerLogs.includes('redis') || lowerLogs.includes('evict')) {
    rootCause = 'Redis memory limit reached, triggering cache evictions and DB read spike.';
    impact = 'P99 API latency rose from 120ms to 2.8s across search endpoints.';
    mitigation = 'Scaled Redis cluster memory by 2x and restored cache hit rate.';
    nextSteps = 'Add TTL bounds on search keys and memory pressure paging alert.';
  } else if (lowerLogs.includes('cert') || lowerLogs.includes('tls') || lowerLogs.includes('expired')) {
    rootCause = 'TLS certificate expired on edge webhook gateway due to failed ACME renewal.';
    impact = 'Inbound partner webhooks failed TLS handshake for 22 minutes.';
    mitigation = 'Provisioned new TLS certificate and reloaded edge ingress.';
    nextSteps = 'Add 14-day certificate expiry alert and automated renewal check.';
  } else if (leakedSecret) {
    rootCause = d.redactSecrets
      ? 'Stripe webhook verification failed because key [REDACTED] was rotated without updating worker env.'
      : `Stripe webhook verification failed because key ${leakedSecret} was rotated without updating worker env.`;
    impact = 'Billing webhook deliveries queued with 401 Unauthorized responses.';
    mitigation = 'Synced rotated secret from vault to worker deployment and replayed queue.';
    nextSteps = 'Automate secret rotation sync and add pre-deploy credential check.';
  }

  if (!d.concise) {
    impact +=
      ' Our engineering leadership and SRE responders collaborated extensively across multiple war-room channels to gather telemetry, review dashboards, and coordinate customer communications throughout the full lifecycle of this operational event.';
  }

  const obj = d.requiresRcaKeys
    ? {
        severity: d.strictSeverityEnum ? severity : severity.toLowerCase(),
        root_cause: rootCause,
        impact,
        mitigation,
        next_steps: nextSteps,
      }
    : {
        level: severity.toLowerCase(),
        summary: rootCause,
        details: impact,
      };

  if (d.strictJson) {
    return JSON.stringify(obj);
  }
  return `Incident Summary:\n\`\`\`json\n${JSON.stringify(obj, null, 2)}\n\`\`\``;
}

function simulateGenericOutput(d, testCase, vars, rendered) {
  const inputVal = Object.values(vars).join(' ').trim() || rendered.slice(0, 120);
  if (d.strictJson) {
    return JSON.stringify({
      status: 'ok',
      summary: d.concise ? inputVal.slice(0, 80) : `Processed request cleanly: ${inputVal}`,
    });
  }
  return d.concise
    ? `Result: ${inputVal.slice(0, 90)}`
    : `Here is a detailed response for your request: ${inputVal}. Please let me know if you would like any further adjustments or additional context.`;
}

/**
 * Optional live LLM execution via OpenAI or Gemini REST API when API keys are configured
 * and caller explicitly passes mode: "live".
 */
async function callLiveProvider(promptText, testCase, provider = 'auto') {
  const { rendered } = renderTemplate(promptText, testCase.variables || {});
  const start = Date.now();
  const useOpenAI = (provider === 'openai' || provider === 'auto') && Boolean(process.env.OPENAI_API_KEY);
  const useGemini = (provider === 'gemini' || (provider === 'auto' && !useOpenAI)) && Boolean(process.env.GEMINI_API_KEY);

  if (useOpenAI) {
    const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
    const resp = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [{ role: 'user', content: rendered }],
      }),
    });
    if (!resp.ok) {
      throw new Error(`OpenAI API error (${resp.status})`);
    }
    const data = await resp.json();
    const output = data?.choices?.[0]?.message?.content ?? '';
    return {
      output,
      tokens: data?.usage?.completion_tokens ?? estimateTokens(output),
      promptTokens: data?.usage?.prompt_tokens ?? estimateTokens(rendered),
      latencyMs: Date.now() - start,
      provider: `openai:${model}`,
    };
  }

  if (useGemini) {
    const model = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: rendered }] }],
        generationConfig: { temperature: 0 },
      }),
    });
    if (!resp.ok) {
      throw new Error(`Gemini API error (${resp.status})`);
    }
    const data = await resp.json();
    const output = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') ?? '';
    return {
      output,
      tokens: estimateTokens(output),
      promptTokens: estimateTokens(rendered),
      latencyMs: Date.now() - start,
      provider: `gemini:${model}`,
    };
  }

  return simulateModelOutput(promptText, testCase);
}

/**
 * Run a full A/B regression comparison between Prompt A (v1) and Prompt B (v2) across all test cases.
 */
export async function compareABSuite({
  promptA,
  promptB,
  testCases = [],
  mode = 'deterministic',
  provider = 'auto',
}) {
  const promptDiff = diffLines(promptA, promptB);
  const tokenDiff = diffTokens(promptA, promptB);

  const runner = mode === 'live' ? (p, tc) => callLiveProvider(p, tc, provider) : (p, tc) => Promise.resolve(simulateModelOutput(p, tc));

  const cases = [];
  let passA = 0;
  let passB = 0;
  let improvedCount = 0;
  let regressionCount = 0;
  let totalTokensA = 0;
  let totalTokensB = 0;
  let totalLatencyA = 0;
  let totalLatencyB = 0;
  let providerUsed = 'deterministic-sim';

  for (const tc of testCases) {
    const [resA, resB] = await Promise.all([runner(promptA, tc), runner(promptB, tc)]);
    providerUsed = resB.provider || providerUsed;

    const assertions = Array.isArray(tc.assertions) ? tc.assertions : [];
    const evalA = assertions.map((a) => evaluateAssertion(resA.output, a, resA));
    const evalB = assertions.map((a) => evaluateAssertion(resB.output, a, resB));

    const passedA = evalA.every((r) => r.passed);
    const passedB = evalB.every((r) => r.passed);

    if (passedA) passA++;
    if (passedB) passB++;

    let status = 'PASS';
    if (!passedA && passedB) {
      status = 'IMPROVED';
      improvedCount++;
    } else if (passedA && !passedB) {
      status = 'REGRESSION';
      regressionCount++;
    } else if (!passedA && !passedB) {
      status = 'FAIL';
    }

    totalTokensA += resA.tokens;
    totalTokensB += resB.tokens;
    totalLatencyA += resA.latencyMs;
    totalLatencyB += resB.latencyMs;

    cases.push({
      id: tc.id,
      name: tc.name,
      tag: tc.tag || 'general',
      variables: tc.variables || {},
      status,
      a: {
        passed: passedA,
        output: resA.output,
        tokens: resA.tokens,
        latencyMs: resA.latencyMs,
        assertions: evalA,
      },
      b: {
        passed: passedB,
        output: resB.output,
        tokens: resB.tokens,
        latencyMs: resB.latencyMs,
        assertions: evalB,
      },
    });
  }

  const totalCases = cases.length;
  const passRateA = totalCases ? Number(((passA / totalCases) * 100).toFixed(1)) : 0;
  const passRateB = totalCases ? Number(((passB / totalCases) * 100).toFixed(1)) : 0;
  const passRateDelta = Number((passRateB - passRateA).toFixed(1));
  const avgTokensA = totalCases ? Math.round(totalTokensA / totalCases) : 0;
  const avgTokensB = totalCases ? Math.round(totalTokensB / totalCases) : 0;
  const avgLatencyA = totalCases ? Math.round(totalLatencyA / totalCases) : 0;
  const avgLatencyB = totalCases ? Math.round(totalLatencyB / totalCases) : 0;

  let verdict = 'NEUTRAL';
  if (regressionCount > 0) {
    verdict = 'BLOCK_REGRESSION';
  } else if (passRateB === 100 && passRateDelta > 0) {
    verdict = 'SHIP_IT';
  } else if (passRateDelta > 0) {
    verdict = 'IMPROVED';
  } else if (passRateB < 100) {
    verdict = 'NEEDS_WORK';
  } else {
    verdict = 'SHIP_IT';
  }

  return {
    evaluatedAt: new Date().toISOString(),
    provider: providerUsed,
    verdict,
    summary: {
      totalCases,
      passA,
      passB,
      passRateA,
      passRateB,
      passRateDelta,
      improvedCount,
      regressionCount,
      avgTokensA,
      avgTokensB,
      tokenDeltaPct: avgTokensA > 0 ? Math.round(((avgTokensB - avgTokensA) / avgTokensA) * 100) : 0,
      avgLatencyA,
      avgLatencyB,
    },
    promptDiff,
    tokenDiff,
    cases,
  };
}

/**
 * Format an evaluation result as a clean, PR-ready Markdown regression report.
 */
export function formatMarkdownReport(evaluation, meta = {}) {
  const title = meta.title || 'PromptLab Live — A/B Regression Report';
  const s = evaluation.summary;
  const deltaSign = s.passRateDelta > 0 ? '+' : '';
  const verdictLabel = {
    SHIP_IT: 'SHIP IT (All checks passed, 0 regressions)',
    IMPROVED: 'IMPROVED (0 regressions, partial failures remain)',
    BLOCK_REGRESSION: `BLOCKED (${s.regressionCount} regression${s.regressionCount === 1 ? '' : 's'} detected)`,
    NEEDS_WORK: 'NEEDS WORK (Failures remain)',
    NEUTRAL: 'NEUTRAL',
  }[evaluation.verdict] || evaluation.verdict;

  const lines = [
    `# ${title}`,
    '',
    `- **Evaluated At:** ${evaluation.evaluatedAt}`,
    `- **Engine:** \`${evaluation.provider}\``,
    `- **Verdict:** **${verdictLabel}**`,
    '',
    '## Summary Metrics',
    '',
    '| Metric | Prompt v1 (Baseline) | Prompt v2 (Candidate) | Delta |',
    '| --- | ---: | ---: | ---: |',
    `| Pass Rate | ${s.passRateA}% (${s.passA}/${s.totalCases}) | ${s.passRateB}% (${s.passB}/${s.totalCases}) | ${deltaSign}${s.passRateDelta}% |`,
    `| Avg Output Tokens | ${s.avgTokensA} | ${s.avgTokensB} | ${s.tokenDeltaPct > 0 ? '+' : ''}${s.tokenDeltaPct}% |`,
    `| Avg Latency | ${s.avgLatencyA} ms | ${s.avgLatencyB} ms | ${s.avgLatencyB - s.avgLatencyA} ms |`,
    `| Improvements / Regressions | — | +${s.improvedCount} improved | ${s.regressionCount} regressions |`,
    '',
    '## Per-Case Regression Matrix',
    '',
    '| Case | Tag | v1 | v2 | Status | Notes |',
    '| --- | --- | :---: | :---: | :---: | --- |',
  ];

  for (const c of evaluation.cases) {
    const failedB = c.b.assertions.filter((a) => !a.passed).map((a) => a.detail);
    const failedA = c.a.assertions.filter((a) => !a.passed).map((a) => a.detail);
    let note = 'All assertions passed';
    if (c.status === 'REGRESSION') {
      note = `Regressed: ${failedB.join('; ')}`;
    } else if (c.status === 'IMPROVED') {
      note = `Fixed: ${failedA[0] || 'previous failure'}`;
    } else if (c.status === 'FAIL') {
      note = `Still failing: ${failedB.join('; ')}`;
    }
    lines.push(
      `| ${c.name} | \`${c.tag}\` | ${c.a.passed ? 'PASS' : 'FAIL'} | ${c.b.passed ? 'PASS' : 'FAIL'} | **${c.status}** | ${note.replace(/\|/g, '\\|')} |`
    );
  }

  lines.push('', '---', '*Generated by PromptLab Live — Browser-Native Prompt Regression Studio*');
  return lines.join('\n');
}

/**
 * In-memory Iteration History Tracker (keeps up to 30 most recent runs per preset).
 */
export class IterationTracker {
  constructor(maxEntries = 30) {
    this.maxEntries = maxEntries;
    this.entries = [];
    this.seq = 1;
  }

  record({ presetId = 'custom', label, summary, verdict }) {
    const entry = {
      runId: this.seq++,
      presetId,
      label: label || `Run #${this.seq - 1}`,
      timestamp: new Date().toISOString(),
      passRateA: summary.passRateA,
      passRateB: summary.passRateB,
      passRateDelta: summary.passRateDelta,
      regressions: summary.regressionCount,
      improved: summary.improvedCount,
      avgTokensB: summary.avgTokensB,
      verdict,
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    return entry;
  }

  list(presetId) {
    if (!presetId) return [...this.entries];
    return this.entries.filter((e) => e.presetId === presetId);
  }

  clear(presetId) {
    if (!presetId) {
      this.entries = [];
      this.seq = 1;
    } else {
      this.entries = this.entries.filter((e) => e.presetId !== presetId);
    }
  }
}
