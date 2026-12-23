/**
 * Project-editing acceptance in a real browser, using a disposable public fixture.
 * Build the desktop UI, then run: node --import tsx scripts/e2e-project-editing.ts
 * No provider keys are used; screenshots contain only the sample book.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { chromePath } from './browser.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'quillgon-project-editing-'));
const projectDir = path.join(temp, 'book');
const screenshots = path.join(root, 'docs', 'screenshots');
process.env.QUILLGON_HOME = path.join(temp, 'settings');
process.env.QUILLGON_OFFLINE = '1';
fs.cpSync(path.join(root, 'fixtures', 'novella'), projectDir, {
  recursive: true, filter: source => !source.includes(`${path.sep}.engine`) && !source.includes(`${path.sep}.git`),
});
fs.mkdirSync(screenshots, { recursive: true });

const { GraphStore, ExtractOutput, activeFacts, applyExtraction, deriveExtraction, extractInput } = await import('@quillgon/core');
const initial = GraphStore.open(projectDir, { memoryIndex: true });
await initial.repo.init();
await initial.checkpoint('Public sample for project-editing acceptance');
const before = structuredClone(initial.project.structure);
initial.close();

const { NovelServer } = await import('@quillgon/server');
const server = new NovelServer({ staticDir: path.join(root, 'apps', 'desktop', 'dist') });
server.open(projectDir);
const base = `http://127.0.0.1:${await server.listen(0)}`;
let browser: Browser | undefined;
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

try {
  browser = await chromium.launch({ executablePath: chromePath() });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  await page.goto(`${base}/#/outline`);
  await page.getByRole('heading', { name: 'Рукопись', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Редактировать описание главы «The Calm Night»', exact: true }).click();
  const title = 'Возвращение в гавань';
  const summary = 'Мара возвращается домой и замечает, что рассказ о гибели отца не сходится с записью в журнале.\n\nЗадача главы — познакомить с городом, восстановить отношения с Джори и поставить главный вопрос расследования.\n\nВ финале Мара решает проверить журнал приливов.';
  await page.getByLabel('Название главы', { exact: true }).fill(title);
  await page.getByLabel('Описание главы', { exact: true }).fill(summary);
  await page.screenshot({ path: path.join(screenshots, 'chapter-description.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('button', { name: 'Сохранить главу', exact: true }).click();
  await page.getByRole('dialog', { name: 'Редактировать главу' }).waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  const expected = structuredClone(before);
  expected.acts[0].chapters[0].title = title;
  expected.acts[0].chapters[0].summary = summary;
  assert.deepEqual((await api('/project')).structure, expected, 'Only the requested chapter heading changed');
  await page.reload();
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  console.log('✓ Chapter description saves and survives reload, preserving all scene lists and metadata.');

  await page.goto(`${base}/#/build/cards`);
  await page.getByRole('button', { name: `Редактировать описание главы «${title}»`, exact: true }).click();
  assert.equal(await page.getByLabel('Описание главы', { exact: true }).inputValue(), summary);
  await page.getByRole('button', { name: 'Отмена', exact: true }).click();
  await page.getByRole('dialog', { name: 'Редактировать главу' }).waitFor({ state: 'hidden' });
  console.log('✓ The saved chapter can also be edited from scene planning.');

  await page.goto(`${base}/#/outline`);
  await page.getByRole('button', { name: `Редактировать описание главы «${title}»`, exact: true }).click();
  await page.getByLabel('Описание главы', { exact: true }).fill('Несохранённая авторская правка.');
  await api('/chapters/ch-1', 'PUT', {
    title, summary: 'Описание, обновлённое в другом окне.', expected: { title, summary },
  });
  await page.getByRole('button', { name: 'Сохранить главу', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: /изменилось после открытия/ }).waitFor();
  assert.equal(await page.getByLabel('Описание главы', { exact: true }).inputValue(), 'Несохранённая авторская правка.');
  assert.equal((await api('/project')).structure.acts[0].chapters[0].summary, 'Описание, обновлённое в другом окне.');
  await page.getByRole('button', { name: 'Отмена', exact: true }).click();
  await page.getByRole('button', { name: 'Отклонить правки', exact: true }).click();
  await page.getByRole('dialog', { name: 'Редактировать главу' }).waitFor({ state: 'hidden' });
  console.log('✓ A concurrent description edit is not overwritten; local text remains available.');

  // The actual offline agent supports an exact replacement. This checks the same
  // two-phase propose/apply path as a live model without spending provider credits.
  const assistantSummary = 'Мара возвращается в гавань и впервые замечает расхождение в журнале приливов.';
  await page.goto(`${base}/#/project-edit/${encodeURIComponent('chapter:ch-1')}`);
  await page.getByRole('heading', { name: 'Помощник проекта', exact: true }).waitFor();
  await page.getByLabel('Ваше поручение', { exact: true }).fill(`Замени «Описание, обновлённое в другом окне.» на «${assistantSummary}»`);
  await page.getByRole('button', { name: 'Подготовить изменения', exact: true }).click();
  await page.getByRole('heading', { name: 'Подготовленные изменения', exact: true }).waitFor();
  assert.equal((await api('/project')).structure.acts[0].chapters[0].summary, 'Описание, обновлённое в другом окне.', 'Preview does not write the book');
  const previewId = (await api('/project-edit')).id;
  await page.reload();
  await page.getByRole('heading', { name: 'Подготовленные изменения', exact: true }).waitFor();
  assert.equal((await api('/project-edit')).id, previewId, 'Preview survives navigation/reload');
  await page.screenshot({ path: path.join(screenshots, 'project-assistant.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('button', { name: 'Применить изменения', exact: true }).click();
  await page.getByRole('heading', { name: 'Подготовленные изменения', exact: true }).waitFor({ state: 'hidden' });
  assert.equal((await api('/project')).structure.acts[0].chapters[0].summary, assistantSummary);
  assert.equal(await api('/project-edit'), null);
  console.log('✓ Project assistant prepares a concrete diff, persists it across reload, and applies the requested change.');

  // Seed a fact attributed to an earlier draft, then let the author replace the
  // prose through the real editor. Only model extraction is scripted here.
  const store = server.engine!.store;
  const sceneId = 's12';
  const oldFact = { id: 'mara-burns-letter', statement: 'Мара собирается сжечь письмо.' };
  const newFact = { id: 'mara-keeps-letter', statement: 'Мара решает сохранить письмо и показать его Джори.' };
  store.saveProse(sceneId, oldFact.statement, 'generated');
  applyExtraction(store, deriveExtraction(store, extractInput(store, sceneId), ExtractOutput.parse({
    facts: [{ subject: 'mara', predicate: 'knows', object: oldFact.id }],
    states: [{ character: 'mara', learns: [oldFact.id] }],
    new_facts: [oldFact], reader_reveals: [{ fact: oldFact.id, evidence: oldFact.statement }],
  })), { adoptCard: true });
  await store.commit('Seed old draft evidence for browser acceptance');
  const newProse = `${newFact.statement}\n\nПисьмо она убрала в карман. Бумаге, в отличие от людей, иногда полезно переждать разговор в тишине.`;
  let extractedProse = '';
  server.engine!.agents.extract = async input => {
    extractedProse = input.prose;
    return ExtractOutput.parse({
      facts: [{ subject: 'mara', predicate: 'mentions', object: newFact.id }],
      states: [{ character: 'mara', learns: [newFact.id] }],
      new_facts: [newFact], reader_reveals: [{ fact: newFact.id, evidence: newFact.statement }],
    });
  };
  await page.goto(`${base}/#/scene/${sceneId}`);
  const prose = page.getByLabel('Scene text', { exact: true });
  await prose.waitFor();
  await prose.fill(newProse);
  // Click immediately: the command must flush pending autosave before reading.
  await page.getByRole('button', { name: 'Обновить факты и связи', exact: true }).first().click();
  await page.getByText('Факты и связи обновлены по тексту', { exact: true }).waitFor();
  assert.equal(extractedProse, newProse, 'Refresh reads the current editor draft');
  const scene = await api(`/scenes/${sceneId}`);
  assert.equal(scene.prose.body, newProse, 'Refresh never rewrites the manuscript');
  assert.ok(store.project.factGlossary.facts.find(f => f.id === oldFact.id)?.draft_source?.retired, 'Absent draft fact is withdrawn');
  assert.ok(activeFacts(store.project).some(f => f.id === newFact.id), 'New fact is active');
  assert.ok(!activeFacts(store.project).some(f => f.id === oldFact.id), 'Old draft fact no longer feeds writing context');
  assert.ok(scene.card.reveals.includes(newFact.id));
  assert.ok(!scene.card.reveals.includes(oldFact.id));
  assert.equal(scene.sync.state, 'in_sync');
  await page.locator('.scene-refresh-result summary').click();
  const dismissToasts = page.locator('.toast').getByRole('button', { name: 'Скрыть', exact: true });
  while (await dismissToasts.count()) await dismissToasts.first().click();
  await page.screenshot({ path: path.join(screenshots, 'scene-refresh.png'), fullPage: true, animations: 'disabled' });
  console.log('✓ One-click refresh flushes the author’s latest prose, replaces factual links and withdraws the obsolete draft fact.');

  // Keep the new controls usable on a narrower laptop, including the wide modal.
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(`${base}/#/outline`);
  await page.getByRole('button', { name: `Редактировать описание главы «${title}»`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Редактировать главу' });
  await dialog.waitFor();
  const bounds = await dialog.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 1024, 'Chapter dialog fits laptop width');
  await page.getByLabel('Описание главы', { exact: true }).fill('');
  await page.getByRole('button', { name: 'Сохранить главу', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await api('/project')).structure.acts[0].chapters[0].summary, '', 'A description can be cleared on a laptop');
  await page.goto(`${base}/#/project-edit/${encodeURIComponent('chapter:ch-1')}`);
  await page.getByLabel('Ваше поручение', { exact: true }).waitFor();
  assert.ok(await page.locator('.project-command-form').evaluate(element => element.scrollWidth <= element.clientWidth), 'Assistant form has no horizontal overflow');
  await page.goto(`${base}/#/scene/${sceneId}`);
  await page.getByLabel('Scene text', { exact: true }).waitFor();
  const refresh = page.locator('.prose-toolbar').getByRole('button', { name: 'Обновить факты и связи', exact: true });
  await refresh.waitFor();
  assert.ok(await page.locator('.prose-toolbar').evaluate(element => element.scrollWidth <= element.clientWidth), 'Scene commands wrap to fit laptop width');
  console.log('✓ Chapter form, project assistant and scene commands remain accessible at 1024 px.');

  assert.deepEqual(errors, [], 'Browser errors');
  console.log('Project-editing UI acceptance passed.');
} finally {
  await browser?.close();
  server.close();
  // Give the server watcher its pending close callback before removing the fixture.
  await new Promise(resolve => setTimeout(resolve, 50));
  fs.rmSync(temp, { recursive: true, force: true });
}
