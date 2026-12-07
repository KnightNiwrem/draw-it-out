import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startSessionServer } from '../src/server.ts';
import { addRound, createSession, popUnacknowledgedSubmission } from '../src/state.ts';
import { makeRoundOneDraft, makeRoundTwoDeltaDraft } from './fixtures.ts';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'src', 'cli.ts');

let tempHome = '';

beforeEach(async () => {
  tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'draw-it-out-server-'));
});

afterEach(async () => {
  await fs.rm(tempHome, { recursive: true, force: true });
});

function rawHttpGet(options: {
  port: number;
  path: string;
  headers?: Record<string, string>;
}): Promise<{ statusCode: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        path: options.path,
        method: 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk as Buffer));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: res.headers,
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('loopback server security and live sync', () => {
  test('enforces Host validation, session token, CSP, and Origin check on POST', async () => {
    const session = await createSession({
      title: 'Security Check',
      workspacePath: REPO_ROOT,
      homeDir: tempHome,
    });
    await addRound(session.sessionId, makeRoundOneDraft(), tempHome);

    const running = await startSessionServer({
      sessionId: session.sessionId,
      homeDir: tempHome,
      idleTimeoutMs: 60_000,
    });

    try {
      const { port, token } = running.metadata;

      // 1. Spoofed Host header (DNS rebinding attempt) must be 403
      const badHost = await rawHttpGet({
        port,
        path: `/api/session?token=${token}`,
        headers: { Host: 'evil.example.com' },
      });
      expect(badHost.statusCode).toBe(403);

      // 2. Missing or wrong token must be 401; malformed URL returns 400 without crashing
      const noToken = await fetch(`http://127.0.0.1:${port}/api/session`);
      expect(noToken.status).toBe(401);

      const malformedUrl = await rawHttpGet({
        port,
        path: 'http://[invalid',
        headers: { Host: `127.0.0.1:${port}` },
      });
      expect(malformedUrl.statusCode).toBe(400);

      const badToken = await fetch(`http://127.0.0.1:${port}/api/session`, {
        headers: { 'X-Session-Token': 'wrong-token' },
      });
      expect(badToken.status).toBe(401);

      // 3. Valid GET / serves deck HTML with strict CSP
      const htmlRes = await fetch(`http://127.0.0.1:${port}/?token=${token}`);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(await htmlRes.text()).toContain('draw-it-out');

      // 4. Cross-origin POST must be blocked with 403
      const crossOriginPost = await fetch(`http://127.0.0.1:${port}/api/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Session-Token': token,
          Origin: 'https://evil.example.com',
        },
        body: JSON.stringify({
          roundNumber: 1,
          intent: 'iterate',
          slideComments: [],
          decisionResponses: [],
          assumptionChallenges: [],
        }),
      });
      expect(crossOriginPost.status).toBe(403);

      // 5. Same-origin POST records feedback and wakes unacknowledged pop
      const okPost = await fetch(`http://127.0.0.1:${port}/api/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Session-Token': token,
          Origin: `http://127.0.0.1:${port}`,
        },
        body: JSON.stringify({
          roundNumber: 1,
          intent: 'iterate',
          overallNote: 'Looks crisp',
          slideComments: [{ slideId: 'context-overview', comment: 'Verified paths' }],
          decisionResponses: [
            {
              decisionId: 'session-storage',
              selectedOptionId: 'home-dir',
              conviction: 'locked',
            },
          ],
          assumptionChallenges: [],
        }),
      });
      expect(okPost.status).toBe(200);
      const popped = await popUnacknowledgedSubmission(session.sessionId, tempHome);
      expect(popped?.overallNote).toBe('Looks crisp');
      expect(popped?.decisionResponses[0]?.conviction).toBe('locked');
    } finally {
      await running.close();
    }
  });

  test('streams SSE update when a new Delta Round is added externally', async () => {
    const session = await createSession({
      title: 'SSE Live Sync',
      workspacePath: REPO_ROOT,
      homeDir: tempHome,
    });
    await addRound(session.sessionId, makeRoundOneDraft(), tempHome);

    const running = await startSessionServer({
      sessionId: session.sessionId,
      homeDir: tempHome,
      idleTimeoutMs: 60_000,
    });

    const controller = new AbortController();
    try {
      const { port, token } = running.metadata;
      const response = await fetch(`http://127.0.0.1:${port}/api/events?token=${token}`, {
        signal: controller.signal,
      });
      expect(response.status).toBe(200);
      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error('SSE stream body missing');
      }

      const decoder = new TextDecoder();
      let buffer = '';
      const readNextState = async (): Promise<{ session: { rounds: unknown[] } }> => {
        while (true) {
          const idx = buffer.indexOf('\n\n');
          if (idx !== -1) {
            const frame = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const dataLine = frame.split('\n').find((line) => line.startsWith('data: '));
            if (dataLine) {
              return JSON.parse(dataLine.slice('data: '.length)) as {
                session: { rounds: unknown[] };
              };
            }
          }
          const { value, done } = await reader.read();
          if (done) {
            throw new Error('SSE stream ended prematurely');
          }
          buffer += decoder.decode(value, { stream: true });
        }
      };

      const initial = await readNextState();
      expect(initial.session.rounds).toHaveLength(1);

      await addRound(session.sessionId, makeRoundTwoDeltaDraft(), tempHome);

      const updated = await readNextState();
      expect(updated.session.rounds).toHaveLength(2);
    } finally {
      controller.abort();
      await running.close();
    }
  });
});

