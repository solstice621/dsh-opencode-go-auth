import { applyMetadata } from './model-metadata.js';

const PROTOCOL_ORDER = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'];

// https://opencode.ai/v2/docs/console/go/ and Google's Argon model card.
// Keep newer SDK metadata when available; this fills the older SDK's gap.
export function supplementGoModels(models) {
  if (models.some(model => model.id === 'gemini-4-argon')) return models;
  return [...models, {
    id: 'gemini-4-argon', name: 'Gemini 4 Argon', api: 'google-generative-ai', provider: 'opencode-go',
    baseUrl: 'https://opencode.ai/inference/go/google/v1beta', type: 'chat',
    input: ['text', 'image'], reasoning: true,
    thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: null, max: null },
    contextWindow: 1048576, maxTokens: 65536,
    // Subscription inference; Harness does not report pi-ai's price metadata.
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }];
}

/** The Go route for a protocol, taken from the bundled Go catalog itself. */
function routeFor(baseline, api) {
  return baseline.find(model => model.api === api)?.baseUrl;
}

/** Prefer a chat/completions template: most Go models are served on that route. */
function templateFor(baseline) {
  for (const api of PROTOCOL_ORDER) {
    const found = baseline.find(model => model.api === api);
    if (found) return found;
  }
  return baseline[0];
}

function conservative(baseline, id, provider) {
  const model = {
    ...structuredClone(templateFor(baseline)),
    id,
    name: id,
    contextWindow: 16384,
    maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
  };
  // Do not infer reasoning controls or protocol quirks from a different model.
  delete model.thinkingLevelMap;
  delete model.compat;
  if (provider) model.provider = provider;
  return model;
}

function borrowed(baseline, entry, provider) {
  const baseUrl = routeFor(baseline, entry.api);
  // Without a Go route for that protocol the entry cannot be called correctly.
  if (!baseUrl) return undefined;
  const model = { ...structuredClone(entry), baseUrl };
  if (provider) model.provider = provider;
  return model;
}

export function mergeOpencodeModels(baseline, discoveredIds, { provider, fallbackCatalog = [], metadata = {} } = {}) {
  if (!Array.isArray(discoveredIds) || !discoveredIds.length) return baseline;
  if (!baseline.length) return baseline;
  const known = new Map(baseline.map(model => [model.id, model]));
  const fallback = new Map(fallbackCatalog.map(model => [model.id, model]));
  const models = [];
  for (const id of discoveredIds) {
    const existing = known.get(id);

    const sibling = fallback.get(id);
    const adopted = sibling ? borrowed(baseline, sibling, provider) : undefined;
    // Fast variants share their family's wire format (including reasoning replay).
    const family = id.endsWith('-fast') && known.get(id.slice(0, -5));
    const base = existing ?? adopted ?? (family ? { ...structuredClone(family), id, name: id } : conservative(baseline, id, provider));
    models.push(Object.hasOwn(metadata, id) ? applyMetadata(base, metadata[id], baseline) : base);
  }
  const remote = new Set(discoveredIds);
  // Keep previously working models so an existing selection never disappears.
  return [...models, ...baseline.filter(model => !remote.has(model.id))];
}

/** Tag every model with this plugin's provider id so the picker groups them. */
export function tagModels(models, provider) {
  return models.map(model => ({ ...model, provider }));
}
