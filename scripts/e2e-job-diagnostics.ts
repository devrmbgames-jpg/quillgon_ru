/**
 * Focused live-console diagnostics on a disposable public book.
 * Build the desktop, then: CHROME=/path/to/chromium node --import tsx scripts/e2e-job-diagnostics.ts
 * Provider events are an explicitly labelled fixture; no model or author files are used.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import type { BackendActivity } from '../packages/agents/src/adapter/types.js';
import { chromePath } from './browser.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'quillgon-job-diagnostics-'));
const projectDir = path.join(temp, 'book');
const screenshot = path.join(root, 'docs', 'screenshots', 'job-console-diagnostics.png');
process.env.QUILLGON_HOME = path.join(temp, 'settings');
process.env.QUILLGON_OFFLINE = '1';
fs.cpSync(path.join(root, 'fixtures', 'novella'), projectDir, {
  recursive: true, filter: source => !source.includes(`${path.sep}.engine`) && !source.includes(`${path.sep}.git`),
});

const { NovelServer } = await import('@quillgon/server');
const { modelExecution } = await import('../packages/agents/src/adapter/execution.js');
const server = new NovelServer({ staticDir: path.join(root, 'apps', 'desktop', 'dist') });
server.open(projectDir);
const base = `http://127.0.0.1:${await server.listen(0)}`;
const manuscripts = new Map([...server.engine!.store.project.scenes.values()].map(scene => [scene.id, scene.prose?.body]));
const started = Date.now();
const displayNow = started + 20 * 60_000;
const unchangedSince = started + 15 * 60_000;
const usage = { type: 'usage' as const, inputTokens: 44130, outputTokens: 54, cachedInputTokens: 21706, reasoningOutputTokens: 12 };
const goal = { type: 'goal' as const, status: 'active', tokenBudget: 100000, tokensUsed: 22478 };
let emit!: (event: BackendActivity, at?: number) => void;
let finish: (() => void) | undefined;
let ready!: () => void;
const initialized = new Promise<void>(resolve => { ready = resolve; });
const { job: jobId } = server.job('write', async progress => {
  const execution = modelExecution();
  assert.ok(execution);
  emit = (event, at = displayNow) => execution.onActivity({
    ...event, at, requestId: 'public-diagnostics', agent: 'writer.write', provider: 'codex',
    model: 'test-fixture (без вызова ИИ)', format: 'text', threadId: 'public-thread', turnId: 'public-turn',
  });
  progress('write', 'Диагностический пример: тестовый поток Codex, публичная книга.');
  emit({ type: 'status', status: 'started', message: 'Тестовый запрос принят приложением.' }, started);
  emit(usage, unchangedSince);
  emit(goal, unchangedSince);
  emit({ type: 'status', status: 'waiting', message: 'Тестовый Codex сообщил idle: ход завершён, ожидается продолжение активной цели.' }, unchangedSince);
  // An old timer-only heartbeat must not be presented as a native RPC reply.
  emit({ type: 'heartbeat', status: 'running' });
  await new Promise<void>(resolve => { finish = resolve; ready(); });
  return { fixture: true };
}, { queue: false });
await initialized;

let browser: Browser | undefined;
const errors: string[] = [];
const snapshot = async () => {
  const response = await fetch(`${base}/api/jobs/${jobId}`, { headers: { 'x-quillgon-token': server.token } });
  assert.ok(response.ok);
  return response.json();
};

try {
  browser = await chromium.launch({ executablePath: chromePath() });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  await page.clock.install({ time: displayNow });
  await page.goto(`${base}/#/scene/s12`);
  await page.getByRole('button', { name: 'Ход работы ИИ', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Ход работы ИИ', exact: true });
  const missing = panel.locator('.job-console-no-result');
  await missing.waitFor();
  assert.match(await missing.innerText(), /20 мин/);
  assert.equal(await panel.getByText('Ответ на проверку Codex ещё не получен', { exact: true }).count(), 1);
  assert.equal(await panel.locator('.job-console-output').count(), 0);
  assert.match(await panel.locator('.job-console-operation').innerText(), /idle/);
  assert.match(await panel.locator('.job-console-quiet').innerText(), /Нового текста или публичной сводки нет 20 мин/);

  const before = await snapshot();
  emit(usage, displayNow + 500);
  emit(goal, displayNow + 500);
  const after = await snapshot();
  assert.equal(after.activity.events.length, before.activity.events.length, 'Duplicate accounting does not add log rows');
  assert.equal(after.activity.usage.at, unchangedSince, 'Repeated usage does not refresh its changed-at time');
  assert.equal(after.activity.lastEventAt, before.activity.lastEventAt, 'Repeated accounting does not simulate new activity');
  assert.equal(after.activity.lastContentAt, undefined);

  emit({ type: 'heartbeat', status: 'responsive', message: 'Тест: thread/read ответил.' });
  await panel.getByText(/^Codex ответил на проверку:/).waitFor();
  assert.match(await missing.innerText(), /20 мин/);
  const confirmedAt = (await snapshot()).activity.heartbeatAt;
  emit({ type: 'heartbeat', status: 'unresponsive', message: 'Тест: ответа на проверку пока нет.' }, displayNow + 1000);
  await panel.getByText(/^Codex пока не ответил на проверку/).waitFor();
  assert.equal((await snapshot()).activity.heartbeatAt, confirmedAt, 'An unanswered probe cannot overwrite the last confirmed reply');
  assert.match(await missing.innerText(), /20 мин/);
  emit({ type: 'heartbeat', status: 'responsive', message: 'Тест: thread/read снова ответил.' }, displayNow + 1500);
  await panel.getByText(/^Codex ответил на проверку:/).waitFor();
  assert.equal(await panel.getByText('Goal: Цель активна', { exact: true }).count(), 1);
  console.log('✓ Missing result text stays explicit through duplicate usage/Goal, responsive RPC, unanswered RPC and idle state.');

  await page.setViewportSize({ width: 1024, height: 768 });
  assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1), 'Expanded diagnostics fit the laptop width');
  await panel.getByLabel('Следить за новыми', { exact: true }).scrollIntoViewIfNeeded();
  assert.ok(await panel.getByLabel('Следить за новыми', { exact: true }).evaluate(element => {
    const box = element.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= window.innerHeight;
  }), 'The log controls remain reachable at laptop height');
  await page.setViewportSize({ width: 1440, height: 1100 });
  await panel.locator('.dialog-body').evaluate(element => { element.scrollTop = 0; });
  await panel.getByLabel('Следить за новыми', { exact: true }).uncheck();
  await panel.locator('.job-console-feed').evaluate(element => { element.scrollTop = 0; });
  fs.mkdirSync(path.dirname(screenshot), { recursive: true });
  await page.screenshot({ path: screenshot, fullPage: true, animations: 'disabled' });

  emit({ type: 'summary', itemId: 'public-summary', text: 'Тестовая публичная сводка: проверка отделения нового содержания от служебных сообщений.' }, displayNow + 2000);
  await panel.getByText('Тестовая публичная сводка: проверка отделения нового содержания от служебных сообщений.', { exact: true }).waitFor();
  assert.match(await missing.innerText(), /20 мин/, 'A summary alone is not result prose');
  assert.equal((await snapshot()).activity.lastContentAt, displayNow + 2000);
  emit({ type: 'text', text: 'Публичный образец нового текста сцены.', append: false }, displayNow + 2500);
  await panel.locator('.job-console-output pre').waitFor();
  await missing.waitFor({ state: 'hidden' });
  assert.equal(await panel.locator('.job-console-output pre').innerText(), 'Публичный образец нового текста сцены.');
  const changedAt = (await snapshot()).activity.lastContentAt;
  emit({ type: 'text', text: 'Публичный образец нового текста сцены.', append: false }, displayNow + 3000);
  assert.equal((await snapshot()).activity.lastContentAt, changedAt, 'An identical text replay does not refresh the content clock');
  for (const [id, prose] of manuscripts) assert.equal(server.engine!.store.scene(id).prose?.body, prose, 'The diagnostics scenario never changes a manuscript');
  assert.deepEqual(errors, [], 'Browser page errors');
  console.log('✓ A new summary updates content activity without pretending to be prose; actual text removes the no-result notice.');
  console.log('Job diagnostics acceptance passed; browser page errors: 0.');
} finally {
  finish?.();
  await browser?.close();
  server.close();
  await new Promise(resolve => setTimeout(resolve, 100));
  fs.rmSync(temp, { recursive: true, force: true });
}
