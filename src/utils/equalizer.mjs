// HeyKasa's own equalizer, only for music files people add from their device.
// Never connect it to YouTube audio: YouTube's terms forbid changing their audio.

// Same bands as android/.../NativeAudioProcessor.java BAND_FREQUENCIES.
export const EQUALIZER_BANDS = Object.freeze([60, 150, 400, 1000, 2400, 15000]);
export const EQUALIZER_GAIN_LIMIT = 12;
export const EQUALIZER_GAIN_STEP = 0.5;
export const CUSTOM_PRESET = "Custom";

const FLAT = Object.freeze([0, 0, 0, 0, 0, 0]);
export const EQUALIZER_PRESETS = Object.freeze({
  Flat: FLAT,
  "Bass boost": Object.freeze([6, 4, 1, 0, 0, 0]),
  "Bass reducer": Object.freeze([-6, -4, -1, 0, 0, 0]),
  "Treble boost": Object.freeze([0, 0, 0, 1, 4, 6]),
  Vocal: Object.freeze([-2, -1, 2, 4, 3, 0]),
  Rock: Object.freeze([4, 2, -2, 1, 3, 4]),
  Pop: Object.freeze([-1, 2, 3, 2, 0, -1]),
  Electronic: Object.freeze([5, 3, 0, -1, 2, 4]),
  "Hip hop": Object.freeze([5, 4, 0, 1, 0, 2]),
  Acoustic: Object.freeze([3, 2, 0, 1, 2, 3]),
  "Late night": Object.freeze([1.5, 1, 0, -0.5, -2, -4]),
});
export const EQUALIZER_PRESET_NAMES = Object.freeze(Object.keys(EQUALIZER_PRESETS));

const isPreset = (name) => typeof name === "string" && Object.prototype.hasOwnProperty.call(EQUALIZER_PRESETS, name);
const isRecord = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const hasSixNumbers = (bands) => Array.isArray(bands) && bands.length === EQUALIZER_BANDS.length
  && bands.every((gain) => typeof gain === "number" && Number.isFinite(gain));

export function snapGain(value) {
  const gain = Number(value);
  if (!Number.isFinite(gain)) return 0;
  const clamped = Math.max(-EQUALIZER_GAIN_LIMIT, Math.min(EQUALIZER_GAIN_LIMIT, gain));
  return Math.round(clamped / EQUALIZER_GAIN_STEP) * EQUALIZER_GAIN_STEP || 0; // `|| 0` drops -0
}

// Always returns a usable setting: junk becomes the default (off, Flat).
export function normalizeEqualizer(value) {
  if (!isRecord(value)) return { enabled: false, preset: "Flat", bands: [...FLAT] };
  const enabled = value.enabled === true;
  if (isPreset(value.preset)) return { enabled, preset: value.preset, bands: [...EQUALIZER_PRESETS[value.preset]] };
  if (hasSixNumbers(value.bands)) return { enabled, preset: CUSTOM_PRESET, bands: value.bands.map(snapGain) };
  return { enabled, preset: "Flat", bands: [...FLAT] };
}

// Strict check for values arriving from outside (settings API, account restore).
export function isEqualizerSetting(value) {
  return isRecord(value)
    && typeof value.enabled === "boolean"
    && (value.preset === CUSTOM_PRESET || isPreset(value.preset))
    && hasSixNumbers(value.bands)
    && value.bands.every((gain) => Math.abs(gain) <= EQUALIZER_GAIN_LIMIT);
}

// Picking a preset or moving a band turns the equalizer on, so the change is heard.
export function equalizerWithPreset(value, preset, enabled = true) {
  return normalizeEqualizer({ ...normalizeEqualizer(value), enabled, preset });
}

export function equalizerWithBand(value, index, gain) {
  const current = normalizeEqualizer(value);
  const bands = current.bands.map((band, position) => (position === index ? snapGain(gain) : band));
  return { enabled: true, preset: CUSTOM_PRESET, bands };
}

