// Android App Links: lets the HeyKasa phone app (android/phone) open heykasa.vercel.app links itself
// instead of the browser. The fingerprint is the public certificate of Ravxnyt's signing key
// (CN=HeyKasa Private Android); HEYKASA_ANDROID_CERT_SHA256 replaces it (comma-separated) if the key changes.
const PHONE_CERT = "CB:98:77:1D:58:A1:C3:BE:07:6D:03:D9:FE:A5:B1:21:7E:F7:B2:08:20:EB:3E:A5:85:35:54:1E:F8:7D:63:F8";
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

export const dynamic = "force-static";

export function GET() {
  const fingerprints = (process.env.HEYKASA_ANDROID_CERT_SHA256 || PHONE_CERT).split(",").map((value) => value.trim().toUpperCase()).filter((value) => FINGERPRINT.test(value));
  return Response.json([{
    relation: ["delegate_permission/common.handle_all_urls"],
    target: { namespace: "android_app", package_name: "app.heykasa.phone", sha256_cert_fingerprints: fingerprints },
  }], { headers: { "Cache-Control": "public, max-age=3600" } });
}
