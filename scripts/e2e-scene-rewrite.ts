/**
 * Rewrite access and the live job console, using a disposable public book.
 * Build the desktop UI, then run: node --import tsx scripts/e2e-scene-rewrite.ts
 * To reproduce the former UI gap with a preserved old build:
 * QUILLGON_UI_DIR=/path/to/old/dist node --import tsx scripts/e2e-scene-rewrite.ts --baseline
 * The console screenshot uses an explicitly labelled test provider, not a live model.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { chromePath } from './browser.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baseline = process.argv.includes('--baseline');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'quillgon-scene-rewrite-'));
const projectDir = path.join(temp, 'book');
const screenshots = path.join(root, 'docs', 'screenshots');
const sceneId = 's12';
process.env.QUILLGON_HOME = path.join(temp, 'settings');
process.env.QUILLGON_OFFLINE = '1';
fs.cpSync(path.join(root, 'fixtures', 'novella'), projectDir, {
  recursive: true, filter: source => !source.includes(`${path.sep}.engine`) && !source.includes(`${path.sep}.git`),
});
fs.mkdirSync(screenshots, { recursive: true });

const { GraphStore, paths } = await import('@quillgon/core');
const { modelExecution, ModelCancelledError } = await import('../packages/agents/src/adapter/execution.js');
const initial = GraphStore.open(projectDir, { memoryIndex: true });
await initial.repo.init();
initial.saveCard({ ...initial.scene(sceneId).card, title: 'Письмо на причале', status: 'draft', lock: 'none' });
initial.markInSync(sceneId);
await initial.checkpoint('Public sample for rewrite and console acceptance');
initial.close();

const { NovelServer } = await import('@quillgon/server');
const server = new NovelServer({ staticDir: process.env.QUILLGON_UI_DIR ?? path.join(root, 'apps', 'desktop', 'dist') });
server.open(projectDir);
const base = `http://127.0.0.1:${await server.listen(0)}`;
let browser: Browser | undefined;
let releaseWrite: (() => void) | undefined;
const errors: string[] = [];
const api = async (endpoint: string, method = 'GET', body?: unknown) => {
  const response = await fetch(`${base}/api${endpoint}`, {
    method,
    headers: { 'x-quillgon-token': server.token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json();
  assert.ok(response.ok, `${method} ${endpoint}: ${JSON.stringify(result)}`);
  return result;
};
const settle = async (id: string, expected = 'done') => {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    const job = await api(`/jobs/${id}`);
    if (job.state !== 'running') {
      assert.equal(job.state, expected, JSON.stringify(job));
      return job;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Job ${id} did not finish`);
};
const startFrom = async (page: Page, button: Locator, endpoint: string) => {
  const response = page.waitForResponse(r => r.url() === `${base}/api${endpoint}` && r.request().method() === 'POST');
  await button.click();
  const result = await (await response).json();
  assert.ok(result.job, JSON.stringify(result));
  return result.job as string;
};

try {
  browser = await chromium.launch({ executablePath: chromePath() });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  await page.goto(`${base}/#/scene/${sceneId}`);
  await page.getByLabel('Scene text', { exact: true }).waitFor();
  const fresh = page.locator('.prose-toolbar').getByRole('button', { name: 'Написать заново', exact: true });
  const oldFresh = page.getByRole('button', { name: 'Rewrite from the plan', exact: true });
  const refreshFacts = page.locator('.prose-toolbar').getByRole('button', { name: 'Обновить факты и связи', exact: true });
  assert.equal((await api(`/scenes/${sceneId}`)).sync.state, 'in_sync');

  if (baseline) {
    assert.equal(await fresh.count(), 0, 'Former UI has no persistent rewrite action');
    assert.equal(await oldFresh.count(), 0, 'Former rewrite action is absent for an in-sync scene');
    const before = await api(`/scenes/${sceneId}`);
    await api(`/scenes/${sceneId}/card`, 'PUT', { card: { ...before.card, purpose: `${before.card.purpose} A fresh telling.` } });
    await page.reload();
    await oldFresh.waitFor();
    const written = await startFrom(page, oldFresh, `/scenes/${sceneId}/regenerate`);
    await settle(written);
    await oldFresh.waitFor({ state: 'hidden' });
    assert.ok((await api(`/scenes/${sceneId}`)).prose.body.trim(), 'The existing fresh handler still writes successfully');
    console.log('✓ Baseline: rewrite works in card_ahead, then its only button disappears after successful writing.');

    const prose = (await api(`/scenes/${sceneId}`)).prose.body;
    await api(`/scenes/${sceneId}/prose`, 'PUT', { body: `${prose}\n\nAn author adds a quiet final observation.` });
    await page.reload();
    await refreshFacts.waitFor();
    await settle(await startFrom(page, refreshFacts, `/scenes/${sceneId}/refresh`));
    await page.reload();
    await page.getByLabel('Scene text', { exact: true }).waitFor();
    assert.equal((await api(`/scenes/${sceneId}`)).sync.state, 'in_sync');
    assert.equal(await oldFresh.count(), 0, 'Refreshing facts also leaves no rewrite action');
    console.log('✓ Baseline: after refreshing facts the in-sync scene has no way to request fresh writing.');

    await api(`/scenes/${sceneId}/prose`, 'PUT', { body: '' });
    await page.reload();
    const emptyWrite = page.getByRole('button', { name: 'Написать сцену заново', exact: true });
    await emptyWrite.waitFor();
    await settle(await startFrom(page, emptyWrite, `/scenes/${sceneId}/write`));
    assert.ok((await api(`/scenes/${sceneId}`)).prose.body.trim(), 'Writing an emptied scene still works');
    console.log('✓ Baseline: the separate “Написать сцену заново” empty-scene action also works.');
  } else {
    await fresh.waitFor();
    assert.equal(await fresh.isDisabled(), false, 'An in-sync written scene can be rewritten');
    await page.getByRole('button', { name: 'План сцены', exact: true }).click();
    const title = page.getByLabel('Название сцены', { exact: true });
    await title.fill('Несохранённое название');
    assert.equal(await fresh.isDisabled(), true, 'An unsaved card prevents writing against a stale plan');
    await page.locator('#scene-inspector').getByRole('button', { name: 'Отклонить', exact: true }).click();
    assert.equal(await fresh.isDisabled(), false);
    await page.getByRole('button', { name: 'Закрыть план сцены', exact: true }).click();
    await api(`/scenes/${sceneId}/status`, 'POST', { lock: 'prose' });
    await page.reload();
    await fresh.waitFor();
    assert.equal(await fresh.isDisabled(), true, 'A prose lock prevents replacement');
    await api(`/scenes/${sceneId}/status`, 'POST', { lock: 'none' });
    const before = await api(`/scenes/${sceneId}`);
    await api(`/scenes/${sceneId}/card`, 'PUT', { card: { ...before.card, purpose: `${before.card.purpose} A fresh telling.` } });
    await api(`/scenes/${sceneId}/prose`, 'PUT', { body: `${before.prose.body}\n\nAn author adds a quiet final observation.` });
    await page.reload();
    await fresh.waitFor();
    assert.equal((await api(`/scenes/${sceneId}`)).sync.state, 'conflict');
    assert.equal(await fresh.isDisabled(), true, 'A plan/text conflict keeps the existing resolution gate');
    await settle(await startFrom(page, refreshFacts, `/scenes/${sceneId}/refresh`));
    await page.reload();
    await fresh.waitFor();
    assert.equal((await api(`/scenes/${sceneId}`)).sync.state, 'in_sync');
    assert.equal(await fresh.isDisabled(), false, 'Refreshing facts keeps the explicit rewrite action available');
    console.log('✓ Persistent rewrite is available after refresh and respects dirty-card, prose-lock and conflict gates.');

    // A real server job and actual offline writer, with an explicit test-provider
    // event stream and a gate so the running console can be inspected deterministically.
    const originalWrite = server.engine!.agents.write.bind(server.engine!.agents);
    let requestNumber = 0;
    server.engine!.agents.write = async (input, options) => {
      const execution = modelExecution();
      assert.ok(execution, 'The writer is attached to its server job');
      const meta = { requestId: `public-fixture-${++requestNumber}`, agent: 'writer', provider: 'test-provider', model: 'public-fixture', format: 'text' as const };
      const event = (value: Parameters<typeof execution.onActivity>[0]) => execution.onActivity(value);
      event({ ...meta, at: Date.now(), type: 'status', status: 'started', message: 'Тестовый провайдер: проверка потока на публичном примере.' });
      event({ ...meta, at: Date.now(), type: 'summary', itemId: 'public-summary', message: 'Тестовая сводка провайдера: карточка сцены получена, формируется новый вариант.' });
      event({ ...meta, at: Date.now(), type: 'goal', status: 'active', tokenBudget: 64000, tokensUsed: 1234 });
      const result = await originalWrite(input, options);
      event({ ...meta, at: Date.now(), type: 'text', text: result.prose, append: false });
      await new Promise<void>((resolve, reject) => {
        const abort = () => { releaseWrite = undefined; reject(new ModelCancelledError()); };
        releaseWrite = () => { execution.signal.removeEventListener('abort', abort); releaseWrite = undefined; resolve(); };
        execution.signal.addEventListener('abort', abort, { once: true });
        if (execution.signal.aborted) abort();
      });
      event({ ...meta, at: Date.now(), type: 'status', status: 'completed', message: 'Тестовый провайдер: вариант передан приложению.' });
      return result;
    };
    const pendingProse = `${(await api(`/scenes/${sceneId}`)).prose.body}\n\nLATEST UNSAVED AUTHOR WORDS MUST SURVIVE IN HISTORY.`;
    await page.getByLabel('Scene text', { exact: true }).fill(pendingProse);
    const rewritten = await startFrom(page, fresh, `/scenes/${sceneId}/regenerate`);
    assert.equal(await fresh.isDisabled(), true, 'The active writing job disables duplicate requests');
    await page.getByRole('button', { name: 'Ход работы ИИ', exact: true }).click();
    const consolePanel = page.getByRole('dialog', { name: 'Ход работы ИИ', exact: true });
    await consolePanel.getByText('Тестовая сводка провайдера:', { exact: false }).waitFor();
    await consolePanel.locator('.job-console-output pre').waitFor();
    assert.equal(await consolePanel.getByText('Сервер подключён', { exact: true }).count(), 1);
    assert.ok((await consolePanel.locator('.job-console-output pre').innerText()).trim().length > 100, 'Actual provider text appears before job completion');
    assert.equal((await api(`/jobs/${rewritten}`)).state, 'running');
    await page.clock.install();
    await page.clock.fastForward(21 * 60 * 1000);
    await page.waitForFunction(() => [...document.querySelectorAll('.job-console-metrics dd')].some(element => element.textContent?.startsWith('21 мин')));
    assert.equal((await api(`/jobs/${rewritten}`)).state, 'running', 'Twenty-one UI minutes do not abort the server job');
    await page.setViewportSize({ width: 1024, height: 768 });
    assert.ok(await consolePanel.evaluate(element => element.getBoundingClientRect().right <= window.innerWidth && element.scrollWidth <= element.clientWidth + 1), 'The console fits a laptop viewport without horizontal overflow');
    assert.ok(await consolePanel.locator('.dialog-body').evaluate(element => element.scrollHeight <= element.clientHeight + 1 || ['auto', 'scroll'].includes(getComputedStyle(element).overflowY)), 'The console content is reachable at a laptop height');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await consolePanel.getByLabel('Следить за новыми', { exact: true }).uncheck();
    await consolePanel.locator('.job-console-feed').evaluate(element => { element.scrollTop = 0; });
    await page.screenshot({ path: path.join(screenshots, 'job-console.png'), fullPage: true, animations: 'disabled' });
    await page.reload();
    await page.getByRole('button', { name: 'Ход работы ИИ', exact: true }).click();
    await consolePanel.locator('.job-console-output pre').waitFor();
    assert.equal((await api(`/jobs/${rewritten}`)).state, 'running', 'Reload restores the activity without starting another writer');
    await consolePanel.getByRole('button', { name: 'Закрыть', exact: true }).click();
    assert.ok(releaseWrite);
    releaseWrite();
    await settle(rewritten);
    const after = await api(`/scenes/${sceneId}`);
    assert.notEqual(after.prose.body, pendingProse, 'Fresh writing saves the new draft');
    const history = await server.engine!.store.repo.history(paths.prose(sceneId), 20);
    const versions = await Promise.all(history.map(hash => server.engine!.store.repo.readAt(hash, paths.prose(sceneId))));
    assert.ok(versions.some(text => text?.includes('LATEST UNSAVED AUTHOR WORDS MUST SURVIVE IN HISTORY.')), 'The flushed author edit is preserved in history before replacement');
    await page.reload();
    await fresh.waitFor();
    assert.equal(await fresh.isDisabled(), false, 'Successful writing keeps the rewrite action accessible');
    assert.equal((await api(`/scenes/${sceneId}`)).prose.body, after.prose.body);
    console.log('✓ Pending prose is flushed, the old text remains in history, streaming activity survives reload, and the long-job UI keeps running.');

    const cancelled = await startFrom(page, fresh, `/scenes/${sceneId}/regenerate`);
    await page.getByRole('button', { name: 'Ход работы ИИ', exact: true }).click();
    await consolePanel.getByRole('button', { name: 'Отменить сейчас', exact: true }).click();
    await settle(cancelled, 'stopped');
    await consolePanel.getByRole('button', { name: 'Отменить сейчас', exact: true }).waitFor({ state: 'hidden' });
    assert.equal((await api(`/scenes/${sceneId}`)).prose.body, after.prose.body, 'Cancellation before the draft is returned keeps existing prose');
    await consolePanel.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await page.reload();
    await fresh.waitFor();
    await page.screenshot({ path: path.join(screenshots, 'scene-rewrite.png'), fullPage: true, animations: 'disabled' });
    console.log('✓ Immediate cancellation stops the active request and preserves the previous manuscript.');

    await page.goto(`${base}/#/settings/models`);
    await page.getByRole('button', { name: 'Подписка ChatGPT (Codex)', exact: true }).click();
    await page.getByRole('button', { name: 'Goal / Persistent', exact: true }).click();
    await page.getByLabel('Бюджет токенов на цель', { exact: true }).fill('10');
    assert.equal(await page.getByRole('button', { name: 'Сохранить', exact: true }).isDisabled(), true, 'An invalid budget cannot be saved');
    await page.getByLabel('Бюджет токенов на цель', { exact: true }).fill('96000');
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await page.waitForFunction(async () => {
      const token = document.querySelector<HTMLMetaElement>('meta[name="quillgon-token"]')?.content ?? '';
      const project = await (await fetch('/api/project', { headers: { 'x-quillgon-token': token } })).json();
      return project.book.writing.goal_mode === 'persistent' && project.book.writing.goal_token_budget === 96000;
    });
    await page.reload();
    await page.getByLabel('Бюджет токенов на цель', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('Бюджет токенов на цель', { exact: true }).inputValue(), '96000');
    assert.equal(await page.getByRole('button', { name: 'Goal / Persistent', exact: true }).getAttribute('aria-pressed'), 'true');
    await page.locator('.goal-settings').screenshot({ path: path.join(screenshots, 'goal-settings.png'), animations: 'disabled' });
    console.log('✓ Goal/Persistent settings and the token budget save and survive reload; invalid budgets are blocked.');
  }
  assert.deepEqual(errors, [], 'Browser page errors');
  console.log(`${baseline ? 'Baseline reproduction' : 'Rewrite and live console acceptance'} passed; browser page errors: 0.`);
} finally {
  releaseWrite?.();
  await browser?.close();
  server.close();
  await new Promise(resolve => setTimeout(resolve, 100));
  fs.rmSync(temp, { recursive: true, force: true });
}
