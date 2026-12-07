import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { compileLivingDecisionLedger } from '../src/export.ts';
import { startSessionServer } from '../src/server.ts';
import { addRound, createSession, loadSession, popUnacknowledgedSubmission } from '../src/state.ts';
import { makeRoundOneDraft, makeRoundTwoDeltaDraft } from './fixtures.ts';

async function findChromiumExecutable(): Promise<string> {
  let playwrightExecutable: string | undefined;
  try {
    playwrightExecutable = chromium.executablePath();
  } catch {
    playwrightExecutable = undefined;
  }

  const candidates = [
    process.env.CHROME_PATH,
    playwrightExecutable,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try next candidate.
    }
  }

  // Fallback to any cached Playwright Chromium revision under ~/.cache/ms-playwright.
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    const entries = (await fs.readdir(cacheDir)).filter((name) => name.startsWith('chromium-'));
    for (const entry of entries.sort().reverse()) {
      for (const subdir of ['chrome-linux', 'chrome-linux64', 'chrome-linux-arm64']) {
        const candidate = path.join(cacheDir, entry, subdir, 'chrome');
        try {
          await fs.access(candidate);
          return candidate;
        } catch {
          // Try next subdir.
        }
      }
    }
  } catch {
    // Cache directory does not exist.
  }

  throw new Error('No Chromium/Chrome executable found. Set CHROME_PATH to run E2E tests.');
}

let browser: Browser;
let tempHome = '';

beforeAll(async () => {
  tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'draw-it-out-e2e-'));
  const executablePath = await findChromiumExecutable();
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
});

