import { authSecret } from "@/utils/authToken";
import { installationPlist } from "@/utils/hostedIpa.mjs";
import { iphoneRecord } from "../../releases";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
  const token = new URL(request.url).searchParams.get("ticket");
  if (!token) return new Response(null, { status: 404, headers });
  try {
    const { record } = await iphoneRecord();
    const xml = installationPlist(record, token, authSecret());
    if (!xml) return new Response(null, { status: 404, headers });
    return new Response(xml, { headers: { ...headers, "Content-Type": "text/xml; charset=utf-8" } });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
