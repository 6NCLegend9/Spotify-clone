import {
  LOCAL_APP_ORIGINS,
  PREVIOUS_SITE_URL,
  PRODUCTION_SITE_URL,
  isLocalAppOrigin,
  normalizeAppOrigin,
} from "./appOrigin.mjs";

function configuredLocalOrigins(env) {
  return [env.NEXTAUTH_URL, env.NEXT_PUBLIC_APP_URL]
    .map((value) => normalizeAppOrigin(value, { allowLocalHttp: true }))
    .filter((origin) => origin && isLocalAppOrigin(origin));
}

export function trustedAppOrigins(env = process.env) {
  if (env.NODE_ENV === "production") {
    // A preview deployment also trusts its own addresses (set by Vercel), so it can be tested signed in.
    const previewOrigins = env.VERCEL_ENV === "preview"
      ? [env.VERCEL_URL, env.VERCEL_BRANCH_URL].filter(Boolean).map((host) => normalizeAppOrigin(`https://${host}`)).filter(Boolean)
      : [];
    return new Set([PRODUCTION_SITE_URL, PREVIOUS_SITE_URL, ...previewOrigins]);
  }

  return new Set([
    ...LOCAL_APP_ORIGINS,
    ...configuredLocalOrigins(env),
  ]);
}

export function isTrustedRequestOrigin(request, env = process.env) {
  const origin = normalizeAppOrigin(request?.headers?.get?.("origin"), {
    allowLocalHttp: env.NODE_ENV !== "production",
  });
  if (origin) return trustedAppOrigins(env).has(origin);
  // Browsers send no Origin on same-origin GETs; Sec-Fetch-Site is set by the browser and pages can't forge it.
  return !request?.headers?.get?.("origin") && request?.headers?.get?.("sec-fetch-site") === "same-origin";
}

export function resolveAuthBaseUrl(baseUrl, env = process.env) {
  if (env.NODE_ENV === "production") return PRODUCTION_SITE_URL;

  const requestedBase = normalizeAppOrigin(baseUrl, { allowLocalHttp: true });
  if (requestedBase && trustedAppOrigins(env).has(requestedBase)) {
    return requestedBase;
  }

  return configuredLocalOrigins(env)[0] || LOCAL_APP_ORIGINS.values().next().value;
}
