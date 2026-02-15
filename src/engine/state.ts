/**
 * R2 state persistence for price tracking
 *
 * State holds current tracker status for the alert state machine.
 * History is stored in D1 + Analytics Engine.
 */

import type { PriceWatchState, TrackerState } from '../types';

export function createEmptyState(): PriceWatchState {
  return { trackers: {}, lastRun: null };
}

export function createEmptyTrackerState(): TrackerState {
  return {
    status: 'tracking',
    lastPrice: null,
    lastCheck: null,
    lastSuccess: null,
    lastError: null,
    baselinePrice: null,
    lowestPrice: null,
    highestPrice: null,
    alertedAt: null,
  };
}

export async function loadState(bucket: R2Bucket, stateKey: string): Promise<PriceWatchState> {
  try {
    const obj = await bucket.get(stateKey);
    if (!obj) {
      return createEmptyState();
    }
    const text = await obj.text();
    const raw = JSON.parse(text) as Record<string, unknown>;

    const state: PriceWatchState = {
      trackers: {},
      lastRun: (raw.lastRun as string) ?? null,
    };

    const trackers = raw.trackers as Record<string, Record<string, unknown>> | undefined;
    if (trackers) {
      for (const [id, ts] of Object.entries(trackers)) {
        state.trackers[id] = {
          status: (ts.status as TrackerState['status']) ?? 'tracking',
          lastPrice: (ts.lastPrice as number) ?? null,
          lastCheck: (ts.lastCheck as string) ?? null,
          lastSuccess: (ts.lastSuccess as string) ?? null,
          lastError: (ts.lastError as string) ?? null,
          baselinePrice: (ts.baselinePrice as number) ?? null,
          lowestPrice: (ts.lowestPrice as number) ?? null,
          highestPrice: (ts.highestPrice as number) ?? null,
          alertedAt: (ts.alertedAt as string) ?? null,
        };
      }
    }

    return state;
  } catch (err) {
    console.error('[pricewatch] Failed to load state from R2:', err);
    return createEmptyState();
  }
}

export async function saveState(
  bucket: R2Bucket,
  stateKey: string,
  state: PriceWatchState,
): Promise<void> {
  await bucket.put(stateKey, JSON.stringify(state, null, 2), {
    httpMetadata: { contentType: 'application/json' },
  });
}
