/**
 * Real installed Codex app-server + an explicitly local Responses fixture.
 * Both normal and Goal scenarios exercise app-server; production normal mode
 * now uses SDK/exec and requires a separate native integration scenario.
 * Current verification status: BLOCKED, not PASS. The isolated run stopped with
 * a read-only filesystem error before the first fixture model request.
 * Run: node --import tsx scripts/e2e-codex-native.ts
 * No paid model calls, no account replacement, and no mocked app-server JSONL.
 * Requires a loopback-only network namespace: Codex may otherwise attempt
 * auxiliary vendor requests at startup, independently of the model endpoint.
 * SSE shapes follow OpenAI's rust-v0.179.0 core/tests/common/responses.rs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codexEnv } from '../packages/agents/src/adapter/codex.js';
import { CodexAppServerTransport, runCodexAppServerWithTransport } from '../packages/agents/src/adapter/codex-app-server.js';
import type { BackendActivity } from '../packages/agents/src/adapter/types.js';

type Wire = Record<string, any>;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const systemSentinel = 'QUILLGON_NATIVE_FIXTURE_SYSTEM_56c1';
const userSentinel = 'QUILLGON_NATIVE_FIXTURE_USER_a209';
const prose = 'The traveler reached the gate. The gate, which had heard better excuses, remained closed.';
const fixtureKey = 'local-fixture-only';

assert.ok(Object.values(os.networkInterfaces()).flat().every(address => !address || address.internal),
  'Run this fixture in a loopback-only network namespace. The native CLI must have no external network interface.');

const target = ({ 'linux-x64': 'x86_64-unknown-linux-musl', 'linux-arm64': 'aarch64-unknown-linux-musl',
  'darwin-x64': 'x86_64-apple-darwin', 'darwin-arm64': 'aarch64-apple-darwin',
  'win32-x64': 'x86_64-pc-windows-msvc', 'win32-arm64': 'aarch64-pc-windows-msvc' } as Record<string, string>)[`${process.platform}-${process.arch}`];
assert.ok(target, 'Native Codex fixture platform is supported');
// Resolve from the SDK's real pnpm location; its public export is ESM-only.
const sdkRoot = await fs.realpath(path.join(root, 'packages/agents/node_modules/@openai/codex-sdk'));
const cliPackage = createRequire(path.join(sdkRoot, 'package.json')).resolve('@openai/codex/package.json');
const nativePackage = createRequire(cliPackage).resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`);
const binary = path.join(path.dirname(nativePackage), 'vendor', target, 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
await fs.access(binary);

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'quillgon-native-protocol-'));
const workdir = path.join(temp, 'empty-project');
await fs.mkdir(workdir);
type Scenario = 'normal' | 'goal';
let scenario: Scenario = 'normal';
const requestsByScenario: Record<Scenario, Wire[]> = { normal: [], goal: [] };
const unexpected: string[] = [];
const activities: BackendActivity[] = [];
const output: string[] = [];
const delayed = new Set<ReturnType<typeof setTimeout>>();
const abort = new AbortController();
const deadline = setTimeout(() => abort.abort(), 90_000); // Fixture deadline only.
const previousBinary = process.env.QUILLGON_CODEX_PATH;

const event = (response: ServerResponse, payload: Wire) => response.write(`data: ${JSON.stringify(payload)}\n\n`);
const completed = (response: ServerResponse, sequence: number) => {
  event(response, { type: 'response.completed', response: { id: `fixture-response-${sequence}`,
    usage: { input_tokens: 100 + sequence, input_tokens_details: { cached_tokens: sequence > 1 ? 20 : 0 },
      output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 110 + sequence } } });
  response.end();
};
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    if (request.method !== 'POST' || url.pathname !== '/v1/responses') {
      unexpected.push(`${request.method} ${url.pathname}`);
      response.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Local fixture supports only Responses.' } }));
      return;
    }
    // Never print or retain an unexpected authorization value.
    if (request.headers.authorization !== `Bearer ${fixtureKey}`) {
      unexpected.push('Unexpected fixture authorization');
      response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Expected the local fixture key.' } }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const requests = requestsByScenario[scenario];
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    const sequence = requests.length;
    if (sequence > (scenario === 'goal' ? 3 : 1)) {
      unexpected.push(`Unexpected extra model request in ${scenario}`);
      response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Fixture already completed the goal.' } }));
      abort.abort();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    event(response, { type: 'response.created', response: { id: `fixture-response-${sequence}` } });
    if (scenario === 'goal' && sequence < 3) {
      event(response, { type: 'response.output_item.done', item: { type: 'function_call',
        call_id: `goal-call-${sequence}`, namespace: 'goals', name: sequence === 1 ? 'get_goal' : 'update_goal',
        arguments: sequence === 1 ? '{}' : '{"status":"complete"}' } });
      completed(response, sequence);
    } else {
      event(response, { type: 'response.output_item.added', item: { type: 'message', role: 'assistant',
        id: 'fixture-prose', phase: 'final_answer', content: [] } });
      event(response, { type: 'response.output_text.delta', item_id: 'fixture-prose', delta: prose.slice(0, 27) });
      // Exercise a real thread/read probe while the native final turn is still active.
      const timer = setTimeout(() => {
        delayed.delete(timer);
        if (response.destroyed) return;
        event(response, { type: 'response.output_text.delta', item_id: 'fixture-prose', delta: prose.slice(27) });
        event(response, { type: 'response.output_item.done', item: { type: 'message', role: 'assistant',
          id: 'fixture-prose', phase: 'final_answer', content: [{ type: 'output_text', text: prose }] } });
        completed(response, sequence);
      }, 6_000);
      delayed.add(timer);
      response.on('close', () => { clearTimeout(timer); delayed.delete(timer); });
    }
  } catch (error) {
    unexpected.push(error instanceof Error ? error.message : String(error));
    response.destroy();
    abort.abort();
  }
});
server.on('upgrade', (_request, socket) => { unexpected.push('Unexpected WebSocket upgrade'); socket.destroy(); abort.abort(); });
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const baseUrl = `http://127.0.0.1:${address.port}/v1`;
const fixtureProvider = 'quillgon_native_fixture';
// Matches OpenAI's own app-server-test-client/src/plugin_analytics_smoke.rs:
// an explicitly named custom provider, never an override of the built-in OpenAI.
const overrides = [
  '-c', `model_providers.${fixtureProvider}.name="Quillgon Native Fixture"`,
  '-c', `model_providers.${fixtureProvider}.base_url=${JSON.stringify(baseUrl)}`,
  '-c', `model_providers.${fixtureProvider}.wire_api="responses"`,
  '-c', `model_providers.${fixtureProvider}.requires_openai_auth=false`,
  '-c', `model_providers.${fixtureProvider}.supports_websockets=false`,
  '-c', `model_providers.${fixtureProvider}.env_key="QUILLGON_NATIVE_FIXTURE_KEY"`,
  '-c', `sqlite_home=${JSON.stringify(path.join(temp, 'state'))}`,
  '-c', 'history.persistence="none"', '--log-dir', path.join(temp, 'logs'),
];
try {
  process.env.QUILLGON_CODEX_PATH = binary;
  const outcomes: Wire[] = [];
  for (const mode of ['normal', 'goal'] as const) {
    scenario = mode;
    activities.length = 0;
    output.length = 0;
    const native = new CodexAppServerTransport(workdir, { ...codexEnv(), QUILLGON_NATIVE_FIXTURE_KEY: fixtureKey }, mode === 'goal',
      { modelProvider: fixtureProvider, extraArgs: overrides });
    const result = await runCodexAppServerWithTransport({
      config: { provider: 'codex', model: 'gpt-5.4', effort: 'high' },
      system: `Write one public fixture scene. ${systemSentinel}`,
      messages: [{ role: 'user', content: `A traveler reaches a stubborn gate. ${userSentinel}` }],
      schemaName: 'writer.write', maxTokens: 32000,
      ...(mode === 'goal' ? { goal: { objective: 'Write the public fixture scene and verify the completed text.', tokenBudget: 64000 } } : {}),
      signal: abort.signal, onActivity: activity => activities.push(activity), onText: text => output.push(text),
    }, workdir, native);
    const requests = requestsByScenario[mode];
    assert.deepEqual(unexpected, [], 'Only local fixture Responses requests are expected');
    assert.equal(requests.length, mode === 'goal' ? 3 : 1, 'Only the requested model steps are made');
    const sent = JSON.stringify(requests[0]);
    assert.ok(sent.includes(systemSentinel), 'System context reached the real model HTTP request');
    assert.ok(sent.includes(userSentinel), 'User context reached the real model HTTP request');
    for (const request of requests) assert.equal(request.reasoning?.effort, 'high', 'Explicit effort remains high');
    if (mode === 'goal') assert.match(JSON.stringify(requests[0].tools), /get_goal/, 'Native Goal tools are directly available');
    assert.equal(result.text, prose, 'The adapter returned the actual final native message');
    assert.equal(output.join(''), prose, 'Native live deltas reconstruct the final prose exactly');
    if (mode === 'goal') {
      assert.ok(activities.some(activity => activity.type === 'goal' && activity.status === 'complete'), 'Native update_goal completed the goal');
      assert.ok(activities.some(activity => activity.status === 'tool_result' && activity.message?.includes('get_goal')), 'The real native Goal tool result reached the public console');
    }
    assert.ok(activities.some(activity => activity.type === 'heartbeat' && activity.status === 'responsive'), 'The real native process answered thread/read during generation');
    outcomes.push({ scenario: mode, modelRequests: requests.length, effort: 'high', goal: mode === 'goal' ? 'complete' : 'disabled', proseCharacters: result.text.length,
      publicToolEvents: activities.filter(activity => activity.status === 'tool_result').length,
      confirmedProbes: activities.filter(activity => activity.type === 'heartbeat' && activity.status === 'responsive').length });
  }
  console.log(JSON.stringify({ ok: true, transport: 'real Codex app-server + loopback HTTP/SSE fixture', outcomes }, null, 2));
} catch (error) {
  console.error(JSON.stringify({ ok: false, scenario, modelRequests: requestsByScenario[scenario].length, unexpected,
    activities: activities.filter(activity => activity.type === 'status' || activity.type === 'goal' || activity.type === 'heartbeat').map(activity => ({ type: activity.type, status: activity.status, message: activity.message })),
    error: error instanceof Error ? error.message : String(error) }, null, 2));
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  abort.abort();
  for (const timer of delayed) clearTimeout(timer);
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (previousBinary === undefined) delete process.env.QUILLGON_CODEX_PATH;
  else process.env.QUILLGON_CODEX_PATH = previousBinary;
  await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
