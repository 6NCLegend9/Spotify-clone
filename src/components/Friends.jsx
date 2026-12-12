"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useDispatch } from "react-redux";
import { Copy, RefreshCw, UserMinus } from "lucide-react";
import { toast } from "react-hot-toast";
import AccessNotice from "@/components/StatusScreen/AccessNotice";
import FeatureIcon from "@/components/FeatureIcon";
import MediaImage from "@/components/MediaImage";
import UserMessage from "@/components/UserMessage";
import useAccountScope from "@/hooks/useAccountScope";
import { updateSetting } from "@/redux/features/settingsSlice";
import { requestJson } from "@/services/http";
import { friendInviteUrl } from "@/utils/friends.mjs";
import { playHomeTracks } from "@/utils/playHome";
import { cleanArtist, cleanTitle } from "@/utils/text";
import { toUserError } from "@/utils/userError";

function ago(iso) {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 60) return `${Math.max(1, minutes)} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}

export default function Friends() {
  const scope = useAccountScope();
  if (scope.status === "loading") return <main className="page text-white"><p role="status" className="py-8">Loading friends…</p></main>;
  if (scope.status !== "authenticated") return <main className="page text-white"><AccessNotice as="section" title="Log in to see your friends" message="Friends are connected to your account. Log in, or sign up for free, then open the friend link again." /></main>;
  return <AccountFriends key={scope.key} scope={scope} />;
}

function AccountFriends({ scope }) {
  const dispatch = useDispatch();
  const router = useRouter();
  const addCode = useSearchParams().get("add");
  const [report, setReport] = useState(null);
  const [invite, setInvite] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);

  const load = useCallback(async () => {
    try {
      const response = await requestJson("/api/friends");
      if (scope.isCurrent()) { setReport(response); setError(null); }
    } catch (caught) { if (scope.isCurrent()) setError(toUserError(caught)); }
  }, [scope]);

  useEffect(() => {
    void load();
    // Keep "listening now" fresh while the page is open.
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 60_000);
    return () => clearInterval(timer);
  }, [load, retry]);

  useEffect(() => {
    if (!addCode) { setInvite(null); return; }
    requestJson(`/api/friends?code=${encodeURIComponent(addCode)}`)
      .then((response) => { if (scope.isCurrent()) setInvite(response.inviter); })
      .catch((caught) => { if (scope.isCurrent()) setInvite({ error: toUserError(caught) }); });
  }, [addCode, scope]);

  const act = async (body, done) => {
    if (busy) return;
    setBusy(true);
    try { const response = await requestJson("/api/friends", { method: "POST", body }); if (scope.isCurrent()) { done?.(response); await load(); } }
    catch (caught) { if (scope.isCurrent()) toast.error(toUserError(caught).message); }
    finally { if (scope.isCurrent()) setBusy(false); }
  };
  const closeInvite = () => router.replace("/friends");
  const share = async (value) => {
    setBusy(true);
    try {
      await requestJson("/api/settings", { method: "PUT", body: { settings: { shareListening: value } } });
      if (!scope.isCurrent()) return;
      dispatch(updateSetting({ key: "shareListening", value }));
      setReport((current) => current && { ...current, shareListening: value });
    } catch (caught) { if (scope.isCurrent()) toast.error(toUserError(caught).message); }
    finally { if (scope.isCurrent()) setBusy(false); }
  };
  const link = report?.code ? friendInviteUrl(window.location.origin, report.code) : "";
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); toast.success("Friend link copied"); }
    catch { toast.error("Couldn’t copy the link. Select it and copy it yourself."); }
  };

  return <main className="page text-white">
    <header className="page-hero flex flex-wrap items-end justify-start gap-5">
      <span className="grid h-20 w-20 shrink-0 place-items-center rounded-xl bg-[#071328] text-[#3CC8D8]" aria-hidden="true"><FeatureIcon name="friends" size={44} /></span>
      <div className="min-w-0"><h1 className="text-4xl font-bold">Friends</h1><p className="mt-2 text-sm text-[var(--muted)]">See what your friends are playing, if they choose to share it.</p></div>
    </header>

    {invite && <section aria-live="polite" className="mt-6 max-w-xl rounded-xl border border-[#3CC8D8]/40 bg-[var(--navy-raised)] p-5">
      {invite.error ? <UserMessage title={invite.error.title} message={invite.error.message} /> : invite.self
        ? <p>This is your own friend link. Send it to a friend so they can add you.</p>
        : invite.already ? <p>You and {invite.name} are already friends.</p>
        : <><h2 className="text-xl font-bold">Add {invite.name} as a friend?</h2>
          <p className="mt-2 text-sm text-[var(--muted)]">You’ll both see each other here. Either of you can remove the other at any time.</p>
          <div className="mt-4 flex gap-2">
            <button type="button" disabled={busy} onClick={() => act({ action: "add", code: addCode }, (response) => { toast.success(`${response.friend.name} added`); closeInvite(); })} className="btn-primary">Add friend</button>
            <button type="button" onClick={closeInvite} className="btn-ghost">Not now</button>
          </div></>}
      {(invite.error || invite.self || invite.already) && <button type="button" onClick={closeInvite} className="btn-ghost mt-4">Close</button>}
    </section>}

    {error && <div className="mt-4"><UserMessage title={error.title} message={error.message} onRetry={() => setRetry((value) => value + 1)} /></div>}
    {!report && !error && <p role="status" className="py-8">Loading friends…</p>}

    {report && <div className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <section aria-labelledby="friend-list">
        <h2 id="friend-list" className="mb-3 text-xl font-bold">Your friends</h2>
        {!report.friends.length && <p role="status" className="text-sm text-[var(--muted)]">No friends yet. Send your friend link to someone to add them.</p>}
        <ul className="space-y-1">{report.friends.map((friend) => <li key={friend.id} className="flex min-w-0 items-center gap-3 rounded-lg p-2 hover:bg-white/5">
          <span className="relative shrink-0">
            {friend.image ? <img src={friend.image} alt="" width={48} height={48} className="h-12 w-12 rounded-full object-cover" /> : <span aria-hidden="true" className="grid h-12 w-12 place-items-center rounded-full bg-[var(--navy-raised)] font-bold">{friend.name.slice(0, 1).toUpperCase()}</span>}
            {friend.activity?.live && <span className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-[var(--navy)] bg-[#3CC8D8]" aria-hidden="true" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{friend.name}</span>
            {friend.activity ? <button type="button" onClick={() => playHomeTracks(dispatch, [{ ...friend.activity, source: "youtube" }], 0)} aria-label={`Play ${cleanTitle(friend.activity.title)}, which ${friend.name} played`} className="flex min-w-0 max-w-full items-center gap-2 text-left text-xs text-[var(--muted)] hover:text-white">
              <MediaImage src={friend.activity.thumbnail} size="mq" alt="" className="h-6 w-6 shrink-0 rounded object-cover" />
              <span className="truncate">{cleanTitle(friend.activity.title)} · {cleanArtist(friend.activity.channel)}</span>
              <span className="shrink-0">{friend.activity.live ? "Listening now" : ago(friend.activity.playedAt)}</span>
            </button> : <span className="block text-xs text-[var(--muted)]">Not sharing what they play</span>}
          </span>
          <button type="button" disabled={busy} onClick={() => act({ action: "remove", id: friend.id })} aria-label={`Remove ${friend.name} from friends`} className="icon-btn h-11 w-11 shrink-0"><UserMinus size="1.1em" aria-hidden="true" /></button>
        </li>)}</ul>
      </section>

      <aside className="space-y-5">
        <section className="rounded-xl bg-[var(--navy-raised)] p-5">
          <label className="flex min-h-11 items-center justify-between gap-4 text-sm font-semibold">Show what I’m playing to friends
            <input type="checkbox" checked={report.shareListening} disabled={busy} onChange={(event) => share(event.target.checked)} className="h-5 w-5 shrink-0 accent-[var(--accent)]" />
          </label>
          <p className="mt-2 text-xs leading-5 text-[var(--muted)]">Friends see your latest song. Off by default, and nothing is shown during a private session.</p>
        </section>
        <section className="rounded-xl bg-[var(--navy-raised)] p-5">
          <h2 className="text-sm font-semibold">Your friend link</h2>
          <p className="mt-2 text-xs leading-5 text-[var(--muted)]">Anyone who opens this link and confirms becomes your friend. Make a new link to stop the old one working.</p>
          <input readOnly value={link} aria-label="Your friend link" onFocus={(event) => event.target.select()} className="field mt-3 w-full text-xs" />
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={copy} className="btn-primary"><Copy size="1em" aria-hidden="true" /> Copy link</button>
            <button type="button" disabled={busy} onClick={() => act({ action: "reset-code" })} className="btn-ghost"><RefreshCw size="1em" aria-hidden="true" /> New link</button>
          </div>
        </section>
      </aside>
    </div>}
  </main>;
}
