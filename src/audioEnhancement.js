// Web Audio 音效增强与响度均衡模块（惰性初始化 AudioContext，原声且 100% 增益时零开销）

export const AUDIO_PRESETS = Object.freeze([
  { id: 'off', label: '原声' },
  { id: 'normalize', label: '响度均衡' },
  { id: 'vocal', label: '人声增强' },
  { id: 'cinema', label: '影院低音' },
  { id: 'night', label: '夜间模式' },
]);

export const AUDIO_PRESET_IDS = Object.freeze(AUDIO_PRESETS.map(item => item.id));
export const AUDIO_STORAGE_KEY = 'hongguo:audio-enhancement';

export function normalizeAudioEnhancement(value) {
  const rawGain = Number(value?.gain);
  const gain = Number.isFinite(rawGain) ? Math.round(Math.max(100, Math.min(300, rawGain)) / 10) * 10 : 100;
  return {
    preset: AUDIO_PRESET_IDS.includes(value?.preset) ? value.preset : 'off',
    gain,
  };
}

export function isAudioEnhancementActive(settings) {
  const norm = normalizeAudioEnhancement(settings);
  return norm.preset !== 'off' || norm.gain > 100;
}

export function audioPresetParameters(settings) {
  const { preset, gain } = normalizeAudioEnhancement(settings);
  const scale = gain / 100;
  switch (preset) {
    case 'normalize':
      return {
        lowGain: 0,
        midGain: 1.5,
        highGain: 0.5,
        compressor: { threshold: -24, knee: 18, ratio: 6, attack: 0.005, release: 0.2 },
        outputGain: Math.min(3.5, 1.25 * scale),
      };
    case 'vocal':
      return {
        lowGain: -4,
        midGain: 5.5,
        highGain: 1.5,
        compressor: { threshold: -20, knee: 15, ratio: 3.5, attack: 0.008, release: 0.2 },
        outputGain: Math.min(3.5, 1.1 * scale),
      };
    case 'cinema':
      return {
        lowGain: 5,
        midGain: 1.5,
        highGain: 3,
        compressor: { threshold: -18, knee: 12, ratio: 3, attack: 0.01, release: 0.22 },
        outputGain: Math.min(3.5, 1.05 * scale),
      };
    case 'night':
      return {
        lowGain: -5,
        midGain: 3,
        highGain: -1,
        compressor: { threshold: -32, knee: 24, ratio: 10, attack: 0.003, release: 0.25 },
        outputGain: Math.min(3.5, 1.3 * scale),
      };
    default:
      return {
        lowGain: 0,
        midGain: 0,
        highGain: 0,
        compressor: gain > 100
          ? { threshold: -12, knee: 10, ratio: 4, attack: 0.005, release: 0.15 }
          : { threshold: 0, knee: 0, ratio: 1, attack: 0.003, release: 0.1 },
        outputGain: scale,
      };
  }
}

// 每个 HTMLVideoElement 只能绑定一次 MediaElementAudioSourceNode，按元素缓存音频图
const elementGraphs = new WeakMap();

export function applyAudioEnhancementToVideo(video, settings, AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext) {
  if (!video || typeof AudioContextCtor !== 'function') return { attached: false, active: false };
  const active = isAudioEnhancementActive(settings);
  let graph = elementGraphs.get(video);
  if (!graph && !active) return { attached: false, active: false };

  if (!graph) {
    const ctx = new AudioContextCtor();
    const source = ctx.createMediaElementSource(video);
    const low = ctx.createBiquadFilter();
    low.type = 'lowshelf';
    low.frequency.value = 120;

    const mid = ctx.createBiquadFilter();
    mid.type = 'peaking';
    mid.frequency.value = 2200;
    mid.Q.value = 1.1;

    const high = ctx.createBiquadFilter();
    high.type = 'highshelf';
    high.frequency.value = 7200;

    const compressor = ctx.createDynamicsCompressor();
    const gainNode = ctx.createGain();

    source.connect(low);
    low.connect(mid);
    mid.connect(high);
    high.connect(compressor);
    compressor.connect(gainNode);
    gainNode.connect(ctx.destination);

    graph = { ctx, source, low, mid, high, compressor, gainNode };
    elementGraphs.set(video, graph);
  }

  const params = audioPresetParameters(settings);
  graph.low.gain.value = params.lowGain;
  graph.mid.gain.value = params.midGain;
  graph.high.gain.value = params.highGain;
  graph.compressor.threshold.value = params.compressor.threshold;
  graph.compressor.knee.value = params.compressor.knee;
  graph.compressor.ratio.value = params.compressor.ratio;
  graph.compressor.attack.value = params.compressor.attack;
  graph.compressor.release.value = params.compressor.release;
  graph.gainNode.gain.value = params.outputGain;

  if (graph.ctx.state === 'suspended' && typeof graph.ctx.resume === 'function') {
    void graph.ctx.resume().catch(() => {});
  }
  return { attached: true, active, params };
}

export function disposeAudioEnhancementForVideo(video) {
  if (!video) return false;
  const graph = elementGraphs.get(video);
  if (!graph) return false;
  elementGraphs.delete(video);
  for (const node of [graph.source, graph.low, graph.mid, graph.high, graph.compressor, graph.gainNode]) {
    try { node?.disconnect?.(); } catch {}
  }
  if (graph.ctx && graph.ctx.state !== 'closed' && typeof graph.ctx.close === 'function') {
    try { void Promise.resolve(graph.ctx.close()).catch(() => {}); } catch {}
  }
  return true;
}
