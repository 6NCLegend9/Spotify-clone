import { requestJson } from "@/services/http";
import { loadTransitions, removeTransition, resetTransitions, setTransition } from "@/redux/features/transitionsSlice";
import { transitionKey } from "@/utils/transitions.mjs";

const SAVE_ERROR = {
  fallbackTitle: "Transition not saved",
  fallbackMessage: "We couldn't save this transition. Please try again.",
};

// Bumped on every account change, so a late failure never rolls back into
// another account's transitions.
let accountEpoch = 0;

// Clears the previous account's transitions, then loads this account's list.
export function syncTransitions(owner, signal) {
  return async (dispatch) => {
    accountEpoch += 1;
    dispatch(resetTransitions());
    if (!owner?.startsWith("account:")) return;
    const json = await requestJson("/api/transitions", {
      signal,
      fallbackTitle: "Transitions unavailable",
      fallbackMessage: "We couldn't load your saved transitions.",
    });
    if (!Array.isArray(json?.data)) throw new Error("Transitions did not load.");
    if (!signal?.aborted) dispatch(loadTransitions(json.data));
  };
}

// Applies the change at once and puts the old value back if the server refuses,
// unless a newer change to the same pair has happened since.
function optimistic(pair, next, send) {
  return async (dispatch, getState) => {
    const key = transitionKey(pair.from, pair.to);
    const epoch = accountEpoch;
    const previous = getState().transitions.byPair[key];
    dispatch(next ? setTransition({ ...pair, ...next }) : removeTransition(pair));
    const applied = getState().transitions.byPair[key];
    try {
      await send();
    } catch (error) {
      if (epoch === accountEpoch && getState().transitions.byPair[key] === applied) {
        dispatch(previous ? setTransition({ ...pair, ...previous }) : removeTransition(pair));
      }
      throw error;
    }
  };
}

export function saveTransition({ from, to, style, bars }) {
  return optimistic({ from, to }, { style, bars }, () => requestJson("/api/transitions", {
    method: "PUT", body: { from, to, style, bars }, ...SAVE_ERROR,
  }));
}

export function deleteTransition({ from, to }) {
  return optimistic({ from, to }, null, () => requestJson("/api/transitions", {
    method: "DELETE", body: { from, to },
    fallbackTitle: "Transition not reset",
    fallbackMessage: "We couldn't reset this transition. Please try again.",
  }));
}
