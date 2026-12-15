const STORED_UPDATE_CHANNELS = new Set(["stable", "beta", "internal"]);
const RENDERER_PACKAGED_CHANNELS = new Set(["stable", "beta"]);

export function normalizeStoredUpdateChannel(value) {
  const channel = String(value || "").trim().toLowerCase();
  return STORED_UPDATE_CHANNELS.has(channel) ? channel : "stable";
}

export function rendererSelectableUpdateChannel(
  value,
  { isPackaged = true, buildChannel = "stable" } = {},
) {
  const channel = String(value || "").trim().toLowerCase();
  if (RENDERER_PACKAGED_CHANNELS.has(channel)) return channel;
  if (channel === "internal" && (!isPackaged || normalizeStoredUpdateChannel(buildChannel) === "internal")) {
    return "internal";
  }
  return "";
}


// The channel the user's choice stands for on this build (shown in Settings and stored).
export function preferredUpdateChannel(
  value,
  { isPackaged = true, buildChannel = "stable" } = {},
) {
  const stored = normalizeStoredUpdateChannel(value);
  const packagedChannel = normalizeStoredUpdateChannel(buildChannel);
  if (!isPackaged) return stored;
  // The signed beta feed can never update an unsigned build, so Beta means internal test builds there.
  if (packagedChannel === "internal") return stored === "beta" ? "internal" : stored;
  // Signed builds never move to the unsigned feed.
  return stored === "internal" ? packagedChannel : stored;
}

// The feed the updater follows now. An unsigned internal build whose choice is Stable follows
// internal builds until the stable manifest reports a published signed release newer than it
// (the updater checks that), then moves to Stable for good.
export function effectiveUpdateChannel(
  value,
  { isPackaged = true, buildChannel = "stable", stableSignedPublished = false } = {},
) {
  const preferred = preferredUpdateChannel(value, { isPackaged, buildChannel });
  if (isPackaged && normalizeStoredUpdateChannel(buildChannel) === "internal" && preferred === "stable" && !stableSignedPublished) {
    return "internal";
  }
  return preferred;
}

// Stored choice after start-up. Earlier internal builds stored "internal" for everyone (it was
// their default, and a stored "stable" was rewritten to it), so an "internal" the user never
// picked in Settings becomes "stable": those installs move to signed stable once it exists.
export function storedUpdateChannelOnStart(
  value,
  { isPackaged = true, buildChannel = "stable", chosen = false } = {},
) {
  const preferred = preferredUpdateChannel(value, { isPackaged, buildChannel });
  if (isPackaged && normalizeStoredUpdateChannel(buildChannel) === "internal" && preferred === "internal" && !chosen) return "stable";
  return preferred;
}
