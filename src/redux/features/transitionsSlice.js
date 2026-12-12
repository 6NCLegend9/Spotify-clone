import { createSlice } from "@reduxjs/toolkit";
import { transitionKey } from "@/utils/transitions.mjs";

// The signed-in user's saved transitions, keyed by transitionKey(from, to).
// Not persisted: it is loaded after sign-in and cleared when the account changes.
const initialState = { byPair: {}, loaded: false };

// Reducers return new objects (no draft edits) so untouched pairs keep their
// identity, which the optimistic rollback in transitionsApi relies on.
const transitionsSlice = createSlice({
  name: "transitions",
  initialState,
  reducers: {
    loadTransitions: (state, { payload }) => ({
      loaded: true,
      byPair: Object.fromEntries((Array.isArray(payload) ? payload : [])
        .map(({ from, to, style, bars }) => [transitionKey(from, to), { style, bars }])),
    }),
    setTransition: (state, { payload: { from, to, style, bars } }) => ({
      ...state, byPair: { ...state.byPair, [transitionKey(from, to)]: { style, bars } },
    }),
    removeTransition: (state, { payload: { from, to } }) => {
      const byPair = { ...state.byPair };
      delete byPair[transitionKey(from, to)];
      return { ...state, byPair };
    },
    resetTransitions: () => initialState,
  },
});

export const { loadTransitions, setTransition, removeTransition, resetTransitions } = transitionsSlice.actions;
export default transitionsSlice.reducer;
