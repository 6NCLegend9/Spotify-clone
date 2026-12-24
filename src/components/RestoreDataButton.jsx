"use client";
import useAccountScope from "@/hooks/useAccountScope";

import { useRef, useState } from "react";
import { Upload as FiUpload } from "lucide-react";
import { requestJson } from "@/services/http";
import { userErrorDetails } from "@/utils/userError";
import UserMessage from "@/components/UserMessage";

// Keep in step with MAX_IMPORT_BYTES in /api/account/import.
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = 32 * 1024 * 1024;

function summary(data) {
  const parts = [
    [data.playlists, "playlist", "playlists"],
    [data.favourites, "liked song", "liked songs"],
    [data.followedArtists, "artist", "artists"],
    [data.likedPlaylists, "saved playlist", "saved playlists"],
    [data.history, "history entry", "history entries"],
  ].filter(([count]) => count > 0).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
  if (!parts.length) return "Everything in this file is already in your account.";
  return `Added ${parts.join(", ")}.`;
}

export default function RestoreDataButton() {
  const scope = useAccountScope();
  const inputRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const restore = async (file) => {
    if (!file) return;
    setBusy(true);
    setMessage(null);
    try {
      if (file.size > MAX_FILE_BYTES) throw new Error("too-large");
      let data;
      try {
        data = JSON.parse(await file.text());
      } catch {
        throw new Error("not-json");
      }
      let body = JSON.stringify(data);
      let coversDropped = false;
      if (new Blob([body]).size > MAX_UPLOAD_BYTES && Array.isArray(data?.playlists)) {
        // Custom covers make up most of a large export; restore the rest without them.
        body = JSON.stringify({ ...data, playlists: data.playlists.map((playlist) => ({ ...playlist, coverImage: "" })) });
        coversDropped = true;
      }
      if (new Blob([body]).size > MAX_UPLOAD_BYTES) throw new Error("too-large");
      const result = await requestJson("/api/account/import", {
        method: "POST",
        headers: { "X-HeyKasa-Owner": scope.owner },
        body,
        timeout: 60_000,
        fallbackTitle: "Couldn't restore your data",
        fallbackMessage: "Please try again.",
      });
      const counts = result?.data || {};
      setMessage({
        tone: "success",
        title: "Data restored",
        message: [
          summary(counts),
          counts.skippedPlaylists ? `${counts.skippedPlaylists} playlists were already here or over the 200-playlist limit.` : "",
          coversDropped ? "Playlist covers were left out because the file is large." : "",
          "Reload the page to see everything.",
        ].filter(Boolean).join(" "),
      });
    } catch (error) {
      const known = {
        "not-json": "That file isn't a HeyKasa export. Choose the heykasa-data.json or haykasa-data.json file you downloaded.",
        "too-large": "That file is too large to restore.",
      }[error?.message];
      setMessage(known
        ? { title: "Couldn't restore your data", message: known }
        : userErrorDetails(error, { title: "Couldn't restore your data", message: "Please try again." }));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <div>
      <input
        ref={inputRef}
        id="restore-data-file"
        type="file"
        accept="application/json,.json"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => restore(event.target.files?.[0])}
      />
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={busy}
        aria-busy={busy}
        aria-describedby="restore-data-description"
        className="btn-ghost h-11 text-sm disabled:cursor-not-allowed disabled:opacity-50"
      >
        <FiUpload size="1em" aria-hidden="true" />
        {busy ? "Restoring…" : "Restore from export"}
      </button>
      {message ? (
        <div className="mt-3">
          <UserMessage tone={message.tone || "error"} title={message.title} message={message.message} />
        </div>
      ) : null}
    </div>
  );
}
