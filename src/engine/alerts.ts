/**
 * Price alert state machine
 *
 * Computes state transitions and generates alert payloads
 * when price thresholds are crossed.
 *
 * Multiple alerts can fire simultaneously (e.g., drop_below + pct_drop).
 */

import type {
  TrackerConfig,
  TrackerState,
  FetchResult,
  PriceAlertPayload,
  PriceAlertType,
} from '../types';

/**
 * Compute the state transition and any alerts to fire.
 *
 * State machine:
 *   tracking → tracking  (price within thresholds)
 *   tracking → alerted   (threshold crossed) → FIRE ALERT(s)
 *   tracking → error     (fetch failed) → FIRE ERROR ALERT
 *   alerted  → tracking  (price back within thresholds, no-op on same threshold)
 *   error    → tracking  (fetch succeeded) → FIRE RECOVERY ALERT
 */
export function computePriceTransition(
  state: TrackerState,
  result: FetchResult,
  tracker: TrackerConfig,
): { newState: TrackerState; alerts: PriceAlertPayload[] } {
  const now = new Date().toISOString();
  const alerts: PriceAlertPayload[] = [];

  // Handle fetch failure
  if (!result.success || result.price === null) {
    const wasError = state.status === 'error';
    const newState: TrackerState = {
      ...state,
      status: 'error',
      lastCheck: now,
      lastError: result.error,
    };

    if (!wasError) {
      alerts.push(makeAlert('error', tracker, newState, result, null, now));
    }

    return { newState, alerts };
  }

  const price = result.price;

  // Build updated state
  const newState: TrackerState = {
    ...state,
    status: 'tracking',
    lastPrice: price,
    lastCheck: now,
    lastSuccess: now,
    lastError: null,
    baselinePrice: state.baselinePrice ?? price,
    lowestPrice: state.lowestPrice === null ? price : Math.min(state.lowestPrice, price),
    highestPrice: state.highestPrice === null ? price : Math.max(state.highestPrice, price),
    alertedAt: state.alertedAt,
  };

  // Recovery from error state
  if (state.status === 'error') {
    alerts.push(makeAlert('recovery', tracker, newState, result, null, now));
  }

  // Check absolute thresholds
  if (tracker.alert_below !== null && price < tracker.alert_below) {
    newState.status = 'alerted';
    newState.alertedAt = now;
    alerts.push(makeAlert('drop_below', tracker, newState, result, tracker.alert_below, now));
  }

  if (tracker.alert_above !== null && price > tracker.alert_above) {
    newState.status = 'alerted';
    newState.alertedAt = now;
    alerts.push(makeAlert('rise_above', tracker, newState, result, tracker.alert_above, now));
  }

  // Check percentage thresholds (relative to baseline)
  const baseline = newState.baselinePrice;
  if (baseline !== null && baseline > 0) {
    const pctChange = ((price - baseline) / baseline) * 100;

    if (tracker.alert_pct_drop !== null && pctChange <= -tracker.alert_pct_drop) {
      newState.status = 'alerted';
      newState.alertedAt = now;
      alerts.push(makeAlert('pct_drop', tracker, newState, result, tracker.alert_pct_drop, now));
    }

    if (tracker.alert_pct_rise !== null && pctChange >= tracker.alert_pct_rise) {
      newState.status = 'alerted';
      newState.alertedAt = now;
      alerts.push(makeAlert('pct_rise', tracker, newState, result, tracker.alert_pct_rise, now));
    }
  }

  return { newState, alerts };
}

function makeAlert(
  type: PriceAlertType,
  tracker: TrackerConfig,
  trackerState: TrackerState,
  result: FetchResult,
  threshold: number | null,
  timestamp: string,
): PriceAlertPayload {
  return { type, tracker, trackerState, result, threshold, timestamp };
}
