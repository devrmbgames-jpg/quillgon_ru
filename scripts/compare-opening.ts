/**
 * Run the real Quillgon writer request through named Codex models with identical context.
 * Usage: node --import tsx scripts/compare-opening.ts BOOK SCENE OUTPUT_DIR MODEL_A MODEL_B
 * Saves an isolated experiment; never writes accepted scene prose, facts or book settings.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { countWords, GraphStore, writerContext } from '@quillgon/core';
import { CodexBackend, ModelAdapter, ModelSuite, parseWriterText, type Backend, type RawRequest } from '@quillgon/agents';

const [bookDir, sceneId, outputDir, ...models] = process.argv.slice(2);
if (!bookDir || !sceneId || !outputDir || models.length < 2 || new Set(models).size !== models.length) {
  throw new Error('Usage: node --import tsx scripts/compare-opening.ts BOOK SCENE NEW_OUTPUT_DIR MODEL_A MODEL_B [MODEL_C]');
}
const directory = path.resolve(outputDir);
if (fs.existsSync(directory)) throw new Error(`The output directory already exists: ${directory}. Use a fresh directory to preserve previous runs.`);
const store = GraphStore.open(path.resolve(bookDir), { memoryIndex: true });
try {
  const context = writerContext(store.project, sceneId, null, { variant: 0 });
  let captured: RawRequest | undefined;
  const capture: Backend = {
    provider: 'codex',
    async call(request) {
      captured = { ...request, onText: undefined };
      return { text: 'Request captured for an isolated comparison.', inputTokens: 0, outputTokens: 0, model: request.config.model };
    },
  };
  const adapter = new ModelAdapter({ codex: capture }, () => store.book, undefined, { projectDir: store.dir });
  const suite = new ModelSuite(adapter, { projectDir: store.dir, book: () => store.book, intent: () => store.project.intent, project: () => store.project });
  await suite.write(context);
  if (!captured || captured.config.provider !== 'codex') throw new Error('This comparison uses an existing Codex subscription configuration. No API billing fallback is allowed.');
  const request = captured;
  const common = { system: request.system, messages: request.messages, schemaName: request.schemaName, maxTokens: request.maxTokens };
  const promptHash = createHash('sha256').update(JSON.stringify(common)).digest('hex');
  fs.mkdirSync(directory, { recursive: true });
  const json = (file: string, value: unknown) => fs.writeFileSync(path.join(directory, file), JSON.stringify(value, null, 2) + '\n');
  json('request.json', common);
  json('context.json', context);
  const manifest = {
    scene: sceneId, created: new Date().toISOString(), status: 'running', provider: 'codex',
    effort: request.config.effort ?? null, target_words: context.target_words, prompt_sha256: promptHash,
    design: 'One raw writer response per model; identical system/user context and effort; no literary editing or canon extraction.',
    results: models.map((model, index) => ({
      label: String.fromCharCode(65 + index), requested_model: model, status: 'pending',
      backend_model_label: null as string | null, actual_model: null, model_identity_source: 'client configuration (Codex SDK does not expose a server model id)', words: 0, elapsed_ms: 0,
      input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, error: null as string | null,
    })),
  };
  json('manifest.json', manifest);
  const backend = new CodexBackend();
  // Independent calls, frozen input. Each response is saved as soon as it arrives.
  await Promise.all(manifest.results.map(async result => {
    const started = Date.now();
    result.status = 'running';
    json('manifest.json', manifest);
    try {
      const response = await backend.call({ ...request, config: { ...request.config, model: result.requested_model } });
      const output = parseWriterText(response.text);
      if (!output.prose.trim()) throw new Error('The model returned no prose.');
      fs.writeFileSync(path.join(directory, `${result.label}.md`), output.prose + '\n');
      json(`${result.label}.response.json`, { ...response, needs_decision: output.needs_decision });
      result.backend_model_label = response.model;
      result.words = countWords(output.prose);
      result.input_tokens = response.inputTokens;
      result.output_tokens = response.outputTokens;
      result.cache_read_tokens = response.cacheReadTokens ?? 0;
      result.status = 'complete';
      console.log(`${result.label}: saved ${result.words} words`);
    } catch (error) {
      result.status = 'failed';
      result.error = error instanceof Error ? error.message : String(error);
      console.error(`${result.label}: ${result.error}`);
    } finally {
      result.elapsed_ms = Date.now() - started;
      json('manifest.json', manifest);
    }
  }));
  manifest.status = manifest.results.every(r => r.status === 'complete') ? 'complete' : 'incomplete';
  json('manifest.json', manifest);
  if (manifest.status !== 'complete') process.exitCode = 1;
} finally {
  store.close();
}
