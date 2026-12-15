import { signOut } from "next-auth/react";
import { clearLocalAccountCaches } from "./accountStorage.mjs";
import { invalidateClientCache } from "@/services/http";
import { revokeDeviceNativePlaybackGrants } from "./nativePlaybackAuthorization.mjs";
import { createUserError } from "./userError";

export async function signOutWithPrivacy({ redirect = true, ...options } = {}) {
  // Offline the server can't sign this device out: wiping first would lose the offline library and stay signed in.
  if (globalThis.navigator?.onLine === false) {
    throw createUserError("OFFLINE", { title: "Couldn’t log out", message: "You’re offline. Connect to the internet to log out." });
  }
  // Revoke only this server-marked installation while its browser session still authenticates the request.
  await revokeDeviceNativePlaybackGrants();
  // redirect: false resolves after the sign-out request, so this device's data is cleared only once it succeeded.
  const result = await signOut({ ...options, redirect: false });
  clearLocalAccountCaches({ broadcast: true });
  invalidateClientCache();
  if (!redirect) return result;
  // What next-auth's own redirect does.
  const url = result?.url || options.callbackUrl || window.location.href;
  window.location.href = url;
  if (url.includes("#")) window.location.reload();
  return undefined;
}
