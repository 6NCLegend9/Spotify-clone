// Plain-language copy for every standard HTTP error status, in HeyKasa's
// words: what happened, and what to do next. Used by /error/[code], the 404
// page and the in-page sign-in / access notices.

const home = { href: "/", label: "Go to Home" };
const search = { href: "/search", label: "Search music" };
const retry = { retry: true, label: "Try again" };

export const STATUS_PAGES = Object.freeze({
  400: { name: "Bad Request", title: "That request didn’t make sense", message: "The link or form sent something HeyKasa couldn’t read, often because it was cut off or edited. Go back and try again from the app.", actions: [retry, home] },
  401: { name: "Unauthorized", title: "Log in to continue", message: "This part of HeyKasa needs an account. Log in, or sign up for free, and you’ll come straight back here.", actions: [] },
  402: { name: "Payment Required", title: "Nothing to pay here", message: "HeyKasa is free. If a page asked you to pay, it didn’t come from us. Head back home and keep listening.", actions: [home] },
  403: { name: "Forbidden", title: "You can’t open this", message: "Your account doesn’t have access to this page or action.", actions: [] },
  404: { name: "Not Found", title: "This page isn’t here", message: "The link may be mistyped, or the page moved or was removed.", actions: [home, search] },
  405: { name: "Method Not Allowed", title: "That action isn’t supported here", message: "This address exists, but not for what was just tried. Use the buttons in the app instead of the address bar.", actions: [home] },
  406: { name: "Not Acceptable", title: "This can’t be shown in your browser", message: "HeyKasa couldn’t send this page in a format your browser accepts. Updating your browser usually fixes it.", actions: [retry, home] },
  407: { name: "Proxy Authentication Required", title: "Your network wants you to sign in", message: "A proxy on your network (at work or school, for example) needs its own login before HeyKasa can load. Sign in to that network, then try again.", actions: [retry] },
  408: { name: "Request Timeout", title: "That took too long", message: "Your connection was too slow to finish the request in time. Check your internet and try again.", actions: [retry, home] },
  409: { name: "Conflict", title: "Something changed while you were working", message: "This was changed somewhere else at the same time, for example on another device. Reload to get the latest version, then try again.", actions: [retry] },
  410: { name: "Gone", title: "This was removed for good", message: "The page or item was deleted and isn’t coming back.", actions: [home, search] },
  411: { name: "Length Required", title: "The request was incomplete", message: "Your browser left out information HeyKasa needs. Reload the page and try again.", actions: [retry] },
  412: { name: "Precondition Failed", title: "This is out of date", message: "What you were changing has been updated since you opened it. Reload to get the latest version.", actions: [retry] },
  413: { name: "Content Too Large", title: "That file is too big", message: "What you uploaded is over the size limit. Try a smaller image or file.", actions: [retry, home] },
  414: { name: "URI Too Long", title: "That link is too long", message: "The address has more characters than HeyKasa accepts. It may have been copied wrongly. Start again from the home page.", actions: [home] },
  415: { name: "Unsupported Media Type", title: "That file type isn’t supported", message: "Use a JPG, PNG or WebP image, or the export file HeyKasa gave you.", actions: [retry, home] },
  416: { name: "Range Not Satisfiable", title: "That part of the file doesn’t exist", message: "The player asked for a part of the file that isn’t there. Play the song again from the start.", actions: [home] },
  417: { name: "Expectation Failed", title: "The request couldn’t be completed", message: "Something between your device and HeyKasa changed the request. Try again, or try another network.", actions: [retry] },
  418: { name: "I’m a teapot", title: "This is a teapot", message: "An old internet joke: this server makes tea, not coffee. There’s nothing broken here.", actions: [home] },
  421: { name: "Misdirected Request", title: "This went to the wrong place", message: "The request reached a server that can’t answer it. Reload, and it should find the right one.", actions: [retry] },
  422: { name: "Unprocessable Content", title: "Check what you entered", message: "Some of the details were in the right format but couldn’t be used. Fix them and try again.", actions: [retry] },
  423: { name: "Locked", title: "This is locked right now", message: "Someone or something else is using it. Wait a moment and try again.", actions: [retry] },
  424: { name: "Failed Dependency", title: "One step failed, so this did too", message: "This depended on an earlier step that didn’t work. Try the whole thing again.", actions: [retry] },
  425: { name: "Too Early", title: "Wait a second and try again", message: "The request was sent before the connection was fully ready.", actions: [retry] },
  426: { name: "Upgrade Required", title: "Your browser needs an update", message: "HeyKasa needs a newer, secure connection than your browser offered. Update your browser or app and try again.", actions: [retry] },
  428: { name: "Precondition Required", title: "Reload before changing this", message: "HeyKasa needs to know which version you’re changing, so nothing gets overwritten. Reload the page and try again.", actions: [retry] },
  429: { name: "Too Many Requests", title: "Slow down a little", message: "Too many requests came from you in a short time. Wait a minute, then try again.", actions: [retry] },
  431: { name: "Request Header Fields Too Large", title: "Your browser sent too much", message: "This usually means too many stored cookies. Clear HeyKasa’s cookies for this site, then log in again.", actions: [home] },
  451: { name: "Unavailable For Legal Reasons", title: "This isn’t available for legal reasons", message: "It was removed after a legal request, such as a copyright notice.", actions: [home, { href: "/dmca", label: "Copyright policy" }] },
  500: { name: "Internal Server Error", title: "Something broke on our side", message: "This isn’t your fault, and your account and music are safe. Try again in a moment.", actions: [retry, home] },
  501: { name: "Not Implemented", title: "HeyKasa can’t do that yet", message: "This feature isn’t available.", actions: [home] },
  502: { name: "Bad Gateway", title: "A service we rely on didn’t answer", message: "HeyKasa got a bad reply from a service it uses, such as YouTube. Try again in a moment.", actions: [retry, home] },
  503: { name: "Service Unavailable", title: "HeyKasa is busy or being updated", message: "We’re either overloaded or doing maintenance. Try again in a few minutes.", actions: [retry, home] },
  504: { name: "Gateway Timeout", title: "A service we rely on was too slow", message: "Something HeyKasa needs didn’t answer in time. Try again in a moment.", actions: [retry, home] },
  505: { name: "HTTP Version Not Supported", title: "Your browser’s connection isn’t supported", message: "Update your browser or the HeyKasa app and try again.", actions: [retry] },
  506: { name: "Variant Also Negotiates", title: "A server setting is wrong", message: "This is a problem on our side. Try again later.", actions: [home] },
  507: { name: "Insufficient Storage", title: "We’re out of space for that", message: "The server couldn’t store this right now. Try again later.", actions: [retry, home] },
  508: { name: "Loop Detected", title: "The request went in circles", message: "This is a problem on our side. Try again later.", actions: [home] },
  510: { name: "Not Extended", title: "The request needs more information", message: "Reload the page and try again.", actions: [retry] },
  511: { name: "Network Authentication Required", title: "Your Wi-Fi wants you to sign in", message: "Public Wi-Fi (in a café, hotel or airport) often needs you to accept its terms first. Open any website to see its sign-in page, then come back.", actions: [retry] },
});