export function filterSpecs(bands = FLAT) {
  const last = EQUALIZER_BANDS.length - 1;
  return EQUALIZER_BANDS.map((frequency, index) => {
    const shelf = index === 0 || index === last;
    return {
      type: index === 0 ? "lowshelf" : index === last ? "highshelf" : "peaking",
      frequency,
      // Web Audio shelves ignore Q (fixed slope 1 = Q 0.707); peaking Q 1 matches the Android processor.
      Q: shelf ? Math.SQRT1_2 : 1,
      gain: snapGain(bands?.[index]),
    };
  });
}

// Magnitude of one Web Audio BiquadFilterNode (Audio EQ Cookbook formulas, as in the Web Audio spec).
export function filterResponseDb({ type, frequency, Q, gain }, at, sampleRate = 48000) {
  const A = 10 ** (gain / 40);
  const w0 = (2 * Math.PI * frequency) / sampleRate;
  const cos = Math.cos(w0);
  let b0, b1, b2, a0, a1, a2;
  if (type === "peaking") {
    const alpha = Math.sin(w0) / (2 * Q);
    [b0, b1, b2, a0, a1, a2] = [1 + alpha * A, -2 * cos, 1 - alpha * A, 1 + alpha / A, -2 * cos, 1 - alpha / A];
  } else {
    const k = 2 * Math.sqrt(A) * (Math.sin(w0) / 2) * Math.SQRT2;
    const sign = type === "lowshelf" ? 1 : -1;
    b0 = A * ((A + 1) - sign * (A - 1) * cos + k);
    b1 = sign * 2 * A * ((A - 1) - sign * (A + 1) * cos);
    b2 = A * ((A + 1) - sign * (A - 1) * cos - k);
    a0 = (A + 1) + sign * (A - 1) * cos + k;
    a1 = -sign * 2 * ((A - 1) + sign * (A + 1) * cos);
    a2 = (A + 1) + sign * (A - 1) * cos - k;
  }
  const w = (2 * Math.PI * at) / sampleRate;
  const magnitude = (c0, c1, c2) => Math.hypot(c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w), c1 * Math.sin(w) + c2 * Math.sin(2 * w));
  return 20 * Math.log10(magnitude(b0, b1, b2) / magnitude(a0, a1, a2));
}

export function peakResponseDb(specs, sampleRate = 48000) {
  let peak = -Infinity;
  for (let step = 0; step < 256; step += 1) {
    const at = 20 * 1000 ** (step / 255); // 20 Hz to 20 kHz
    peak = Math.max(peak, specs.reduce((sum, spec) => sum + filterResponseDb(spec, at, sampleRate), 0));
  }
  return peak;
}

// Linear gain applied before the filters so boosts can't push audio past full scale.
// Neighbouring bands overlap, so this uses the combined curve, not just the largest band.
export function preGain(bands = FLAT) {
  const peak = peakResponseDb(filterSpecs(bands));
  return peak > 0 ? 10 ** (-peak / 20) : 1;
}

export function formatBandFrequency(frequency) {
  return frequency >= 1000 ? `${frequency / 1000} kHz` : `${frequency} Hz`;
}

export function formatGain(gain) {
  return `${gain > 0 ? "+" : ""}${gain} dB`;
}

export function bandValueText(frequency, gain) {
  return `${frequency} hertz, ${gain > 0 ? "plus " : gain < 0 ? "minus " : ""}${Math.abs(gain)} decibels`;
}

// source → pre-gain → six biquads → destination. Turning the equalizer off flattens it in place.
export function createEqualizerChain(context, source, destination = context.destination) {
  const input = context.createGain();
  const filters = filterSpecs().map((spec) => {
    const filter = context.createBiquadFilter();
    filter.type = spec.type;
    filter.frequency.value = spec.frequency;
    filter.Q.value = spec.Q;
    return filter;
  });
  [source, input, ...filters, destination].reduce((from, to) => { from.connect(to); return to; });
  return {
    apply(value) {
      const equalizer = normalizeEqualizer(value);
      const bands = equalizer.enabled ? equalizer.bands : FLAT;
      const at = context.currentTime;
      // A short glide avoids clicks while a slider is dragged.
      filterSpecs(bands).forEach((spec, index) => filters[index].gain.setTargetAtTime(spec.gain, at, 0.02));
      input.gain.setTargetAtTime(preGain(bands), at, 0.02);
    },
  };
}
