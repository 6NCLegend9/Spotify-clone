"use client";
import useAccountScope from "@/hooks/useAccountScope";
import React, { useState } from "react";
import { signOutWithPrivacy as signOut } from "@/utils/signOut";
import { store, persistor, RESET_STORE } from "@/redux/store";
import { requestJson } from "@/services/http";
import { userErrorDetails } from "@/utils/userError";
import { getActiveAccountOwner } from "@/utils/accountStorage.mjs";
import { deleteLocalFilesDb } from "@/utils/localFiles.mjs";
import UserMessage from "@/components/UserMessage";
import ExportDataButton from "@/components/ExportDataButton";

const DELETED_ITEMS = [
  "Your account, sign-in and email address",
  "Every playlist you made, including public ones other people saved",
  "Liked songs, followed artists, listening history and searches",
  "Your settings, recommendations and personal genres",
];

async function clearLocalAccountData() {
  // The deleted account's "Your files" database first, while the owner is still known.
  await deleteLocalFilesDb(getActiveAccountOwner());
  // Stop persistence, reset the live Redux store, then wipe all browser storage.
  persistor.pause();
  store.dispatch({ type: RESET_STORE });
  await persistor.purge();

  try {
    window.localStorage.clear();
    window.sessionStorage.clear();
  } catch {
    // Storage may be unavailable (e.g., private browsing).
  }
}

export default function DeleteAccountForm() {
  const scope = useAccountScope();
  return <DeleteConfirmation key={scope.key} scope={scope} />;
}

