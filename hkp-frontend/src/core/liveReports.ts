/**
 * What the services of a board report about the moment: who is connected, what
 * is played.
 *
 * A remote service's notifications go to its panel and not into board state,
 * because each would be a board change, and these come many times a second. So
 * the live ones, which a service lists in `__hkpLive`, are kept here for a
 * coordinator to answer with. Nothing here is rendered from or saved.
 */

import { LIVE_FIELD } from "../runtime/board/live";

export class LiveReports {
  private reports = new Map<string, Record<string, unknown>>();

  take(runtimeId: string, serviceUuid: string, report: unknown): void {
    // The brackets around every call (`__internal`) say nothing about state.
    if (!isRecord(report) || "__internal" in report) {
      return;
    }
    const key = keyOf(runtimeId, serviceUuid);
    this.reports.set(key, { ...this.reports.get(key), ...report });
  }

  /** `state` with the fields it calls live as they were last reported. */
  over(runtimeId: string, serviceUuid: string, state: unknown): unknown {
    const reported = this.reports.get(keyOf(runtimeId, serviceUuid));
    if (!reported || !isRecord(state)) {
      return state;
    }
    const listed = reported[LIVE_FIELD] ?? state[LIVE_FIELD];
    const fresh = (Array.isArray(listed) ? listed : []).filter(
      (name) => name in reported,
    );
    return fresh.length === 0
      ? state
      : {
          ...state,
          ...Object.fromEntries(fresh.map((name) => [name, reported[name]])),
        };
  }

  /** A runtime that is gone, or was built anew, has reported nothing yet. */
  forget(runtimeId: string): void {
    for (const key of this.reports.keys()) {
      if (key.startsWith(keyOf(runtimeId, ""))) {
        this.reports.delete(key);
      }
    }
  }
}

function keyOf(runtimeId: string, serviceUuid: string): string {
  return `${runtimeId}/${serviceUuid}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