// Why someone can't open something. Each reason says what happened and what fixes it.
export const ACCESS_REASONS = Object.freeze({
  "signed-out": {
    status: 401,
    title: "Log in to continue",
    message: "You’re not logged in. This needs a HeyKasa account so it can keep your music across devices. Log in, or sign up for free, and you’ll come straight back here.",
    actions: ["login", "signup"],
  },
  "session-expired": {
    status: 401,
    title: "You’ve been logged out",
    message: "Your session ended, maybe because you logged out on another device or changed your password. Log in again to pick up where you left off.",
    actions: ["login"],
  },
  unverified: {
    status: 403,
    title: "Confirm your email first",
    message: "Your account exists, but your email isn’t confirmed yet. Open the link we emailed you, or send a new one.",
    actions: [{ href: "/resend-verification", label: "Send a new link" }, "login"],
  },
  "private-playlist": {
    status: 403,
    title: "This playlist is private",
    message: "Only its owner and the people they added can open it, or it may have been deleted. If it’s yours, log in with the account that made it.",
    actions: [{ href: "/library", label: "Go to your Library" }, "login"],
  },
  "not-owner": {
    status: 403,
    title: "Only the owner can change this",
    message: "You can listen, but only the person who made it can edit or delete it. Save your own copy to change it.",
    actions: [{ href: "/library", label: "Go to your Library" }],
  },
  "blocked-request": {
    status: 403,
    title: "This request was blocked",
    message: "It came from another website or an old browser tab, so HeyKasa refused it to protect your account. Open HeyKasa directly and try again.",
    actions: [{ href: "/", label: "Open HeyKasa" }],
  },
  "account-deleted": {
    status: 403,
    title: "This account was deleted",
    message: "Deleted accounts can’t be opened again. You can make a new free account and restore your music from an export file in Settings.",
    actions: ["signup"],
  },
});

export const STATUS_CODES = Object.freeze(Object.keys(STATUS_PAGES).map(Number));

export function statusPage(code) {
  const number = Number(code);
  return Number.isInteger(number) && Object.hasOwn(STATUS_PAGES, number) ? { code: number, ...STATUS_PAGES[number] } : null;
}

export function accessReason(reason) {
  return typeof reason === "string" && Object.hasOwn(ACCESS_REASONS, reason) ? ACCESS_REASONS[reason] : null;
}

// Only paths on this site, so a crafted link can't send people elsewhere after login.
export function safeReturnPath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "";
  if (value.length > 512 || /[\u0000-\u001f\\]/.test(value)) return "";
  if (value.startsWith("/error/") || value.startsWith("/login") || value.startsWith("/signup")) return "";
  return value;
}

// Turn reason actions ("login", "signup", or {href,label}) into links that return to `from`.
export function reasonActions(reason, from) {
  const back = safeReturnPath(from);
  const query = back ? `?callbackUrl=${encodeURIComponent(back)}` : "";
  return (reason?.actions || []).map((action) => {
    if (action === "login") return { href: `/login${query}`, label: "Log in" };
    if (action === "signup") return { href: `/signup${query}`, label: "Sign up free" };
    return action;
  });
}

export function errorPageHref(code, { reason, from } = {}) {
  const params = new URLSearchParams();
  if (accessReason(reason)) params.set("reason", reason);
  const back = safeReturnPath(from);
  if (back) params.set("from", back);
  const query = params.toString();
  return `/error/${Number(code)}${query ? `?${query}` : ""}`;
}
