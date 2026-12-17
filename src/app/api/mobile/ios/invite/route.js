import { NextResponse } from "next/server";
import { inviteCookie, inviteValid } from "@/utils/hostedIpa.mjs";
import { iphoneRecord } from "../../releases";

export async function POST(request) {
  const headers = { "Cache-Control": "private, no-store" };
  const deny = () => new Response(null, { status: 404, headers });
  if (request.headers.get("sec-fetch-site") === "cross-site"
      || request.headers.get("content-type") !== "application/json"
      || Number(request.headers.get("content-length")) > 256) return deny();
  const data = await request.json().catch(() => null);
  if (typeof data?.invite !== "string" || !/^[\w-]{43}$/.test(data.invite)) return deny();
  try {
    const { record } = await iphoneRecord();
    if (!inviteValid(data.invite, record) || !(Date.parse(record.expiresAt) > Date.now())) return deny();
    const response = NextResponse.json({ ok: true }, { headers });
    response.cookies.set(inviteCookie, data.invite, {
      httpOnly: true, secure: true, sameSite: "strict", path: "/api/mobile", maxAge: 1800,
    });
    return response;
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
