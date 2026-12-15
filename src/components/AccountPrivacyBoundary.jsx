"use client";

import { useEffect, useRef } from "react";
import { useSession } from "next-auth/react";
import { accountOwner } from "@/utils/accountCache.mjs";
import { ACCOUNT_LOGOUT_KEY, clearLocalAccountCaches, setActiveAccountOwner } from "@/utils/accountStorage.mjs";

export default function AccountPrivacyBoundary() {
  const { data: session, status } = useSession();
  const owner = accountOwner(session, status);
  const previousOwner = useRef(null);
  const lookupUnavailable = status === "authenticated" && session?.user?.lookupUnavailable === true;
  useEffect(() => {
    if (status === "loading") return;
    // The server couldn't look the account up (database blip) but the sign-in is still valid: keep this
    // account's data. A JWT that names another account is still a real switch.
    if (lookupUnavailable && previousOwner.current && (!owner || owner === previousOwner.current)) return;
    if (status === "unauthenticated" || (previousOwner.current && previousOwner.current !== owner)) {
      clearLocalAccountCaches({ notify: Boolean(previousOwner.current) });
    }
    setActiveAccountOwner(status === "authenticated" ? owner : null);
    previousOwner.current = status === "authenticated" ? owner : null;
  }, [lookupUnavailable, owner, status]);
  useEffect(() => {
    const onLogout = (event) => {
      if (event.key === ACCOUNT_LOGOUT_KEY) clearLocalAccountCaches({ notify: status === "authenticated" });
    };
    window.addEventListener("storage", onLogout);
    return () => window.removeEventListener("storage", onLogout);
  }, [status]);
  return null;
}
