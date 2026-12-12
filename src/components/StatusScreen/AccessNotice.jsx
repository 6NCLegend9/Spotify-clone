"use client";

import { usePathname } from "next/navigation";
import StatusScreen from "./StatusScreen";
import { accessReason, reasonActions, statusPage } from "@/utils/statusPages.mjs";

// Shown in place of a page the person can't open, at the same address, so
// logging in brings them straight back. `title`/`message` tailor the reason.
export default function AccessNotice({ reason = "signed-out", title, message, as }) {
  const pathname = usePathname();
  const why = accessReason(reason) || accessReason("signed-out");
  const page = statusPage(why.status);
  return (
    <StatusScreen
      {...page}
      as={as}
      title={title || why.title}
      message={message || why.message}
      actions={reasonActions(why, pathname)}
    />
  );
}
