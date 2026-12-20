/**
 * Telling what a service is set to from what is going on in it right now.
 *
 * A service reports both in one state: the plugin it hosts, and the tempo
 * somebody is playing it at. A panel wants both. A board, a preset or a moved
 * runtime wants only the first, and a save that kept the tempo would write the
 * last session into the board.
 *
 * So a service lists the live ones itself, beside them:
 *
 *   { "pluginId": "…", "live": { "bpm": 93 }, "__hkpLive": ["live"] }
 */

/** State field listing the fields beside it that are live. */
export const LIVE_FIELD = "__hkpLive";

/**
 * The state without what is live in it, at any depth: a service nested in
 * another reports its own list within the state of the one holding it.
 *
 * Where nothing is live this is the value itself. A browser service's state is
 * the one it works with, and may hold things that are not plain data.
 */
export function withoutLiveState<T>(state: T): T {
  if (Array.isArray(state)) {
    const items = state.map(withoutLiveState);
    return items.some((item, i) => item !== state[i]) ? (items as T) : state;
  }
  if (!isPlainObject(state)) {
    return state;
  }
  const listed = state[LIVE_FIELD];
  const live = new Set<string>(
    Array.isArray(listed) ? [LIVE_FIELD, ...listed] : [],
  );
  let changed = false;
  const kept: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(state)) {
    if (live.has(name)) {
      changed = true;
      continue;
    }
    kept[name] = withoutLiveState(value);
    changed ||= kept[name] !== value;
  }
  return changed ? (kept as T) : state;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
