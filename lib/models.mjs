const group = (provider, entries) => entries.map(([model, name, vision = false]) => ({
  id: `${provider}:${model}`, provider, model, name, vision
}));

export const models = [
  ...group('nvidia', [
    ['nvidia/nemotron-3.5-lightning-30b-a3b', 'Nemotron 3.5 Lightning 30B — Fast'],
    ['nvidia/nemotron-3.5-bolt-e4b', 'Nemotron 3.5 Bolt E4B — Quick'],
    ['nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'Nemotron 3 Nano Omni 30B — Reasoning', true],
    ['nvidia/nemotron-3.5-super-vl-120b-a12b', 'Nemotron 3.5 Super VL 120B — Vision / Reasoning', true],
    ['nvidia/nemotron-3-ultra-550b-a55b', 'Nemotron 3 Ultra 550B'],
    ['stepfun-ai/step-5-preview', 'Step 5 Preview', true],
    ['thinkingmachines/inkling-2-small', 'Inkling 2 Small', true],
    ['poolside/laguna-xs-2.1', 'Laguna XS 2.1'],
    ['thinkingmachines/inkling-2-mini', 'Inkling 2 Mini', true],
    ['z-ai/glm-5.3-flash', 'GLM 5.3 Flash', true],
    ['moonshotai/kimi-k3.1-pro', 'Kimi K3.1 Pro'],
    ['minimaxai/minimax-m3.1-flash', 'MiniMax M3.1 Flash'],
  ]),
  ...group('openrouter', [['openrouter/free', 'Free Models Router', true]]),
  ...group('opencode', [
    ['deepseek-v4.1-flash-free', 'DeepSeek V4.1 Flash 1214'],
    ['mimo-v2.6-flash-free', 'MiMo V2.6 Flash'],
    ['nemotron-3.5-lightning-free', 'Nemotron 3.5 Lightning'],
    ['nemotron-3.5-super-vl-free', 'Nemotron 3.5 Super VL', true],
    ['big-pickle', 'Big Pickle'],
    ['muse-ember-1.1-free', 'Muse Ember 1.1'],
    ['tidepool-alpha-free', 'Tidepool Alpha'],
    ['iceman-free', 'Iceman'],
    ['flint-v1.1-free', 'Flint 1.1'],
    ['hy4-flash-free', 'Hy4 Flash'],
    ['subq-savant-1.4-free', 'SubQ Savant 1.4'],
  ]),
  ...[
    ['auto', 'Freebuff — Native model picker', false, 'Any available model'],
    ['deepseek-v4.1-flash-efficient', 'DeepSeek V4.1 Flash Efficient', true, 'Standard · promotional 1x'],
    ['beam-1.0', 'Beam 1.0', false, 'Standard'],
    ['nemotron-3.5-lightning', 'Nemotron 3.5 Lightning', false, 'Standard'],
    ['flint-1.1', 'Flint 1.1', false, 'Standard'],
    ['glyph-cluster', 'Glyph Cluster', false, 'Standard · preview'],
    ['solar-pro-4', 'Solar Pro 4', false, 'Standard · promotional'],
    ['solar-mini-4.5', 'Solar Mini 4.5', false, 'Standard · promotional'],
    ['deepseek-v4.1-flash-fast', 'DeepSeek V4.1 Flash Fast', true, 'Premium · 3x native usage'],
    ['deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', true, 'Premium · 2x native usage'],
    ['muse-spark-1.3', 'Muse Spark 1.3', false, 'Premium · 3x native usage'],
    ['gpt-6-luna', 'GPT-6 Luna', true, 'Powerful · 4x native usage'],
    ['muse-ember', 'Muse Ember', true, 'Powerful · 6x native usage'],
    ['claude-haiku-5.5-100k', 'Claude Haiku 5.5 · 100k context', true, 'Powerful · 6x native usage'],
    ['gpt-6.1-terra', 'GPT-6.1 Terra', true, 'Powerful · 30x native usage'],
  ].map(([model,name,vision,nativeTier])=>({id:`freebuff:${model}`,provider:'freebuff',model,name,vision,nativeTier,tools:true})),
];

let discovered = [];
let hordeModels = [];
let localModels = [];
let openCodeModels = null;
export function catalog() {
  const localEngine=localModels.map(model=>({...model,id:`opencode-local:${model.model}`,provider:'opencode',name:`${model.name.replace(' · Local','')} · OpenCode local`,localEngine:true,verifiedFree:true,contextWindow:8192,maxOutput:2048}));
  return [...models.filter(model=>model.provider !== 'opencode' || openCodeModels===null), ...(openCodeModels || []), ...localEngine, ...discovered, ...hordeModels, ...localModels];
}
export function updateLocalModels(values) { localModels=values; }

// Equivalent upstream model IDs are explicit. A disconnected provider must never
// cause a request to silently change to a different model.
const equivalents = {
  'nvidia:nvidia/nemotron-3.5-lightning-30b-a3b': ['openrouter:nvidia/nemotron-3.5-lightning:free','opencode:nemotron-3.5-lightning-free'],
  'nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b': ['openrouter:nvidia/nemotron-3.5-super-vl:free','opencode:nemotron-3.5-super-vl-free'],
  'nvidia:nvidia/nemotron-3-ultra-550b-a55b': ['openrouter:nvidia/nemotron-3-ultra-550b-a55b:free'],
  'nvidia:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning': ['openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free'],
  'nvidia:z-ai/glm-5.3-flash': ['openrouter:z-ai/glm-5.3-flash:free'],
};

export function resolveModel(model, status) {
  if (model.provider==='local') return status.local && model.installed ? model : null;
  if (model.localEngine) return status.opencode&&status.local&&model.installed?model:null;
  if (model.provider==='opencode') return status.opencode && model.verifiedFree === true ? model : null;
  if (status[model.provider]) return model;
  for (const id of equivalents[model.id] || []) {
    const route = catalog().find(item => item.id === id);
    if (route && status[route.provider] && (route.provider!=='opencode'||route.verifiedFree===true)) return route;
  }
  return null;
}

export function availableCatalog(status, local = true) {
  return catalog().filter(model => local || model.provider !== 'freebuff').map(model => {
    const route = resolveModel(model, status);
    return { ...model, ready: Boolean(route), route: route?.provider || null, vision: route ? route.vision : model.vision,
      tools: route?.tools ?? model.tools };
  });
}
export function updateOpenCodeModels(values) {
  openCodeModels = values;
}
export async function refreshOpenRouter() {
  const response = await fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`OpenRouter catalog returned HTTP ${response.status}`);
  const { data } = await response.json();
  discovered = data.filter(model => model.id.endsWith(':free') && Number(model.pricing?.prompt) === 0 &&
    Number(model.pricing?.completion) === 0 && model.architecture?.output_modalities?.includes('text'))
    .map(model => ({ id: `openrouter:${model.id}`, provider: 'openrouter', model: model.id,
      name: model.name.replace(/\s*\(free\)/i, ''), vision: model.architecture?.input_modalities?.includes('image'), tools: model.supported_parameters?.includes('tools') }));
  return catalog();
}

export async function refreshHorde() {
  const response = await fetch('https://oai.aihorde.net/v1/models', { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`AI Horde catalog returned HTTP ${response.status}`);
  const { data } = await response.json();
  if (!Array.isArray(data)) throw new Error('Invalid AI Horde model catalog.');
  hordeModels = data.filter(model => model.x_horde?.workers > 0 && model.architecture?.output_modalities?.includes('text'))
    .map(model => ({ id: `horde:${model.id}`, provider: 'horde', model: model.id,
      name: model.id.replace(/^koboldcpp\//, '').replace(/-Q[\d_]+[A-Z]*$/i,''),
      vision: model.architecture?.input_modalities?.includes('image'), tools: model.supported_parameters?.includes('tools'),
      toolChoice: model.supported_parameters?.includes('tool_choice'), maxTokens: Math.min(512, Number(model.top_provider?.max_completion_tokens) || 256),
      workers: model.x_horde.workers, queued: model.x_horde.queued || 0 }));
  return hordeModels;
}
