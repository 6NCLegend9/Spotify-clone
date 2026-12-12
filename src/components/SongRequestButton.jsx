"use client";

import { useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { requestJson } from "@/services/http";
import { toUserError } from "@/utils/userError";

// Shown under catalog search results: asks for a song the catalog does not have yet.
export default function SongRequestButton({ query }) {
  const { status } = useSession();
  const [state, setState] = useState("idle");
  const [error, setError] = useState("");

  if (status === "loading") return null;
  if (status !== "authenticated") {
    return (
      <p className="mt-6 text-sm text-[var(--muted)]">
        Missing a song? <Link href="/login" className="underline">Log in</Link> to request it.
      </p>
    );
  }

  const send = async () => {
    setState("sending");
    setError("");
    try {
      await requestJson("/api/catalog/request", { method: "POST", body: { query } });
      setState("sent");
    } catch (failure) {
      setState("idle");
      setError(toUserError(failure).message);
    }
  };

  return (
    <div className="mt-6 flex flex-wrap items-center gap-3 text-sm text-[var(--muted)]" aria-live="polite">
      {state === "sent" ? (
        <p>Requested. We will add “{query}” if we can find it.</p>
      ) : (
        <>
          <p>Can’t find the song you want?</p>
          <button type="button" className="btn-ghost min-h-12 px-5" disabled={state === "sending"} onClick={send}>
            {state === "sending" ? "Requesting..." : "Request this song"}
          </button>
        </>
      )}
      {error && <p role="alert" className="w-full text-red-300">{error}</p>}
    </div>
  );
}
