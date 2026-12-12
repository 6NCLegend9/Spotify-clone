import { notFound } from "next/navigation";
import StatusScreen from "@/components/StatusScreen/StatusScreen";
import NotFoundCountdown from "@/components/StatusScreen/NotFoundCountdown";
import { resolveParams } from "@/utils/routeParams";
import { accessReason, reasonActions, safeReturnPath, statusPage } from "@/utils/statusPages.mjs";

// /error/<code>?reason=<why>&from=<path> explains any HTTP error in plain words.
// It's a destination for links and redirects; the real status code is still
// sent by whatever failed (an API, or Next.js for unknown pages).

async function resolve(params, searchParams) {
  const { code } = await resolveParams(params);
  const query = await resolveParams(searchParams);
  const page = statusPage(code);
  if (!page) return null;
  const reason = accessReason(query?.reason);
  // A reason only applies to the code it belongs to (a 401 reason on a 401 page).
  const fits = reason && reason.status === page.code;
  return { page, reason: fits ? reason : null, from: typeof query?.from === "string" ? query.from : "" };
}

export async function generateMetadata({ params, searchParams }) {
  const resolved = await resolve(params, searchParams);
  return {
    title: resolved ? `${resolved.page.code} ${resolved.page.name}` : "Page Not Found",
    robots: { index: false, follow: false },
  };
}

export default async function ErrorCodePage({ params, searchParams }) {
  const resolved = await resolve(params, searchParams);
  if (!resolved) notFound();
  const { page, reason, from } = resolved;
  if (page.code === 404) return <StatusScreen {...page}><NotFoundCountdown path={safeReturnPath(from) || null} /></StatusScreen>;

  const generic = [401, 403].includes(page.code) && !reason
    ? (page.code === 401 ? reasonActions({ actions: ["login", "signup"] }, from) : [{ href: "/", label: "Go to Home" }])
    : null;
  return (
    <StatusScreen
      {...page}
      title={reason?.title || page.title}
      message={reason?.message || page.message}
      actions={reason ? reasonActions(reason, from) : generic || page.actions}
    />
  );
}
