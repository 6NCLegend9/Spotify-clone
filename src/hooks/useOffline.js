"use client";

import { useSyncExternalStore } from "react";
import { OFFLINE_MESSAGE, ONLINE_MESSAGE } from "@/utils/offlineLibrary.mjs";

// One offline flag for the banner and every play button: navigator.onLine, plus the service
// worker saying a request failed and the cache answered (captive portals keep onLine true).
let offline = false;
const listeners = new Set();
const update = (value) => {
  if (offline === value) return;
  offline = value;
  for (const listener of listeners) listener();
};
const onOnline = () => update(false);
const onOffline = () => update(true);
const onMessage = (event) => {
  if (event.data?.type === OFFLINE_MESSAGE) update(true);
  else if (event.data?.type === ONLINE_MESSAGE) update(false);
};

function subscribe(listener) {
  listeners.add(listener);
  if (listeners.size === 1) {
    update(!navigator.onLine);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    navigator.serviceWorker?.addEventListener("message", onMessage);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
    navigator.serviceWorker?.removeEventListener("message", onMessage);
  };
}

export default function useOffline() {
  return useSyncExternalStore(subscribe, () => offline, () => false);
}
