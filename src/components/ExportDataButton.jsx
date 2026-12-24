"use client";
import useAccountScope from "@/hooks/useAccountScope";

import { useState } from "react";
import { Download as FiDownload } from "lucide-react";
import { saveFile } from "@/utils/saveFile.mjs";

export default function ExportDataButton() {
  const scope = useAccountScope();
  const [status, setStatus] = useState("idle");

  const handleExport = async () => {
    setStatus("loading");
    try {
      const response = await fetch("/api/account/export", { headers: { "X-HeyKasa-Owner": scope.owner } });
      if (!response.ok) throw new Error("Export failed");
      // The server sends JSON; keep that type so the Android app saves it as .json.
      const text = await response.text();
      if (!scope.isCurrent()) throw new Error("Account changed");
      await saveFile(new Blob([text], { type: "application/json" }), "heykasa-data.json");
      setStatus("idle");
    } catch {
      setStatus("error");
    }
  };

  return (
    <div>
      <button
        type="button"
        onClick={handleExport}
        disabled={status === "loading"}
        className="btn-ghost h-11 text-sm disabled:cursor-not-allowed disabled:opacity-50"
      >
        <FiDownload size="1em" aria-hidden="true" />
        {status === "loading" ? "Preparing…" : "Export my data"}
      </button>
      {status === "error" ? (
        <p role="alert" className="mt-2 text-xs text-amber-300">
          Couldn&apos;t export your data. Please try again.
        </p>
      ) : null}
    </div>
  );
}
