import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchCatalog } from '../src/model-metadata.js';
import { mergeOpencodeModels } from '../src/model-catalog.js';
import { ModelSync } from '../src/model-sync.js';

const id = 'deepseek-v4.1-flash-fast';
const baseline = [{ id: 'deepseek-v4.1-flash', type: 'chat', api: 'openai-completions',
  baseUrl: 'https://opencode.ai/inference/go/openai/v1', compat: { thinkingFormat: 'deepseek' } }];
const row = { id, name: 'Fast', type: 'chat', limit: { context: 1000000, output: 384000 },
  capabilities: { reasoning: { supported: true, effort: ['low', 'high', 'max'] } },
  modalities: { input: ['text', 'image/png'] }, recommended_api: 'chat-completions',
  cost: { text: { input: { price: 0.3 }, output: { price: 1.2 } } } };

test('Fast uses live limits and native reasoning transport, including after offline restart', async () => {
  let cached;
  const store = { read: async () => cached, write: async value => { cached = value; } };
  const options = { publicCatalog: true, source: {}, baseline, store, schedule: () => undefined };
  const live = new ModelSync({ ...options, fetchIds: () => fetchCatalog({ fetchImpl: async url => {
    assert.equal(url.hostname, 'opencode.ai');
    return Response.json({ data: [row, { id: 'vector', type: 'embedding' }] });
  } }) });
  await live.refresh();
  assert.deepEqual(live.discovered, [id]);
  const model = live.models[0];
  assert.equal(model.contextWindow, 1000000);
  assert.equal(model.maxTokens, 384000);
  assert.equal(model.compat.thinkingFormat, 'deepseek');
  assert.equal(model.thinkingLevelMap.max, 'max');
  assert.deepEqual(model.input, ['text', 'image']);
  const offline = new ModelSync({ ...options, fetchIds: async () => { throw Error('offline'); } });
  await offline.start();
  assert.deepEqual(offline.models[0], model);
  live.dispose();
  offline.dispose();
});

test('public fallback fills missing limits without forwarding credentials or accepting routes', async () => {
  const catalog = await fetchCatalog({ apiKey: 'fixture', fetchImpl: async (url, options) => {
    assert.equal(options.headers.authorization, undefined);
    if (String(url).includes('models.dev')) return Response.json({ 'opencode-go': { models: { [id]: row } } });
    return Response.json({ data: [{ id, limit: { context: 500000, output: -1 }, baseUrl: 'https://invalid.example' }] });
  } });
  const [model] = mergeOpencodeModels(baseline, catalog.ids, catalog);
  assert.equal(model.contextWindow, 500000);
  assert.equal(model.maxTokens, 384000);
  assert.equal(model.baseUrl, baseline[0].baseUrl);
});
