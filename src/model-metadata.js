import { requestJson, normalizeModelIds, isPublicModelCatalog } from './opencode-api.js';

const protocols = new Map([
  ['chat-completions', 'openai-completions'], ['responses', 'openai-responses'],
  ['messages', 'anthropic-messages'], ['generate-content', 'google-generative-ai'],
]);
const levels = ['minimal','low','medium','high','xhigh','max'];
const positive = n => Number.isSafeInteger(n) && n > 0 && n <= 100000000;
const price = n => Number.isFinite(n) && n >= 0 && n <= 100000 ? n : undefined;

// Both network rows and disk snapshots cross this boundary. Never import
// arbitrary endpoints, headers, credentials or provider options from either.
export function clean(row = {}) {
  const out = {};
  if (typeof row?.name === 'string' && /^[^\x00-\x1f]{1,160}$/.test(row.name)) out.name = row.name;
  if (positive(row?.contextWindow)) out.contextWindow = row.contextWindow;
  if (positive(row?.maxTokens)) out.maxTokens = row.maxTokens;
  if (typeof row?.reasoning === 'boolean') out.reasoning = row.reasoning;
  if (Array.isArray(row?.input) && row.input.includes('text')) out.input = row.input.includes('image') ? ['text','image'] : ['text'];
  if (Array.isArray(row?.effort)) {
    const supported = levels.filter(level => row.effort.includes(level));
    if (supported.length) out.effort = supported;
  }
  if (protocols.has(row?.protocol)) out.protocol = row.protocol;
  for (const k of ['input','output','cacheRead','cacheWrite']) {
    if (price(row?.cost?.[k]) !== undefined) (out.cost ??= {})[k] = row.cost[k];
  }
  return out;
}

function metadata(row) {
  const inputs = row?.modalities?.input;
  const reason = row?.capabilities?.reasoning;
  const costs = row?.cost;
  return clean({
    name: row?.name, contextWindow: row?.limit?.context, maxTokens: row?.limit?.output,
    reasoning: reason?.supported ?? row?.reasoning,
    effort: reason?.effort ?? (Array.isArray(row?.reasoning_options) ? row.reasoning_options.find(x => x?.type === 'effort')?.values : undefined),
    input: Array.isArray(inputs) ? inputs.map(x => typeof x === 'string' && x.startsWith('image/') ? 'image' : x) : undefined,
    protocol: row?.recommended_api,
    cost: { input: costs?.text?.input?.price ?? costs?.input, output: costs?.text?.output?.price ?? costs?.output,
      cacheRead: costs?.text?.input?.cache?.read ?? costs?.cache_read, cacheWrite: costs?.text?.input?.cache?.write ?? costs?.cache_write },
  });
}

export function overlay(lower, upper) {
  return { ...lower, ...upper, cost: { ...lower?.cost, ...upper?.cost } };
}

async function secondary({ fetchImpl = fetch, signal, timeoutMs = 20000 }) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetchImpl('https://models.dev/api.json', {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: 'error', credentials: 'omit', headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error('Catalog unavailable');
  return Object.values((await response.json())?.['opencode-go']?.models ?? {});
}

export async function fetchCatalog(options = {}) {
  let rows, ids, failure;
  try {
    const payload = await requestJson('models', options);
    rows = Array.isArray(payload?.data) ? payload.data.filter(row => !row?.type || row.type === 'chat') : [];
    ids = normalizeModelIds({ data: rows });
  } catch (error) {
    if (!isPublicModelCatalog(options.baseUrl) || options.signal?.aborted) throw error;
    failure = error;
  }
  const primary = new Map((rows ?? []).map(r => [r?.id, metadata(r)]));
  const incomplete = id => {
    const m = primary.get(id);
    return !m?.contextWindow || !m.maxTokens || !m.input || m.reasoning === undefined || !m.name || !m.cost || (m.reasoning && !m.effort && !m.protocol);
  };
  const backup = new Map();
  if (isPublicModelCatalog(options.baseUrl) && (!ids || ids.some(incomplete))) {
    try {
      const data = await secondary(options);
      ids ??= normalizeModelIds({ data });
      for (const row of data) backup.set(row?.id, metadata(row));
    } catch {
      if (failure) throw failure;
      options.signal?.throwIfAborted();
    }
  }
  return { ids, source: failure ? 'models.dev' : 'opencode',
    metadata: Object.fromEntries(ids.map(id => [id, overlay(backup.get(id), primary.get(id))])) };
}

export function applyMetadata(base, raw, baseline) {
  const { protocol, effort, cost, ...fields } = clean(raw);
  const api = protocols.get(protocol);
  const route = api && baseline.find(m => m.api === api);
  const model = { ...base, ...fields, cost: { ...base.cost, ...cost } };
  if (route && base.api !== api && base.type === 'chat') {
    model.api = api;
    model.baseUrl = route.baseUrl;
    delete model.compat;
    delete model.thinkingLevelMap;
  }
  if (!model.reasoning) delete model.thinkingLevelMap;
  else if (effort) {
    model.thinkingLevelMap = Object.fromEntries(['off', ...levels].map(k => [k, effort.includes(k) ? k : null]));
  }
  model.maxTokens = Math.min(model.maxTokens, model.contextWindow);
  return model;
}
