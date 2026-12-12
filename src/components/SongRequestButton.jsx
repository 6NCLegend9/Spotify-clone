"use client";

import { useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { requestJson } from "@/services/http";
import { toUserError } from "@/utils/userError";
import { loginPath } from "@/utils/appOrigin.mjs";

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
  const button = signedIn && !sent && (
    <button type="button" className={empty ? "btn-primary" : "btn-ghost min-h-12 px-5"} disabled={state === "sending"} onClick={send}>
      {state === "sending" ? "Requesting…" : "Request this song"}
    </button>
  );
  const failed = error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>;

  if (empty) {
    return (
      <div className="glass-panel rounded-2xl px-5 py-10 text-center text-white sm:px-8">
        <h2 className="text-xl font-bold sm:text-2xl">We don’t have “{query}” yet</h2>
        <p role="status" className="mx-auto mt-2 max-w-lg text-sm leading-6 text-[#9aa8b5]">
          {sent ? SENT : "Check the spelling, or ask us to add it."}
        </p>
        {logIn && <div className="mt-4 text-sm text-[#9aa8b5]">{logIn}</div>}
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          {button}
          <Link href="/search" className="btn-ghost">Browse music</Link>
        </div>
        {failed}
      </div>
    );
  }

  return (
    <div className="mt-6 text-sm text-[var(--muted)]">
      {logIn || (!sent && <div className="flex flex-wrap items-center gap-3"><p>Can’t find the song you want?</p>{button}</div>)}
      {signedIn && <p role="status">{sent ? SENT : ""}</p>}
      {failed}
    </div>
  );
}
