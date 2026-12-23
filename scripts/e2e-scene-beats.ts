/**
 * Reordering and inserting scene steps in the real editor, using a disposable
 * public fixture. Build the desktop UI, then run:
 * node --import tsx scripts/e2e-scene-beats.ts
 * No provider keys or model calls are needed.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { chromePath } from './browser.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'quillgon-scene-beats-'));
const projectDir = path.join(temp, 'book');
const screenshots = path.join(root, 'docs', 'screenshots');
const sceneId = 's12';
const originalBeats = [
  'Мара встречает Джори на пустом причале.',
  'Джори показывает письмо, которое берег все эти годы.',
  'Мара решает сохранить письмо и исправить запись в журнале.',
];
process.env.QUILLGON_HOME = path.join(temp, 'settings');
process.env.QUILLGON_OFFLINE = '1';
fs.cpSync(path.join(root, 'fixtures', 'novella'), projectDir, {
  recursive: true, filter: source => !source.includes(`${path.sep}.engine`) && !source.includes(`${path.sep}.git`),
});
fs.mkdirSync(screenshots, { recursive: true });

const { GraphStore } = await import('@quillgon/core');
const initial = GraphStore.open(projectDir, { memoryIndex: true });
await initial.repo.init();
initial.saveCard({
  ...initial.scene(sceneId).card,
  title: 'Письмо на причале',
  purpose: 'Мара узнаёт, почему Джори столько лет молчал о письме.',
  outcome: 'Мара решает восстановить правду и сохранить письмо.',
  time: 'Рассвет, 18 марта',
  beats: originalBeats,
  status: 'draft',
  lock: 'none',
});
initial.saveProse(sceneId,
  'Джори сидел на краю причала. Рядом лежал конверт, которому за прошедшие годы досталось больше внимания, чем самому Джори.\n\n' +
  '— Я хотел отдать его раньше, — сказал он.\n\n' +
  'Мара присела рядом и взяла письмо. Море на этот раз ничего не подсказало. Видимо, решило не вмешиваться в семейные дела.',
  'generated');
initial.markInSync(sceneId);
await initial.checkpoint('Public sample for scene-step editing acceptance');
const manuscriptFiles = [...initial.project.scenes.keys()].map(id => path.join(projectDir, 'scenes', id, 'prose.md'));
const manuscripts = new Map(manuscriptFiles.map(file => [file, fs.readFileSync(file, 'utf8')]));
initial.close();

const { NovelServer } = await import('@quillgon/server');
const server = new NovelServer({ staticDir: path.join(root, 'apps', 'desktop', 'dist') });
server.open(projectDir);
const base = `http://127.0.0.1:${await server.listen(0)}`;
let browser: Browser | undefined;
const errors: string[] = [];
const api = async (endpoint: string) => {
  const response = await fetch(`${base}/api${endpoint}`, { headers: { 'x-quillgon-token': server.token } });
  const result = await response.json();
  assert.ok(response.ok, `GET ${endpoint}: ${JSON.stringify(result)}`);
  return result;
};
const assertManuscriptsUnchanged = () => {
  for (const [file, text] of manuscripts) assert.equal(fs.readFileSync(file, 'utf8'), text, `${path.relative(projectDir, file)} remains byte-for-byte unchanged`);
};

try {
  browser = await chromium.launch({ executablePath: chromePath() });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  const before = await api(`/scenes/${sceneId}`);
  await page.goto(`${base}/#/scene/${sceneId}`);
  await page.getByLabel('Scene text', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'План сцены', exact: true }).click();
  const editor = page.locator('.scene-beats-editor');
  const pane = page.locator('#scene-inspector');
  await editor.waitFor();
  const expectBeats = async (expected: string[]) => {
    await page.waitForFunction(values => {
      const inputs = [...document.querySelectorAll<HTMLTextAreaElement>('.scene-beats-editor textarea')];
      return JSON.stringify(inputs.map(input => input.value)) === JSON.stringify(values);
    }, expected, { timeout: 5000 });
    assert.deepEqual(await editor.locator('textarea').evaluateAll(inputs => inputs.map(input => (input as HTMLTextAreaElement).value)), expected);
  };
  await expectBeats(originalBeats);

  await editor.getByRole('button', { name: 'Переместить шаг 1 вниз', exact: true }).click();
  await expectBeats([originalBeats[1], originalBeats[0], originalBeats[2]]);

  // Use real mouse movement so this exercises pointer activation and dropping
  // through the handle, rather than only dispatching synthetic drag events.
  await editor.scrollIntoViewIfNeeded();
  const handle = editor.getByRole('button', { name: 'Перетащить шаг 3', exact: true });
  await handle.scrollIntoViewIfNeeded();
  const source = await handle.boundingBox();
  const target = await editor.locator('.scene-beats-editor__row').first().boundingBox();
  assert.ok(source && target, 'Both drag endpoints are visible');
  const start = { x: source.x + source.width / 2, y: source.y + source.height / 2 };
  const destination = { x: target.x + target.width / 2, y: target.y + 8 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 12, start.y - 12, { steps: 4 });
  await page.mouse.move(destination.x, destination.y, { steps: 16 });
  await page.mouse.move(destination.x, destination.y + 1);
  await page.mouse.up();
  const reordered = [originalBeats[2], originalBeats[1], originalBeats[0]];
  await expectBeats(reordered);
  console.log('✓ Arrow buttons and a real mouse drag reorder the three original scene steps.');

  await editor.getByRole('button', { name: 'Вставить шаг после 1', exact: true }).click();
  await expectBeats([reordered[0], '', reordered[1], reordered[2]]);
  const inserted = editor.getByLabel('Шаг 2', { exact: true });
  assert.ok(await inserted.evaluate(input => input === document.activeElement), 'The inserted middle step receives focus');
  const middle = 'Мара спрашивает, кто ещё знает о письме.';
  await inserted.fill(middle);
  await inserted.press('End');
  await inserted.press('Enter');
  await expectBeats([reordered[0], middle, '', reordered[1], reordered[2]]);
  const entered = editor.getByLabel('Шаг 3', { exact: true });
  assert.ok(await entered.evaluate(input => input === document.activeElement), 'Enter focuses a new step immediately after the current one');
  const reply = 'Джори называет свидетеля.';
  const replySecondLine = 'Мара записывает его имя на обороте конверта.';
  await entered.fill(reply);
  await entered.press('End');
  await entered.press('Shift+Enter');
  await page.keyboard.insertText(replySecondLine);
  const multiline = `${reply}\n${replySecondLine}`;
  assert.equal(await entered.inputValue(), multiline, 'Shift+Enter inserts a newline inside the same step');
  const movedId = await entered.evaluate(input => input.closest('.scene-beats-editor__row')?.getAttribute('data-beat-id'));
  assert.ok(movedId, 'Step has a stable editing identity');
  const selection = await entered.evaluate(input => ({ start: (input as HTMLTextAreaElement).selectionStart, end: (input as HTMLTextAreaElement).selectionEnd }));
  await entered.press('Alt+ArrowDown');
  const savedBeats = [reordered[0], middle, reordered[1], multiline, reordered[2]];
  await expectBeats(savedBeats);
  const moved = editor.locator(`[data-beat-id="${movedId}"] textarea`);
  assert.ok(await moved.evaluate(input => input === document.activeElement), 'Keyboard movement keeps focus in the same step');
  assert.deepEqual(await moved.evaluate(input => ({ start: (input as HTMLTextAreaElement).selectionStart, end: (input as HTMLTextAreaElement).selectionEnd })), selection, 'Keyboard movement preserves the selection');
  console.log('✓ Middle insertion, Enter, Shift+Enter and Alt+ArrowDown preserve text and editing focus.');

  assert.deepEqual((await api(`/scenes/${sceneId}`)).card, before.card, 'Step edits stay local until the plan is saved');
  assertManuscriptsUnchanged();
  await pane.getByRole('button', { name: /^Сохранить план сцены/ }).click();
  await pane.getByRole('button', { name: /^Сохранить план сцены/ }).waitFor({ state: 'hidden' });
  const expectedCard = { ...before.card, beats: savedBeats };
  const saved = await api(`/scenes/${sceneId}`);
  assert.deepEqual(saved.card, expectedCard, 'Saving changes only the ordered beats field');
  assert.deepEqual(saved.prose, before.prose, 'Saving scene steps does not rewrite prose or its metadata');
  assertManuscriptsUnchanged();
  await page.reload();
  await editor.waitFor();
  await expectBeats(savedBeats);
  assert.deepEqual((await api(`/scenes/${sceneId}`)).card, expectedCard, 'Order and exact step text survive reload');
  console.log('✓ Save and reload preserve the exact step order/text, all other card fields and every manuscript file.');

  await editor.getByRole('button', { name: 'Переместить шаг 1 вниз', exact: true }).click();
  await editor.getByRole('button', { name: 'Вставить шаг после 2', exact: true }).click();
  await editor.getByLabel('Шаг 3', { exact: true }).fill('Несохранённая пробная вставка.');
  await pane.getByRole('button', { name: 'Отклонить', exact: true }).click();
  await expectBeats(savedBeats);
  await pane.getByRole('button', { name: /^Сохранить план сцены/ }).waitFor({ state: 'hidden' });
  assert.deepEqual((await api(`/scenes/${sceneId}`)).card, expectedCard, 'Discard restores the saved ordered list');
  console.log('✓ Discarding an unsaved reorder and insertion restores the saved scene steps.');

  await page.setViewportSize({ width: 1024, height: 768 });
  await editor.scrollIntoViewIfNeeded();
  const bounds = await pane.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 1024, 'Scene plan fits the laptop viewport');
  assert.ok(await editor.evaluate(element => element.scrollWidth <= element.clientWidth + 1), 'Scene-step controls have no horizontal overflow');
  assert.ok(await editor.locator('.scene-beats-editor__row').evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth + 1)), 'Every step row fits its available width');
  await editor.getByRole('button', { name: 'Вставить шаг после 1', exact: true }).click();
  await editor.getByLabel('Шаг 2', { exact: true }).fill('Вставка на узком экране.');
  await editor.getByRole('button', { name: 'Переместить шаг 2 вниз', exact: true }).click();
  await pane.getByRole('button', { name: 'Отклонить', exact: true }).click();
  await expectBeats(savedBeats);
  assertManuscriptsUnchanged();
  console.log('✓ Insertion and movement controls remain usable at 1024 px without horizontal overflow.');

  await page.setViewportSize({ width: 1440, height: 1000 });
  await editor.scrollIntoViewIfNeeded();
  // Keep the field heading above the first row in the review screenshot.
  await pane.evaluate(element => {
    const steps = element.querySelector('.scene-beats-editor');
    if (steps) element.scrollTop += steps.getBoundingClientRect().top - element.getBoundingClientRect().top - 50;
  });
  const dismissToasts = page.locator('.toast').getByRole('button', { name: 'Скрыть', exact: true });
  while (await dismissToasts.count()) await dismissToasts.first().click();
  await page.screenshot({ path: path.join(screenshots, 'scene-beats.png'), fullPage: true, animations: 'disabled' });
  assert.deepEqual(errors, [], 'Browser errors');
  console.log('Scene-step editing acceptance passed; browser page errors: 0.');
} finally {
  await browser?.close();
  server.close();
  await new Promise(resolve => setTimeout(resolve, 50));
  fs.rmSync(temp, { recursive: true, force: true });
}
