/**
 * pricewatch — Price tracking for Cloudflare Workers
 *
 * Tracks prices from any source over time, stores historical data,
 * alerts on thresholds, and provides a dashboard for visualization.
 *
 * @example
 * ```ts
 * import { createPriceWatch } from 'pricewatch';
 *
 * const pricewatch = createPriceWatch<Env>({
 *   storage: {
 *     getD1: (env) => env.MONITORING_DB,
 *     getR2: (env) => env.MY_BUCKET,
 *     getAnalyticsEngine: (env) => env.PRICEWATCH_AE,
 *   },
 *   onAlert: async (alert, env) => { ... },
 * });
 *
 * app.route('/prices', pricewatch.app);
 *
 * await pricewatch.runChecks(env);
 * ```
 */

import type { Hono } from 'hono';
import type { PriceWatchOptions } from './types';
import { createRoutes } from './routes/index';
import { runPriceChecks } from './engine/orchestrator';

const DEFAULTS = {
  intervalMins: 60,
  timeoutMs: 10_000,
  stateKey: 'pricewatch/state.json',
  userAgent: 'pricewatch/1.0',
  currency: 'NZD',
};

export interface PriceWatch<TEnv> {
  /** Mountable Hono sub-app with admin API + dashboard */
  app: Hono;
  /** Run all enabled price checks. Call from your scheduled() handler. */
  runChecks: (env: TEnv) => Promise<void>;
}

export function createPriceWatch<TEnv>(options: PriceWatchOptions<TEnv>): PriceWatch<TEnv> {
  const defaults = { ...DEFAULTS, ...options.defaults };

  const routeConfig = {
    stateKey: defaults.stateKey,
    userAgent: defaults.userAgent,
    timeoutMs: defaults.timeoutMs,
    getD1: (c: any) => options.storage.getD1(c.env as TEnv),
    getBucket: (c: any) => options.storage.getR2(c.env as TEnv),
    cdpSecret: options.cdpSecret
      ? (c: any) => options.cdpSecret!(c.env as TEnv)
      : undefined,
    workerUrl: options.workerUrl
      ? (c: any) => options.workerUrl!(c.env as TEnv)
      : undefined,
  };

  const app = createRoutes(routeConfig);

  const runChecks = async (env: TEnv): Promise<void> => {
    await runPriceChecks(options, defaults, env);
  };

  return { app, runChecks };
}

export type {
  TrackerType,
  AlertStatus,
  ExtractionConfig,
  JsonPathExtraction,
  SelectorExtraction,
  EvaluateExtraction,
  TrackerConfig,
  TrackerRow,
  TrackerState,
  PriceWatchState,
  FetchResult,
  PriceReading,
  PriceAlertType,
  PriceAlertPayload,
  PriceHistoryEntry,
  TrackerStatusResponse,
  PriceWatchStatusResponse,
  PriceWatchOptions,
} from './types';
