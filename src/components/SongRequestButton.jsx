"use client";

import { useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { requestJson } from "@/services/http";
import { toUserError } from "@/utils/userError";
import { loginPath } from "@/utils/appOrigin.mjs";
import EmptyState from "@/components/EmptyState";

const SENT = "Requested. We look for new songs every night, so check back in a day or two.";

// Asks for a song the catalog does not have yet: under catalog search results, or as the main action of an empty one.
export default function SongRequestButton({ query, empty = false }) {
  const { status } = useSession();
  const [state, setState] = useState("idle");
  const [error, setError] = useState("");

  if (status === "loading") return null;
  const signedIn = status === "authenticated";
  const sent = state === "sent";

  const send = async () => {
    if (state !== "idle") return; // "Requested" stays focusable but does nothing
    setState("sending");
    setError("");
    try {
      await requestJson("/api/catalog/request", {
        method: "POST",
        body: { query },
        fallbackMessage: "We couldn’t send your request. Please try again.",
      });
      setState("sent");
    } catch (failure) {
      setState("idle");
      setError(toUserError(failure).message); // the server's own text, such as the daily request limit
    }
  };

  // Search results render in the browser once loaded, so window is there.
  const logIn = !signedIn && (
    <p>Missing a song? <Link href={loginPath(window.location.href, window.location.origin)} className="underline">Log in</Link> to request it.</p>
  );
  // The button never disables (that drops focus): while sending and after, as "Requested", it does nothing; the status line says it once.
  const label = state === "sending" ? "Requesting…" : sent ? "Requested" : "Request this song";
  const button = signedIn && (
    <button type="button" className="btn-ghost min-h-12 px-5" aria-disabled={state !== "idle" || undefined} onClick={send}>
      {label}
    </button>
  );
  const failed = error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>;

  if (empty) {
    return (
      <div className="text-center">
        <EmptyState
          title={`We don’t have “${query}” yet`}
          message={sent ? SENT : signedIn ? "Check the spelling, or ask us to add it." : "Check the spelling, or log in to ask us to add it."}
          actionLabel={signedIn ? label : "Log in to request it"}
          onAction={signedIn ? send : undefined}
          actionDisabled={state !== "idle"}
          href={signedIn ? undefined : loginPath(window.location.href, window.location.origin)}
          secondaryHref="/search"
          secondaryLabel="Browse music"
        />
        <p role="status" className="sr-only">{state === "sending" ? "Requesting…" : sent ? SENT : ""}</p>
        {failed}
      </div>
    );
  }

  return (
    <div className="mt-6 text-sm text-[var(--muted)]">
      {logIn || <div className="flex flex-wrap items-center gap-3"><p>Can’t find the song you want?</p>{button}</div>}
      {signedIn && <p role="status">{sent ? SENT : ""}</p>}
      {failed}
    </div>
  );
}
