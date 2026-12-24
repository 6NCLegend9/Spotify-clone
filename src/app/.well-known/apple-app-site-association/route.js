// iOS Universal Links: lets the HeyKasa iPhone app open heykasa.vercel.app links itself. Needs the app's
// Apple Team ID: set HEYKASA_IOS_APP_ID to "<TEAMID>.app.heykasa.ios". Without it there is no file (404).
const APP_ID = /^[A-Z0-9]{10}\.[A-Za-z0-9.-]+$/;

export const dynamic = "force-dynamic";

export function GET() {
  const appId = String(process.env.HEYKASA_IOS_APP_ID || "").trim();
  if (!APP_ID.test(appId)) return new Response(null, { status: 404 });
  return Response.json({ applinks: { details: [{ appIDs: [appId], components: [
    // The API (including the iPhone install invitation), sign-in pages and the desktop hand-off stay in Safari.
    ...["/api/*", "/settings", "/settings/", "/open-desktop*", "/login*", "/signup*", "/reset-password*", "/verify-email*"].map((path) => ({ "/": path, exclude: true })),
    { "/": "/*" },
  ] }] } },
    { headers: { "Cache-Control": "public, max-age=3600" } });
}