describe('CLI portability under Node.js 22 native TypeScript execution', () => {
  test('runs new -> round add -> serve -> feedback -> wait -> export -> close strictly via node', async () => {
    const runNodeCli = async (args: string[]): Promise<string> => {
      const { stdout } = await execFileAsync('node', [CLI_PATH, ...args, '--home', tempHome], {
        cwd: REPO_ROOT,
      });
      return stdout;
    };

    const created = JSON.parse(
      await runNodeCli(['new', '--title', 'Node Native Smoke', '--workspace', REPO_ROOT]),
    ) as { sessionId: string };
    expect(created.sessionId).toContain('node-native-smoke');

    const roundFile = path.join(tempHome, 'round-1.json');
    await fs.writeFile(roundFile, JSON.stringify(makeRoundOneDraft()), 'utf8');

    const added = JSON.parse(
      await runNodeCli(['round', 'add', created.sessionId, '--file', roundFile]),
    ) as { roundNumber: number; highStakesTensionIds: string[] };
    expect(added.roundNumber).toBe(1);
    expect(added.highStakesTensionIds).toEqual(['session-storage']);

    const served = JSON.parse(await runNodeCli(['serve', created.sessionId])) as {
      url: string;
      port: number;
      token: string;
      pid: number;
    };
    expect(served.url).toContain('http://127.0.0.1:');

    try {
      // Submit approval via HTTP
      const res = await fetch(`http://127.0.0.1:${served.port}/api/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Session-Token': served.token,
        },
        body: JSON.stringify({
          roundNumber: 1,
          intent: 'approve',
          slideComments: [],
          decisionResponses: [
            {
              decisionId: 'session-storage',
              selectedOptionId: 'home-dir',
              conviction: 'locked',
            },
          ],
          assumptionChallenges: [],
        }),
      });
      expect(res.status).toBe(200);

      // wait must pop immediately with status: "approved"
      const waitOutcome = JSON.parse(
        await runNodeCli(['wait', created.sessionId, '--timeout', '5']),
      ) as { status: string; submission: { intent: string } };
      expect(waitOutcome.status).toBe('approved');
      expect(waitOutcome.submission.intent).toBe('approve');

      // Export ledger to temp file
      const ledgerPath = path.join(tempHome, 'ledger.md');
      const exported = JSON.parse(
        await runNodeCli(['export', created.sessionId, '--out', ledgerPath]),
      ) as { outPath: string; highStakesTensionIds: string[] };
      expect(exported.highStakesTensionIds).toEqual([]);
      const ledgerText = await fs.readFile(ledgerPath, 'utf8');
      expect(ledgerText).toContain('## Agent Revisit Contract');
      expect(ledgerText).toContain('Session Storage Location');

      // Boolean flags before positional session IDs must not consume the session ID
      const allFeedback = JSON.parse(
        await runNodeCli(['feedback', '--all', created.sessionId]),
      ) as {
        submissions: unknown[];
      };
      expect(allFeedback.submissions).toHaveLength(1);

      // Exporting inside internal session storage must be rejected
      const internalStatePath = path.join(tempHome, 'sessions', created.sessionId, 'state.json');
      await expect(
        runNodeCli(['export', created.sessionId, '--out', internalStatePath]),
      ).rejects.toThrow(/--out cannot write inside the internal session storage/);

      // Unknown flags (long & short) and invalid ports must fail explicitly
      await expect(runNodeCli(['list', '--unknown-flag'])).rejects.toThrow(
        /Unknown option: --unknown-flag/,
      );
      await expect(runNodeCli(['list', '-x'])).rejects.toThrow(/Unknown option: -x/);
      await expect(runNodeCli(['serve', created.sessionId, '--port', '99999'])).rejects.toThrow(
        /--port must be an integer between 0 and 65535/,
      );
    } finally {
      const closed = JSON.parse(await runNodeCli(['close', created.sessionId])) as {
        serverStopped: boolean;
      };
      expect(closed.serverStopped).toBe(true);
    }

    // wait on an approved-and-closed session must return closed immediately (not hang)
    const waitAfterClose = JSON.parse(
      await runNodeCli(['wait', created.sessionId, '--timeout', '5']),
    ) as { status: string };
    expect(waitAfterClose.status).toBe('closed');
  });

  test('bin/draw-it-out wrapper works when invoked through a symlink', async () => {
    const symlinkPath = path.join(tempHome, 'draw-it-out-link');
    await fs.symlink(path.join(REPO_ROOT, 'bin', 'draw-it-out'), symlinkPath);
    const { stdout } = await execFileAsync(symlinkPath, ['list', '--home', tempHome], {
      cwd: REPO_ROOT,
    });
    expect(JSON.parse(stdout)).toEqual({ sessions: [] });
  });
});
