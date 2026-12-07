import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  clearServerMetadata,
  getSessionPaths,
  loadSession,
  recordFeedback,
  writeServerMetadata,
} from './state.ts';
import { getHighStakesTensions, type ServerMetadata, type SessionState } from './types.ts';
import { ValidationError } from './validate.ts';

const MAX_BODY_BYTES = 512 * 1024;
const STATE_POLL_INTERVAL_MS = 250;
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

const DECK_HTML_PATH = fileURLToPath(new URL('../ui/deck.html', import.meta.url));

const DECK_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "connect-src 'self'",
  "frame-src 'self' data:",
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export interface RunningSessionServer {
  readonly metadata: ServerMetadata;
  readonly close: () => Promise<void>;
}

export interface StartServerOptions {
  readonly sessionId: string;
  readonly port?: number;
  readonly token?: string;
  readonly homeDir?: string;
  readonly idleTimeoutMs?: number;
  readonly onIdleShutdown?: () => void;
  readonly onShutdown?: () => void;
}

function tokensEqual(expected: string, actual: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(actual, 'utf8');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function isAllowedHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) {
    return false;
  }
  const normalized = hostHeader.trim().toLowerCase();
  return normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}`;
}

function isAllowedOrigin(originHeader: string | undefined, port: number): boolean {
  if (!originHeader) {
    return true;
  }
  const normalized = originHeader.trim().toLowerCase();
  return normalized === `http://127.0.0.1:${port}` || normalized === `http://localhost:${port}`;
}

function extractRequestToken(req: IncomingMessage, url: URL): string | undefined {
  const queryToken = url.searchParams.get('token');
  if (queryToken) {
    return queryToken;
  }
  const headerToken = req.headers['x-session-token'];
  if (typeof headerToken === 'string' && headerToken.length > 0) {
    return headerToken;
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice('Bearer '.length).trim();
  }
  return undefined;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer);
    totalBytes += buffer.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new ValidationError([`Request body exceeds ${MAX_BODY_BYTES} bytes`]);
    }
    chunks.push(buffer);
  }

  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new ValidationError(['Request body must be valid JSON']);
  }
}

function buildClientPayload(session: SessionState): {
  readonly session: SessionState;
  readonly highStakesTensionIds: readonly string[];
} {
  return {
    session,
    highStakesTensionIds: getHighStakesTensions(session).map((decision) => decision.id),
  };
}

