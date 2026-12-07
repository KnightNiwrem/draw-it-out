import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileLivingDecisionLedger } from './export.ts';
import { startSessionServer } from './server.ts';
import {
  addRound,
  clearServerMetadata,
  closeSession,
  createSession,
  getSessionPaths,
  listSessions,
  loadSession,
  markLedgerExported,
  popUnacknowledgedSubmission,
  readServerMetadata,
  summarizeSession,
  writeTextAtomic,
} from './state.ts';
import {
  getHighStakesTensions,
  isSessionClosed,
  type ServerMetadata,
  type WaitOutcome,
} from './types.ts';
import { ValidationError } from './validate.ts';

const CLI_FILE_PATH = fileURLToPath(import.meta.url);
const WAIT_POLL_MS = 250;

const BOOLEAN_FLAGS: ReadonlySet<string> = new Set(['open', 'foreground', 'all', 'stdin', 'help']);
const VALUE_FLAGS: ReadonlySet<string> = new Set([
  'home',
  'title',
  'workspace',
  'file',
  'port',
  'idle-minutes',
  'timeout',
  'out',
  'reason',
]);

interface ParsedArgs {
  readonly positionals: readonly string[];
  readonly flags: ReadonlyMap<string, string | true>;
}

function isFlagBoundaryToken(token: string | undefined): boolean {
  if (token === undefined) {
    return false;
  }
  return token === '--' || token === '-h' || token.startsWith('--');
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  let endOfFlags = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }
    if (endOfFlags || !arg.startsWith('-') || arg === '-') {
      positionals.push(arg);
      continue;
    }
    if (arg === '--') {
      endOfFlags = true;
      continue;
    }
    if (arg === '-h') {
      flags.set('help', true);
      continue;
    }
    if (!arg.startsWith('--')) {
      throw new ValidationError([`Unknown option: ${arg}`]);
    }

    const eqIndex = arg.indexOf('=');
    const key = eqIndex !== -1 ? arg.slice(2, eqIndex) : arg.slice(2);
    const inlineValue = eqIndex !== -1 ? arg.slice(eqIndex + 1) : undefined;

    if (BOOLEAN_FLAGS.has(key)) {
      if (inlineValue !== undefined) {
        throw new ValidationError([`Flag --${key} does not accept a value`]);
      }
      flags.set(key, true);
      continue;
    }
    if (!VALUE_FLAGS.has(key)) {
      throw new ValidationError([`Unknown option: --${key}`]);
    }
    if (inlineValue !== undefined) {
      flags.set(key, inlineValue);
      continue;
    }

    const next = argv[i + 1];
    if (next === undefined || isFlagBoundaryToken(next)) {
      throw new ValidationError([`Option --${key} requires a value`]);
    }
    flags.set(key, next);
    i++;
  }

  return { positionals, flags };
}

function getStringFlag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags.get(name);
  return typeof value === 'string' ? value : undefined;
}

function getNumberFlag(args: ParsedArgs, name: string, fallback: number): number {
  const raw = getStringFlag(args, name);
  if (raw === undefined) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new ValidationError([`--${name} must be a non-negative number`]);
  }
  return parsed;
}

function getPortFlag(args: ParsedArgs): number {
  const port = getNumberFlag(args, 'port', 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ValidationError(['--port must be an integer between 0 and 65535']);
  }
  return port;
}