afterAll(async () => {
  if (browser) {
    await browser.close();
  }
  if (tempHome) {
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

describe('deck.html browser E2E workflow', () => {
  test('renders all visual tools, persists drafts across reload, completes delta round via SSE, and approves ledger', async () => {
    const created = await createSession({
      title: 'E2E Contractor Briefing',
      workspacePath: '/tmp/e2e-repo',
      homeDir: tempHome,
    });
    await addRound(created.sessionId, makeRoundOneDraft(), tempHome);

    const running = await startSessionServer({
      sessionId: created.sessionId,
      homeDir: tempHome,
      idleTimeoutMs: 60_000,
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();

    try {
      await page.goto(running.metadata.url, { waitUntil: 'networkidle' });

      // Slide 1 (Context): verify title, tension pill, flow SVG, and code block
      await page.waitForSelector('.slide-title');
      expect(await page.textContent('#session-title')).toBe('E2E Contractor Briefing');
      expect(await page.textContent('.slide-title')).toContain('Current Repository Touchpoints');
      expect(await page.isVisible('#tension-pill')).toBe(true);
      expect(await page.locator('svg.diagram-svg').count()).toBe(1);
      expect(await page.locator('pre.code-pre').count()).toBe(1);

      // Navigate to Slide 2 (Mental Model) via keyboard ArrowRight: verify sequence SVG + sandboxed HTML iframe
      await page.keyboard.press('ArrowRight');
      expect(await page.textContent('.slide-title')).toContain('Proposed Zero-Bounce Wakeup Loop');
      expect(await page.locator('svg.diagram-svg').count()).toBe(1);
      const htmlFrame = page.locator('iframe.sandbox-frame');
      expect(await htmlFrame.count()).toBe(1);
      expect(await htmlFrame.getAttribute('sandbox')).toBe('');

      // Add a slide comment and toggle "Ask agent to go deeper"
      await page.fill('#slide-comment-input', 'Can we also show timeout retry?');
      await page.check('#deep-dive-request-checkbox');

      // Jump straight to unresolved one-way door via Tension pill (Slide 3: Decision)
      await page.click('#tension-pill');
      expect(await page.textContent('.slide-title')).toContain('Where Should Session State Live?');
      expect(await page.locator('.comparison-col').count()).toBe(2);
      expect(await page.locator('iframe.sandbox-frame').getAttribute('sandbox')).toBe('');

      // Expand pre-authored Go Deeper drawer
      await page.click('.deep-dive summary');
      expect(await page.textContent('.deep-dive-body')).toContain('Why external storage wins');

      // Select option and leave conviction as "Leaning Default" (tension alert remains visible!)
      await page.click('[data-option-id="home-dir"]');
      await page.click('[data-conviction="leaning"]');
      expect(await page.isVisible('.tension-alert')).toBe(true);
      await page.fill('[data-decision-note]', 'Revisit if CI needs repo-local path');

      // Reload the page and verify localStorage draft persisted!
      await page.reload({ waitUntil: 'networkidle' });
      await page.click('#tension-pill');
      expect(await page.inputValue('[data-decision-note]')).toBe(
        'Revisit if CI needs repo-local path',
      );
      expect(await page.locator('[data-option-id="home-dir"].selected').count()).toBe(1);

      // Navigate to Slide 4 (Assumptions) and challenge idle-timeout
      await page.click('#next-btn');
      expect(await page.textContent('.slide-title')).toContain('Reversible Defaults Absorbed');
      await page.click('[data-toggle-challenge="idle-timeout"]');
      await page.fill('[data-challenge-note="idle-timeout"]', 'Make idle timeout configurable');

      // Submit batched Round 1 feedback
      await page.click('#send-feedback-btn');
      await page.waitForSelector('.status-banner');
      expect(await page.textContent('.status-banner')).toContain('Feedback sent');

      // Verify backend received the exact batched submission
      const fb1 = await popUnacknowledgedSubmission(created.sessionId, tempHome);
      expect(fb1?.intent).toBe('iterate');
      expect(fb1?.slideComments).toHaveLength(1);
      expect(fb1?.slideComments[0]?.requestDeepDive).toBe(true);
      expect(fb1?.decisionResponses[0]?.conviction).toBe('leaning');
      expect(fb1?.assumptionChallenges[0]?.assumptionId).toBe('idle-timeout');

      // Agent publishes Round 2 Delta -> browser auto-updates over SSE to Round 2!
      await addRound(created.sessionId, makeRoundTwoDeltaDraft(), tempHome);
      await page
        .locator('.slide-title', { hasText: 'Updated Lifecycle Plan' })
        .waitFor({ timeout: 5000 });
      expect(await page.textContent('.status-banner.delta')).toContain(
        'Promoted idle-timeout assumption',
      );

      // Answer Round 2 decision by typing only a note first (must remain valid 'open', not fail with 400)
      await page.click('#next-btn');
      await page.fill('[data-decision-note]', 'Need to check team preference');
      expect(await page.getAttribute('[data-conviction="open"]', 'aria-pressed')).toBe('true');

      // Then select an option and set leaning
      await page.click('[data-option-id="thirty-min"]');
      await page.click('[data-conviction="leaning"]');
      expect(await page.getAttribute('[data-option-id="thirty-min"]', 'aria-pressed')).toBe('true');

      // Clicking Approve while one-way door is still leaning must open the tension confirmation guard!
      await page.click('#approve-btn');
      expect(await page.isVisible('#approve-confirm.visible')).toBe(true);
      await page.click('#confirm-approve-btn');

      await page
        .locator('#phase-pill', { hasText: 'Aligned & Approved' })
        .waitFor({ timeout: 5000 });
      expect(await page.isDisabled('#send-feedback-btn')).toBe(true);
      expect(await page.isDisabled('#approve-btn')).toBe(true);

      const finalSession = await loadSession(created.sessionId, tempHome);
      expect(finalSession.phase).toBe('approved');
      const ledger = compileLivingDecisionLedger(finalSession);
      expect(ledger).toContain('## Agent Revisit Contract');
      expect(ledger).toContain('## High-Stakes Tensions');
      expect(ledger).toContain('Server Idle Shutdown Policy');
    } finally {
      await context.close();
      await running.close();
    }
  });
});