function DeleteConfirmation({ scope }) {
  const headers = { "X-HeyKasa-Owner": scope.owner };
  const [backup, setBackup] = useState("choose");
  const [backupError, setBackupError] = useState("");
  const backupReady = backup === "saved" || backup === "skip";
  const [loading, setLoading] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [statusMessage, setStatusMessage] = useState(null);

  const initiateDelete = () => {
    setStatusMessage(null);
    setShowConfirm(true);
  };

  const cancelDelete = () => {
    setShowConfirm(false);
    setBackup("choose");
    setBackupError("");
    setConfirmText("");
    setAcknowledged(false);
    setStatusMessage(null);
  };

  const sendExport = async () => {
    setAcknowledged(false);
    setConfirmText("");
    setStatusMessage(null);
    setBackup("sending");
    setBackupError("");
    try {
      const result = await requestJson("/api/account/export", { method: "POST", headers, timeout: 35_000 });
      if (!result?.success) throw new Error();
      setBackup("sent");
    } catch (error) {
      setBackup("choose");
      setBackupError(userErrorDetails(error, {
        message: "Couldn’t email your backup. Try again or download it instead.",
      }).message);
    }
  };

  const handleDelete = async () => {
    if (!backupReady || loading) return;
    if (confirmText !== "DELETE" || !acknowledged) {
      setStatusMessage({
        title: "Confirmation required",
        message: "Tick the box and type DELETE exactly to confirm account deletion.",
        retryable: false,
      });
      return;
    }

    setLoading(true);
    setStatusMessage({
      tone: "info",
      title: "Deleting your account",
      message: "Please keep this page open while we remove your data.",
    });
    try {
      const data = await requestJson("/api/deleteAccount", {
        method: "POST",
        headers,
        body: { confirm: confirmText, acknowledged },
        timeout: 35_000,
        fallbackTitle: "Couldn't delete account",
        fallbackMessage: "We couldn't delete your account. Please try again.",
      });
      if (data?.success !== true) throw new Error("Account deletion did not complete.");
    } catch (error) {
      const userError = userErrorDetails(error, {
        title: "Couldn't delete account",
        message: "We couldn't delete your account. Please try again.",
      });
      setStatusMessage(userError);
      setLoading(false);
      return;
    }

    setStatusMessage({
      tone: "success",
      title: "Account deleted",
      message: "Your account data was removed. Signing you out now.",
    });
    if (!scope.isCurrent()) return;
    await clearLocalAccountData().catch(() => {});
    try {
      if (!scope.isCurrentView()) return;
      const result = await signOut({ callbackUrl: "/", redirect: false });
      window.location.replace(result?.url || "/");
    } catch {
      window.location.replace("/api/auth/signout?callbackUrl=%2F");
    }
  };

  if (showConfirm) {
    const ready = backupReady && acknowledged && confirmText === "DELETE";
    return (
      <div className="flex flex-col gap-4 rounded-md border border-red-500/50 bg-red-500/10 p-4">
        <div>
          <p className="text-sm font-semibold text-red-400">This will permanently delete:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-[#c9d4de]">
            {DELETED_ITEMS.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </div>
        <fieldset disabled={loading || backup === "sending"} className="rounded-lg bg-black/20 p-4 text-sm text-white">
          <legend className="px-1 font-semibold">Keep a backup for later?</legend>
          <p className="text-[#c9d4de]">Save the JSON file before deleting. It includes private listening history and searches, but no music files. To return, create a new account and choose Settings → Your data → Restore from export.</p>
          <div className="my-3 flex flex-wrap items-start gap-2">
            <button type="button" className="btn-ghost min-h-11 text-sm" onClick={sendExport}>
              {backup === "sending" ? "Sending…" : "Email my export"}
            </button>
            <ExportDataButton />
          </div>
          <p role="status" className="mb-2 text-sm text-[#c9d4de]">
            {backup === "sent" ? "Check your inbox and spam folder for heykasa-data.json. Save the attachment before continuing." :
              "Email goes only to your verified address. Your mailbox keeps its copy after deletion."}
          </p>
          {backupError && <p role="alert" className="text-amber-200">{backupError}</p>}
          <label className="flex min-h-11 items-center gap-3">
            <input type="radio" name="delete-backup" checked={backup === "saved"} onChange={() => setBackup("saved")} />
            I saved my backup.
          </label>
          <label className="flex min-h-11 items-center gap-3">
            <input type="radio" name="delete-backup" checked={backup === "skip"} onChange={() => setBackup("skip")} />
            Delete without a backup.
          </label>
        </fieldset>
        <label className="flex items-start gap-3 text-sm text-white">
          <input
            type="checkbox"
            checked={acknowledged}
            disabled={loading || !backupReady}
            onChange={(e) => setAcknowledged(e.target.checked)}
            className="mt-1 h-4 w-4 accent-red-600"
          />
          <span>I understand my account and data will be deleted for good and can&apos;t be recovered by HeyKasa.</span>
        </label>
        <div>
          <label htmlFor="delete-account-confirm" className="text-sm text-white">
            Type <strong>DELETE</strong> to confirm
          </label>
          <input
            id="delete-account-confirm"
            type="text"
            value={confirmText}
            onChange={(e) => {
              setConfirmText(e.target.value);
              if (!loading && statusMessage) setStatusMessage(null);
            }}
            placeholder="DELETE"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            disabled={!acknowledged || loading}
            className="mt-2 w-full rounded-md border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none focus:border-red-500 disabled:opacity-50"
          />
        </div>
        {statusMessage ? (
          <UserMessage
            tone={statusMessage.tone || "error"}
            title={statusMessage.title}
            message={statusMessage.message}
            onRetry={statusMessage.retryable ? handleDelete : undefined}
            retryLabel="Retry deletion"
            busy={loading}
          />
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={cancelDelete}
            disabled={loading || backup === "sending"}
            autoFocus
            className="rounded-md bg-white/10 px-4 py-2 text-sm font-semibold text-white transition hover:bg-white/20"
          >
            Keep my account
          </button>
          <button
            type="button"
            onClick={handleDelete}
            disabled={loading || !ready}
            className={`rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-700 ${
              (loading || !ready) ? "cursor-not-allowed opacity-50" : ""
            }`}
          >
            {loading ? "Deleting…" : "Delete my account forever"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={initiateDelete}
      disabled={loading}
      className={`rounded-md bg-red-600/10 border border-red-600/50 px-4 py-2 text-sm font-semibold text-red-500 transition hover:bg-red-600 hover:text-white ${
        loading ? "cursor-not-allowed opacity-50" : ""
      }`}
    >
      {loading ? "Processing..." : "Permanently Delete My Data"}
    </button>
  );
}