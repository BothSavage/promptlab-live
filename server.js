/**
 * PromptLab Live — Zero-Dependency HTTP Server (Node.js 20+ ESM)
 * Render Free Tier Ready: listens on 0.0.0.0 and process.env.PORT || 3090.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareABSuite,
  formatMarkdownReport,
  IterationTracker,
} from './src/engine/evaluator.js';
import { PRESETS } from './src/data/presets.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function sendJson(res, statusCode, payload) {
  setCorsHeaders(res);
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

async function serveStatic(res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const normalized = path.normalize(safePath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, normalized);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    return sendJson(res, 403, { error: 'Forbidden' });
  }

  try {
    const content = await fs.readFile(fullPath);
    const ext = path.extname(fullPath).toLowerCase();
    setCorsHeaders(res);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(content);
  } catch (err) {
    if (err.code === 'ENOENT') {
      return sendJson(res, 404, { error: 'Not Found' });
    }
    return sendJson(res, 500, { error: 'Failed to serve static file' });
  }
}

export function createServer() {
  const tracker = new IterationTracker(40);
  const startedAt = Date.now();

  return http.createServer(async (req, res) => {
    setCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    try {
      // GET /api/health
      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          status: 'ok',
          app: 'PromptLab Live',
          version: '1.0.0',
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          liveProviders: {
            openai: Boolean(process.env.OPENAI_API_KEY),
            gemini: Boolean(process.env.GEMINI_API_KEY),
          },
          presetCount: PRESETS.length,
        });
      }

      // GET /api/presets
      if (req.method === 'GET' && pathname === '/api/presets') {
        return sendJson(res, 200, { presets: PRESETS });
      }

      // GET /api/history
      if (req.method === 'GET' && pathname === '/api/history') {
        const presetId = url.searchParams.get('presetId') || undefined;
        return sendJson(res, 200, { history: tracker.list(presetId) });
      }

      // DELETE /api/history
      if (req.method === 'DELETE' && pathname === '/api/history') {
        const presetId = url.searchParams.get('presetId') || undefined;
        tracker.clear(presetId);
        return sendJson(res, 200, { ok: true, history: tracker.list(presetId) });
      }

      // POST /api/evaluate
      if (req.method === 'POST' && pathname === '/api/evaluate') {
        const body = await readJsonBody(req);
        const { promptA, promptB, testCases, presetId = 'custom', label, mode = 'deterministic', provider = 'auto' } = body;

        if (typeof promptA !== 'string' || typeof promptB !== 'string') {
          return sendJson(res, 400, { error: 'Both "promptA" and "promptB" must be strings.' });
        }
        if (!Array.isArray(testCases) || testCases.length === 0) {
          return sendJson(res, 400, { error: '"testCases" must be a non-empty array.' });
        }

        const evaluation = await compareABSuite({
          promptA,
          promptB,
          testCases,
          mode,
          provider,
        });

        const historyEntry = tracker.record({
          presetId,
          label,
          summary: evaluation.summary,
          verdict: evaluation.verdict,
        });

        return sendJson(res, 200, {
          evaluation,
          historyEntry,
          history: tracker.list(presetId),
        });
      }

      // POST /api/export
      if (req.method === 'POST' && pathname === '/api/export') {
        const body = await readJsonBody(req);
        const { evaluation, format = 'markdown', title } = body;

        if (!evaluation || !evaluation.summary || !Array.isArray(evaluation.cases)) {
          return sendJson(res, 400, { error: 'Valid "evaluation" object is required.' });
        }

        if (format === 'json') {
          return sendJson(res, 200, {
            format: 'json',
            filename: 'promptlab-report.json',
            content: JSON.stringify(evaluation, null, 2),
          });
        }

        const markdown = formatMarkdownReport(evaluation, { title });
        return sendJson(res, 200, {
          format: 'markdown',
          filename: 'promptlab-report.md',
          content: markdown,
        });
      }

      // Unknown API route
      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: `API route not found: ${req.method} ${pathname}` });
      }

      // Static frontend assets
      if (req.method === 'GET') {
        return await serveStatic(res, pathname);
      }

      return sendJson(res, 405, { error: 'Method Not Allowed' });
    } catch (err) {
      const status = err.statusCode || 500;
      return sendJson(res, status, { error: err.message || 'Internal Server Error' });
    }
  });
}

// Start server when executed directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const PORT = Number(process.env.PORT || 3090);
  const HOST = '0.0.0.0';
  const server = createServer();
  server.listen(PORT, HOST, () => {
    console.log(`PromptLab Live running at http://${HOST}:${PORT}`);
  });
}