async function readStateSignature(statePath: string): Promise<string | undefined> {
  try {
    const stat = await fs.stat(statePath);
    return `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  } catch {
    return undefined;
  }
}

export async function startSessionServer(
  options: StartServerOptions,
): Promise<RunningSessionServer> {
  // Confirm the session exists before binding a socket.
  const initialSession = await loadSession(options.sessionId, options.homeDir);

  const token = options.token ?? crypto.randomBytes(16).toString('hex');
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const sessionPaths = getSessionPaths(options.sessionId, options.homeDir);
  const sseClients = new Set<ServerResponse>();

  let actualPort = options.port ?? 0;
  let lastActivityAt = Date.now();
  let lastStateSignature = (await readStateSignature(sessionPaths.statePath)) ?? '';
  let lastBroadcastPayload = JSON.stringify(buildClientPayload(initialSession));
  let pollInFlight = false;
  let closed = false;

  const broadcastState = async (preloaded?: SessionState): Promise<boolean> => {
    if (sseClients.size === 0 || closed) {
      return true;
    }
    try {
      const session = preloaded ?? (await loadSession(options.sessionId, options.homeDir));
      const serialized = JSON.stringify(buildClientPayload(session));
      if (serialized === lastBroadcastPayload) {
        return true;
      }
      lastBroadcastPayload = serialized;
      const payload = `event: state\ndata: ${serialized}\n\n`;
      for (const client of sseClients) {
        if (!client.writableEnded && !client.destroyed) {
          client.write(payload);
        }
      }
      return true;
    } catch {
      // Ignore transient reads during atomic rename.
      return false;
    }
  };

  let close = async (): Promise<void> => {};

  const dispatchRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    pathname: string,
  ): Promise<void> => {
    if (method === 'GET' && pathname === '/') {
      const html = await fs.readFile(DECK_HTML_PATH, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': DECK_CSP,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      });
      res.end(html);
      return;
    }

    if (method === 'GET' && pathname === '/api/health') {
      const session = await loadSession(options.sessionId, options.homeDir);
      sendJson(res, 200, {
        ok: true,
        sessionId: session.sessionId,
        phase: session.phase,
        rounds: session.rounds.length,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/session') {
      const session = await loadSession(options.sessionId, options.homeDir);
      sendJson(res, 200, buildClientPayload(session));
      return;
    }

    if (method === 'GET' && pathname === '/api/events') {
      const session = await loadSession(options.sessionId, options.homeDir);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      });
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
        lastActivityAt = Date.now();
      });
      res.write(`event: state\ndata: ${JSON.stringify(buildClientPayload(session))}\n\n`);
      return;
    }

    if (method === 'POST' && pathname === '/api/feedback') {
      if (!isAllowedOrigin(req.headers.origin, actualPort)) {
        sendJson(res, 403, { error: 'Forbidden cross-origin POST request' });
        return;
      }
      const body = await readJsonBody(req);
      const { session, submission } = await recordFeedback(
        options.sessionId,
        body,
        options.homeDir,
      );
      await broadcastState(session);
      sendJson(res, 200, {
        ok: true,
        submissionId: submission.submissionId,
        phase: session.phase,
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/shutdown') {
      if (!isAllowedOrigin(req.headers.origin, actualPort)) {
        sendJson(res, 403, { error: 'Forbidden cross-origin POST request' });
        return;
      }
      sendJson(res, 200, { ok: true, sessionId: options.sessionId });
      setImmediate(() => {
        void close()
          .catch(() => {})
          .finally(() => {
            options.onShutdown?.();
          });
      });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (!isAllowedHost(req.headers.host, actualPort)) {
        sendJson(res, 403, { error: 'Forbidden Host header' });
        return;
      }

      let requestUrl: URL;
      try {
        requestUrl = new URL(req.url ?? '/', `http://127.0.0.1:${actualPort}`);
      } catch {
        sendJson(res, 400, { error: 'Malformed request URL' });
        return;
      }

      const providedToken = extractRequestToken(req, requestUrl);
      if (!providedToken || !tokensEqual(token, providedToken)) {
        sendJson(res, 401, { error: 'Unauthorized: missing or invalid session token' });
        return;
      }

      lastActivityAt = Date.now();
      await dispatchRequest(req, res, req.method ?? 'GET', requestUrl.pathname);
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (error instanceof ValidationError) {
        sendJson(res, 400, { error: error.message, issues: error.issues });
        return;
      }
      const message = error instanceof Error ? error.message : 'Internal server error';
      sendJson(res, 500, { error: message });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(actualPort, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind loopback server to TCP port');
  }
  actualPort = address.port;

  const metadata: ServerMetadata = {
    sessionId: options.sessionId,
    pid: process.pid,
    port: actualPort,
    token,
    url: `http://127.0.0.1:${actualPort}/?token=${token}`,
    startedAt: new Date().toISOString(),
  };

  try {
    await writeServerMetadata(metadata, options.homeDir);
  } catch (error) {
    server.close();
    server.closeAllConnections?.();
    throw error;
  }

  const pollTimer = setInterval(() => {
    if (closed || pollInFlight) {
      return;
    }
    pollInFlight = true;
    void (async () => {
      try {
        if (sseClients.size > 0) {
          try {
            const signature = await readStateSignature(sessionPaths.statePath);
            if (signature && signature !== lastStateSignature) {
              const ok = await broadcastState();
              if (ok) {
                lastStateSignature = signature;
              }
            }
          } catch {
            // Ignore transient polling errors.
          }
        } else if (idleTimeoutMs > 0 && Date.now() - lastActivityAt >= idleTimeoutMs) {
          try {
            await close();
          } finally {
            options.onIdleShutdown?.();
          }
        }
      } finally {
        pollInFlight = false;
      }
    })();
  }, STATE_POLL_INTERVAL_MS);

  const heartbeatTimer = setInterval(() => {
    for (const client of sseClients) {
      if (!client.writableEnded && !client.destroyed) {
        client.write(': ping\n\n');
      }
    }
  }, 15_000);

  close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    clearInterval(pollTimer);
    clearInterval(heartbeatTimer);
    for (const client of sseClients) {
      client.end();
    }
    sseClients.clear();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    await clearServerMetadata(options.sessionId, options.homeDir, process.pid);
  };

  return { metadata, close };
}
