"use client";

import { useRef, useState } from "react";
import { useDispatch, useSelector, useStore } from "react-redux";
import { RotateCcw } from "lucide-react";
import { EQ_PRESETS, updateEqBands, updateSetting } from "@/redux/features/settingsSlice";
import { requestJson } from "@/services/http";
import useAccountScope from "@/hooks/useAccountScope";
import { bandsForPreset } from "@/utils/eqPresets";
import {
  EQUALIZER_BANDS,
  EQUALIZER_GAIN_LIMIT,
  FLAT_PRESET,
  bandValueText,
  formatBandFrequency,
  formatGain,
} from "@/utils/equalizer.mjs";

// The settings API allows 60 saves per 15 minutes; one save after the person stops adjusting.
const SAVE_DELAY_MS = 1200;

// The Settings equalizer (eqPreset/eqBands), editable from Your files. "Flat / Neutral" is off.
export default function EqualizerPanel() {
  const dispatch = useDispatch();
  const store = useStore();
  const scope = useAccountScope();
  const preset = useSelector((state) => state.settings.eqPreset);
  const bands = bandsForPreset(preset, useSelector((state) => state.settings.eqBands));
  const flat = bands.every((gain) => !gain);
  const saveTimer = useRef(null);
  const [saveFailed, setSaveFailed] = useState(false);

  const change = (action) => {
    dispatch(action);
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
          body: { settings: { eqPreset: settings.eqPreset, eqBands: settings.eqBands } },
          fallbackTitle: "Equalizer wasn't saved",
          fallbackMessage: "We couldn't save your equalizer to your account.",
        });
        setSaveFailed(false);
      } catch {
        setSaveFailed(true);
      }
    }, SAVE_DELAY_MS);
  };
  const setPreset = (value) => change(updateSetting({ key: "eqPreset", value }));
  const setBand = (index, value) => change(updateEqBands(bands.map((gain, position) => (position === index ? value : Number(gain) || 0))));

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-3 text-sm text-gray-300">
          Preset
          <select
            value={preset}
            onChange={(event) => setPreset(event.target.value)}
            className="min-h-11 min-w-0 flex-1 rounded-md border border-white/15 bg-[var(--navy-surface)] px-3 py-2 text-sm text-white outline-none focus:border-[var(--ocean)]"
          >
            {EQ_PRESETS.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <button type="button" onClick={() => setPreset(FLAT_PRESET)} disabled={flat} className="btn-ghost min-h-11 px-4 text-sm disabled:opacity-50">
          <RotateCcw size="1em" aria-hidden="true" /> Reset
        </button>
      </div>

      <div className={`mt-4 rounded-lg border border-white/10 bg-black/15 px-1 py-3 transition-opacity sm:px-4 ${flat ? "opacity-60" : ""}`}>
        <div className="eq-faders" role="group" aria-label="Equalizer bands">
          <span aria-hidden="true" className="eq-zero-line" />
          {EQUALIZER_BANDS.map((frequency, index) => {
            const gain = Number(bands[index]) || 0;
            return (
              <div key={frequency} className="flex min-w-0 flex-col items-center">
                <span className="h-5 text-xs tabular-nums text-[var(--accent)]">{formatGain(gain)}</span>
                <span className="eq-fader-slot">
                  <input
                    type="range"
                    min={-EQUALIZER_GAIN_LIMIT}
                    max={EQUALIZER_GAIN_LIMIT}
                    step="1"
                    value={gain}
                    aria-label={`${formatBandFrequency(frequency)} band`}
                    aria-orientation="vertical"
                    aria-valuetext={bandValueText(frequency, gain)}
                    onChange={(event) => setBand(index, Number(event.target.value))}
                    className="eq-fader"
                  />
                </span>
                <span className="h-5 whitespace-nowrap text-xs font-semibold text-white">{formatBandFrequency(frequency)}</span>
              </div>
            );
          })}
        </div>
      </div>
      <p className="mt-3 text-xs leading-5 text-[var(--muted)]" role="status">
        {saveFailed
          ? "Your equalizer works on this device, but it couldn't be saved to your account. It will try again with your next change."
          : flat ? "Flat: your files play as they are. Pick a preset or move a band." : "Boosts lower the overall level a little so loud songs don't distort."}
      </p>
    </div>
  );
}
