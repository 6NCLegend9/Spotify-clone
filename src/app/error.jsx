"use client";

import { useEffect } from "react";
import StatusScreen from "@/components/StatusScreen/StatusScreen";
import { statusPage } from "@/utils/statusPages.mjs";

export default function ErrorPage({ error, reset }) {
  useEffect(() => {
    console.error("Route render failed:", error?.digest || error?.message || "Unknown error");
  }, [error]);

  const page = statusPage(500);
  return (
    <StatusScreen {...page} onRetry={() => reset?.()}>
      {error?.digest ? <p className="status-note">If you contact support, mention reference {error.digest}.</p> : null}
    </StatusScreen>
  );
}
