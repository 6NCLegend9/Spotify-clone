import { publicIosLink } from "@/utils/phoneDownloads.mjs";
import { resolveRelease } from "../releases";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const [ios, android] = await Promise.allSettled(
    ["ios", "android"].map(platform => resolveRelease(platform, request))
  );
  return Response.json({
    iosPublic: publicIosLink(process.env.HEYKASA_IOS_PUBLIC_URL),
    ios: ios.value?.manifest ?? null,
    android: android.value?.manifest ?? null,
    iosUnavailable: ios.status === "rejected",
  }, {
    headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}
