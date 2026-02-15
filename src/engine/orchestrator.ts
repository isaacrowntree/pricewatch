/**
 * Price check orchestrator
 *
 * - Loads trackers from D1
 * - Skips trackers that haven't reached their interval
 * - Fetches prices and writes results to AE + D1
 * - Computes alert transitions
 * - Fires alert callbacks
 * - Saves state to R2 and prunes old readings
 */

import type {
  TrackerConfig,
  PriceAlertPayload,
  PriceWatchOptions,
} from '../types';
import { loadState, saveState, createEmptyTrackerState } from './state';
import { loadTrackers, insertReading, insertAlertEvent, pruneHistory } from './db';
import { fetchPrice } from './fetcher';
import { computePriceTransition } from './alerts';

interface OrchestratorDefaults {
  intervalMins: number;
  timeoutMs: number;
  stateKey: string;
  userAgent: string;
  currency: string;
}

export async function runPriceChecks<TEnv>(
  options: PriceWatchOptions<TEnv>,
  defaults: OrchestratorDefaults,
  env: TEnv,
): Promise<void> {
  const db = options.storage.getD1(env);
  const bucket = options.storage.getR2(env);
  const ae = options.storage.getAnalyticsEngine?.(env);

  if (!bucket) {
    console.warn('[pricewatch] R2 bucket not available, skipping checks');
    return;
  }

  const trackers = await loadTrackers(db);
  console.log(`[pricewatch] Loaded ${trackers.length} tracker(s)`);

  const state = await loadState(bucket, defaults.stateKey);
  const now = Date.now();
  let checksRun = 0;

  for (const tracker of trackers) {
    const trackerState = state.trackers[tracker.id] ?? createEmptyTrackerState();

    // Check if enough time has elapsed since last check
    const intervalMs = (tracker.interval_mins || defaults.intervalMins) * 60 * 1000;
    if (trackerState.lastCheck) {
      const elapsed = now - new Date(trackerState.lastCheck).getTime();
      if (elapsed < intervalMs) {
        continue;
      }
    }

    checksRun++;

    // Fetch current price
    // eslint-disable-next-line no-await-in-loop
    const result = await fetchPrice(tracker, {
      timeoutMs: defaults.timeoutMs,
      userAgent: defaults.userAgent,
      cdpSecret: options.cdpSecret?.(env),
      workerUrl: options.workerUrl?.(env),
    });

    console.log(
      `[pricewatch] ${tracker.name}: ${result.success ? `$${result.price}` : 'FAIL'}${result.error ? ` — ${result.error}` : ''}`,
    );

    // Write to Analytics Engine
    if (ae) {
      ae.writeDataPoint({
        indexes: [tracker.id],
        blobs: [
          tracker.name,
          result.success ? 'ok' : 'error',
          result.error ?? '',
          tracker.currency,
          tracker.type,
        ],
        doubles: [
          result.price ?? 0,
        ],
      });
    }

    // Write to D1 price_readings (hot window)
    if (result.price !== null) {
      // eslint-disable-next-line no-await-in-loop
      await insertReading(
        db, tracker.id, result.price, result.currency,
        result.rawText, tracker.url, result.error,
      ).catch((err) => {
        console.error(`[pricewatch] Failed to insert reading for ${tracker.name}:`, err);
      });
    }

    // Compute alert transitions
    const { newState, alerts } = computePriceTransition(trackerState, result, tracker);
    state.trackers[tracker.id] = newState;

    // Log alert events to D1 and fire callbacks
    for (const alert of alerts) {
      // eslint-disable-next-line no-await-in-loop
      await insertAlertEvent(
        db, tracker.id, alert.type,
        result.price, alert.threshold,
        formatAlertMessage(alert),
      ).catch((err) => {
        console.error(`[pricewatch] Failed to insert alert event for ${tracker.name}:`, err);
      });

      if (options.onAlert) {
        console.log(`[pricewatch] Firing ${alert.type} alert for ${tracker.name}`);
        try {
          // eslint-disable-next-line no-await-in-loop
          await options.onAlert(alert, env);
        } catch (err) {
          console.error(`[pricewatch] Alert callback failed for ${tracker.name}:`, err);
        }
      }
    }
  }

  state.lastRun = new Date().toISOString();
  await saveState(bucket, defaults.stateKey, state);

  await pruneHistory(db).catch((err) => {
    console.error('[pricewatch] Failed to prune readings:', err);
  });

  console.log(`[pricewatch] Complete: ${checksRun}/${trackers.length} tracker(s) checked, state saved`);
}

function formatAlertMessage(alert: PriceAlertPayload): string {
  const { type, tracker, result, threshold } = alert;
  const price = result.price !== null ? `${tracker.currency} ${result.price}` : 'N/A';

  switch (type) {
    case 'drop_below':
      return `${tracker.name} dropped to ${price} (below threshold ${tracker.currency} ${threshold})`;
    case 'rise_above':
      return `${tracker.name} rose to ${price} (above threshold ${tracker.currency} ${threshold})`;
    case 'pct_drop':
      return `${tracker.name} dropped to ${price} (>${threshold}% decline from baseline)`;
    case 'pct_rise':
      return `${tracker.name} rose to ${price} (>${threshold}% increase from baseline)`;
    case 'error':
      return `${tracker.name} check failed: ${result.error}`;
    case 'recovery':
      return `${tracker.name} recovered: now ${price}`;
    default:
      return `${tracker.name}: ${type} at ${price}`;
  }
}
