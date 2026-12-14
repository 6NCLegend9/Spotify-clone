"use client";

import { useRef, useState } from "react";
import { useDispatch, useSelector, useStore } from "react-redux";
import { RotateCcw } from "lucide-react";
import { updateSetting } from "@/redux/features/settingsSlice";
import { requestJson } from "@/services/http";
import useAccountScope from "@/hooks/useAccountScope";
import {
  EQUALIZER_BANDS,
  EQUALIZER_GAIN_LIMIT,
  EQUALIZER_GAIN_STEP,
  EQUALIZER_PRESET_NAMES,
  bandValueText,
  equalizerWithBand,
  equalizerWithPreset,
  formatBandFrequency,
  formatGain,
  normalizeEqualizer,
} from "@/utils/equalizer.mjs";

// The settings API allows 60 saves per 15 minutes; one save after the person stops adjusting.
const SAVE_DELAY_MS = 1200;

// HeyKasa's equalizer for the person's own files. It never changes YouTube audio.
export default function EqualizerPanel() {
  const dispatch = useDispatch();
  const store = useStore();
  const scope = useAccountScope();
  const equalizer = normalizeEqualizer(useSelector((state) => state.settings.equalizer));
  const saveTimer = useRef(null);
  const [saveFailed, setSaveFailed] = useState(false);

  const change = (next) => {
    dispatch(updateSetting({ key: "equalizer", value: next }));
    // Guests keep the equalizer on this device only (persisted settings).
    if (scope.status !== "authenticated" || !scope.owner) return;
    const owner = scope.owner;
    clearTimeout(saveTimer.current);
    // Left running after unmount so leaving the page right after a change still saves it.
    saveTimer.current = setTimeout(async () => {
      const { settings } = store.getState();
      if (settings.owner !== owner) return; // another account signed in meanwhile
      try {
        await requestJson("/api/settings", {
          method: "PUT",
          body: { settings: { equalizer: normalizeEqualizer(settings.equalizer) } },
          fallbackTitle: "Equalizer wasn't saved",
          fallbackMessage: "We couldn't save your equalizer to your account.",
        });
        setSaveFailed(false);
      } catch {
        setSaveFailed(true);
      }
    }, SAVE_DELAY_MS);
  };

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-semibold text-white">
          <input
            type="checkbox"
            role="switch"
            aria-checked={equalizer.enabled}
            checked={equalizer.enabled}
            onChange={(event) => change({ ...equalizer, enabled: event.target.checked })}
            className="peer sr-only"
          />
          <span aria-hidden="true" className="relative h-6 w-11 shrink-0 rounded-full bg-white/15 transition peer-checked:bg-[#0E7385] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[#3CC8D8] after:absolute after:left-1 after:top-1 after:h-4 after:w-4 after:rounded-full after:bg-white after:transition peer-checked:after:translate-x-5" />
          Use equalizer
        </label>
        <button
          type="button"
          onClick={() => change(equalizerWithPreset(equalizer, "Flat", equalizer.enabled))}
          className="btn-ghost min-h-11 px-4 text-sm"
        >
          <RotateCcw size="1em" aria-hidden="true" /> Reset
        </button>
      </div>

      <div className="home-chips mt-3 pb-1 sm:flex-wrap" role="group" aria-label="Equalizer presets">
        {EQUALIZER_PRESET_NAMES.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={equalizer.preset === name}
            onClick={() => change(equalizerWithPreset(equalizer, name))}
            className={`home-chip ${equalizer.preset === name ? "is-active" : ""}`}
          >
            {name}
          </button>
        ))}
      </div>
      {equalizer.preset === "Custom" ? <p className="mt-2 text-xs text-[#9aa8b5]">Custom: your own band settings.</p> : null}

      <div className={`mt-4 rounded-lg border border-white/10 bg-black/15 px-1 py-3 transition-opacity sm:px-4 ${equalizer.enabled ? "" : "opacity-60"}`}>
        <div className="eq-faders" role="group" aria-label="Equalizer bands">
          <span aria-hidden="true" className="eq-zero-line" />
          {EQUALIZER_BANDS.map((frequency, index) => {
            const gain = equalizer.bands[index];
            return (
              <div key={frequency} className="flex min-w-0 flex-col items-center">
                <span className="h-5 text-xs tabular-nums text-[#3CC8D8]">{formatGain(gain)}</span>
                <span className="eq-fader-slot">
                  <input
                    type="range"
                    min={-EQUALIZER_GAIN_LIMIT}
                    max={EQUALIZER_GAIN_LIMIT}
                    step={EQUALIZER_GAIN_STEP}
                    value={gain}
                    aria-label={`${formatBandFrequency(frequency)} band`}
                    aria-orientation="vertical"
                    aria-valuetext={bandValueText(frequency, gain)}
                    onChange={(event) => change(equalizerWithBand(equalizer, index, Number(event.target.value)))}
                    className="eq-fader"
                  />
                </span>
                <span className="h-5 whitespace-nowrap text-xs font-semibold text-white">{formatBandFrequency(frequency)}</span>
              </div>
            );
          })}
        </div>
      </div>
      <p className="mt-3 text-xs leading-5 text-[#9aa8b5]" role="status">
        {saveFailed
          ? "Your equalizer works on this device, but it couldn't be saved to your account. It will try again with your next change."
          : equalizer.enabled ? "Boosts lower the overall level a little so loud songs don't distort." : "The equalizer is off. Pick a preset or move a band to turn it on."}
      </p>
    </div>
  );
}
