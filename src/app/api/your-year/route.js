import { NextResponse } from "next/server";
import { handleApiError } from "@/utils/apiResponse";
import { getAuthenticatedAccount } from "@/utils/userAccount";
import { yearSummary } from "@/utils/yourYear.mjs";

export const runtime = "nodejs";
export const maxDuration = 15;

// The signed-in listener's own yearly totals. Only exists while listening insights are on.
export async function GET(request) {
  try {
    const { userData } = await getAuthenticatedAccount(request);
    const now = new Date().getUTCFullYear();
    const asked = Number(new URL(request.url).searchParams.get("year"));
    const year = asked === now - 1 ? asked : now;
    const enabled = userData.settings?.listeningInsights === true;
    return NextResponse.json(
      { success: true, enabled, years: (userData.yearStats || []).map((entry) => entry.year), data: yearSummary(enabled ? userData.yearStats : [], year) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return handleApiError(error, "read your year");
  }
}