function hasFlag(args: ParsedArgs, name: string): boolean {
  return args.flags.has(name);
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function isServerHealthy(metadata: ServerMetadata): Promise<boolean> {
  if (!isProcessAlive(metadata.pid)) {
    return false;
  }
  try {
    const response = await fetch(`http://127.0.0.1:${metadata.port}/api/health`, {
      headers: { 'X-Session-Token': metadata.token },
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) {
      return false;
    }
    const payload = (await response.json()) as { ok?: unknown; sessionId?: unknown };
    return payload.ok === true && payload.sessionId === metadata.sessionId;
  } catch {
    return false;
  }
}

async function requestServerShutdown(metadata: ServerMetadata): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${metadata.port}/api/shutdown`, {
      method: 'POST',
      headers: { 'X-Session-Token': metadata.token },
      signal: AbortSignal.timeout(1500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function openUrlInBrowser(url: string): void {
  const platform = process.platform;
  const command = platform === 'darwin' ? 'open' : platform === 'win32' ? 'cmd' : 'xdg-open';
  const commandArgs = platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(command, commandArgs, {
      detached: true,
      stdio: 'ignore',
    });
    child.on('error', () => {
      // Non-fatal in headless environments without a desktop opener.
    });
    child.unref();
  } catch {
    // Non-fatal in headless environments.
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function printUsage(): void {
  const usage = `draw-it-out — Contractor briefing loop & Living Decision Ledger CLI

Commands:
  new --title "<title>" [--workspace <path>]
  round add <session-id> [--file <round.json> | --stdin]
  serve <session-id> [--port <n>] [--foreground] [--open] [--idle-minutes <n>]
  wait <session-id> [--timeout <seconds>]
  status <session-id>
  feedback <session-id> [--all]
  export <session-id> [--out <path>]
  close <session-id> [--reason "<reason>"]
  list

Global options:
  --home <dir>   Override session storage root (default: $DRAW_IT_OUT_HOME or ~/.draw-it-out)
`;
  process.stdout.write(usage);
}

async function handleNew(args: ParsedArgs, homeDir?: string): Promise<void> {
  const title = getStringFlag(args, 'title');
  if (!title) {
    throw new ValidationError(['new requires --title "<session title>"']);
  }
  const workspacePath = getStringFlag(args, 'workspace') ?? process.cwd();
  const session = await createSession({ title, workspacePath, homeDir });
  printJson({
    sessionId: session.sessionId,
    title: session.title,
    workspacePath: session.workspacePath,
    phase: session.phase,
    createdAt: session.createdAt,
  });
}

async function handleRoundAdd(args: ParsedArgs, homeDir?: string): Promise<void> {
  const sessionId = args.positionals[2];
  if (!sessionId) {
    throw new ValidationError(['round add requires <session-id>']);
  }
  const filePath = getStringFlag(args, 'file');
  const useStdin = hasFlag(args, 'stdin');
  if (filePath && useStdin) {
    throw new ValidationError(['round add accepts either --file <path> or --stdin, not both']);
  }
  const rawText = filePath
    ? await fs.readFile(path.resolve(filePath), 'utf8')
    : await readStdinText();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ValidationError(['Round payload must be valid JSON']);
  }

  const { session, round } = await addRound(sessionId, parsed, homeDir);
  printJson({
    sessionId: session.sessionId,
    roundNumber: round.roundNumber,
    kind: round.kind,
    title: round.title,
    slideCount: round.slides.length,
    phase: session.phase,
    highStakesTensionIds: getHighStakesTensions(session).map((decision) => decision.id),
  });
}

async function spawnBackgroundServer(options: {
  readonly sessionId: string;
  readonly port: number;
  readonly idleMinutes: number;
  readonly homeDir?: string;
}): Promise<ServerMetadata> {
  const childArgs: string[] = [];
  if (process.execArgv.includes('--experimental-strip-types')) {
    childArgs.push('--experimental-strip-types');
  }
  childArgs.push(
    CLI_FILE_PATH,
    'serve',
    options.sessionId,
    '--foreground',
    '--port',
    String(options.port),
    '--idle-minutes',
    String(options.idleMinutes),
  );
  if (options.homeDir) {
    childArgs.push('--home', options.homeDir);
  }

  let childExited: number | null = null;
  let spawnError: Error | undefined;
  const child = spawn(process.execPath, childArgs, {
    detached: true,
    stdio: 'ignore',
    env: process.env,
  });
  child.once('error', (error) => {
    spawnError = error;
  });
  child.once('exit', (code) => {
    childExited = code ?? 1;
  });
  child.unref();

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (spawnError) {
      throw new Error(`Failed to spawn background server: ${spawnError.message}`);
    }
    if (childExited !== null) {
      throw new Error(`Background server exited prematurely (code ${childExited})`);
    }
    const metadata = await readServerMetadata(options.sessionId, options.homeDir);
    if (metadata && metadata.pid === child.pid && (await isServerHealthy(metadata))) {
      return metadata;
    }
    await sleep(100);
  }

  throw new Error('Timed out waiting for background server to start');
}

async function handleServe(args: ParsedArgs, homeDir?: string): Promise<void> {
  const sessionId = args.positionals[1];
  if (!sessionId) {
    throw new ValidationError(['serve requires <session-id>']);
  }
  const port = getPortFlag(args);
  const idleMinutes = getNumberFlag(args, 'idle-minutes', 30);
  const foreground = hasFlag(args, 'foreground');
  const shouldOpen = hasFlag(args, 'open');

  // Verify session exists before spawning.
  await loadSession(sessionId, homeDir);

  if (foreground) {
    const running = await startSessionServer({
      sessionId,
      port,
      homeDir,
      idleTimeoutMs: idleMinutes * 60 * 1000,
      onIdleShutdown: () => {
        process.exit(0);
      },
      onShutdown: () => {
        process.exit(0);
      },
    });
    if (shouldOpen) {
      openUrlInBrowser(running.metadata.url);
    }
    printJson(running.metadata);

    const shutdown = async (): Promise<void> => {
      await running.close();
      process.exit(0);
    };
    process.once('SIGINT', () => {
      void shutdown();
    });
    process.once('SIGTERM', () => {
      void shutdown();
    });
    return;
  }

  const existing = await readServerMetadata(sessionId, homeDir);
  if (existing && (await isServerHealthy(existing))) {
    if (shouldOpen) {
      openUrlInBrowser(existing.url);
    }
    printJson({ ...existing, reused: true });
    return;
  }

  if (existing) {
    await clearServerMetadata(sessionId, homeDir, existing.pid);
  }

  const metadata = await spawnBackgroundServer({ sessionId, port, idleMinutes, homeDir });
  if (shouldOpen) {
    openUrlInBrowser(metadata.url);
  }
  printJson({ ...metadata, reused: false });
}

async function handleWait(args: ParsedArgs, homeDir?: string): Promise<void> {
  const sessionId = args.positionals[1];
  if (!sessionId) {
    throw new ValidationError(['wait requires <session-id>']);
  }
  const timeoutSeconds = getNumberFlag(args, 'timeout', 240);
  const startMs = Date.now();
  const deadlineMs = startMs + timeoutSeconds * 1000;

  while (true) {
    const submission = await popUnacknowledgedSubmission(sessionId, homeDir);
    if (submission) {
      const outcome: WaitOutcome =
        submission.intent === 'approve'
          ? { status: 'approved', submission }
          : { status: 'feedback', submission };
      printJson(outcome);
      return;
    }

    const session = await loadSession(sessionId, homeDir);
    if (isSessionClosed(session)) {
      if (session.submissions.some((item) => !item.acknowledgedAt)) {
        continue;
      }
      const outcome: WaitOutcome = { status: 'closed', reason: 'Session was closed' };
      printJson(outcome);
      return;
    }

    if (Date.now() >= deadlineMs) {
      const outcome: WaitOutcome = {
        status: 'timeout',
        waitedSeconds: Math.round((Date.now() - startMs) / 1000),
      };
      printJson(outcome);
      return;
    }

    await sleep(WAIT_POLL_MS);
  }
}

async function handleStatus(args: ParsedArgs, homeDir?: string): Promise<void> {
  const sessionId = args.positionals[1];
  if (!sessionId) {
    throw new ValidationError(['status requires <session-id>']);
  }
  const session = await loadSession(sessionId, homeDir);
  const serverMeta = await readServerMetadata(sessionId, homeDir);
  const serverRunning = serverMeta ? await isServerHealthy(serverMeta) : false;

  printJson({
    ...summarizeSession(session),
    server: serverRunning && serverMeta ? { url: serverMeta.url, pid: serverMeta.pid } : null,
  });
}

async function handleFeedback(args: ParsedArgs, homeDir?: string): Promise<void> {
  const sessionId = args.positionals[1];
  if (!sessionId) {
    throw new ValidationError(['feedback requires <session-id>']);
  }
  const session = await loadSession(sessionId, homeDir);
  if (hasFlag(args, 'all')) {
    printJson({ sessionId, submissions: session.submissions });
    return;
  }
  const latest = session.submissions[session.submissions.length - 1] ?? null;
  printJson({ sessionId, latest });
}

async function resolvePhysicalPath(targetPath: string): Promise<string> {
  const missingSegments: string[] = [];
  let cursor = path.resolve(targetPath);

  while (true) {
    try {
      const real = await fs.realpath(cursor);
      return missingSegments.length > 0 ? path.join(real, ...missingSegments.reverse()) : real;
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return path.resolve(targetPath);
      }
      missingSegments.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

async function resolveSafeExportPath(
  resolvedOut: string,
  sessionId: string,
  homeDir?: string,
): Promise<string> {
  const paths = getSessionPaths(sessionId, homeDir);
  const realSessionsRoot = await resolvePhysicalPath(paths.rootDir);
  const physicalTarget = await resolvePhysicalPath(resolvedOut);

  const relative = path.relative(realSessionsRoot, physicalTarget);
  if (
    relative === '' ||
    (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  ) {
    throw new ValidationError(['--out cannot write inside the internal session storage directory']);
  }
  return physicalTarget;
}

async function handleExport(args: ParsedArgs, homeDir?: string): Promise<void> {
  const sessionId = args.positionals[1];
  if (!sessionId) {
    throw new ValidationError(['export requires <session-id>']);
  }
  const session = await loadSession(sessionId, homeDir);
  const markdown = compileLivingDecisionLedger(session);
  const outPath = getStringFlag(args, 'out');
  if (outPath) {
    const resolvedOut = path.resolve(outPath);
    const writeTarget = await resolveSafeExportPath(resolvedOut, sessionId, homeDir);
    await writeTextAtomic(writeTarget, markdown, 0o644);
    await markLedgerExported(sessionId, writeTarget, homeDir);
    printJson({
      sessionId,
      outPath: writeTarget,
      bytes: Buffer.byteLength(markdown, 'utf8'),
      highStakesTensionIds: getHighStakesTensions(session).map((decision) => decision.id),
    });
    return;
  }
  process.stdout.write(markdown);
}

async function handleClose(args: ParsedArgs, homeDir?: string): Promise<void> {
  const sessionId = args.positionals[1];
  if (!sessionId) {
    throw new ValidationError(['close requires <session-id>']);
  }
  const reason = getStringFlag(args, 'reason') ?? 'Closed via CLI';
  const serverMeta = await readServerMetadata(sessionId, homeDir);
  let serverStopped = false;

  if (serverMeta) {
    const shutdownAccepted = await requestServerShutdown(serverMeta);
    if (shutdownAccepted) {
      const waitDeadline = Date.now() + 1500;
      while (Date.now() < waitDeadline && (await isServerHealthy(serverMeta))) {
        await sleep(50);
      }
      serverStopped = !(await isServerHealthy(serverMeta));
      if (serverStopped) {
        await clearServerMetadata(sessionId, homeDir, serverMeta.pid);
      }
    } else if (!(await isServerHealthy(serverMeta))) {
      // Stale metadata from a dead or recycled PID — clear without signalling unrelated processes.
      await clearServerMetadata(sessionId, homeDir, serverMeta.pid);
    }
  }
  const session = await closeSession(sessionId, reason, homeDir);
  printJson({
    sessionId: session.sessionId,
    phase: session.phase,
    serverStopped,
  });
}

async function handleList(homeDir?: string): Promise<void> {
  const sessions = await listSessions(homeDir);
  printJson({ sessions });
}

export async function runCli(argv: readonly string[]): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    return 1;
  }
  const command = args.positionals[0];
  const homeDir = getStringFlag(args, 'home');

  if (!command || command === 'help' || hasFlag(args, 'help')) {
    printUsage();
    return 0;
  }

  try {
    switch (command) {
      case 'new':
        await handleNew(args, homeDir);
        return 0;
      case 'round':
        if (args.positionals[1] === 'add') {
          await handleRoundAdd(args, homeDir);
          return 0;
        }
        throw new ValidationError([`Unknown round subcommand: "${args.positionals[1] ?? ''}"`]);
      case 'serve':
        await handleServe(args, homeDir);
        return 0;
      case 'wait':
        await handleWait(args, homeDir);
        return 0;
      case 'status':
        await handleStatus(args, homeDir);
        return 0;
      case 'feedback':
        await handleFeedback(args, homeDir);
        return 0;
      case 'export':
        await handleExport(args, homeDir);
        return 0;
      case 'close':
        await handleClose(args, homeDir);
        return 0;
      case 'list':
        await handleList(homeDir);
        return 0;
      default:
        throw new ValidationError([`Unknown command: "${command}"`]);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    return 1;
  }
}

function resolveRealPathSafe(filePath: string): string {
  try {
    return fsSync.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolveRealPathSafe(process.argv[1]) === resolveRealPathSafe(CLI_FILE_PATH);

if (isEntrypoint) {
  runCli(process.argv.slice(2)).then((exitCode) => {
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    }
  });
}
