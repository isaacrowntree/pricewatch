/**
 * Types for PriceWatch price tracking system
 *
 * Tracker configs loaded from D1.
 * Price readings stored in D1 (hot window) + Analytics Engine.
 * R2 state holds alert state machine.
 */

export type TrackerType = 'api' | 'browser';
export type AlertStatus = 'tracking' | 'alerted' | 'error';

// ── Extraction Config ──

export interface JsonPathExtraction {
  strategy: 'jsonPath';
  path: string;
}

export interface SelectorExtraction {
  strategy: 'selector';
  selector: string;
  attribute?: string;
}

export interface EvaluateExtraction {
  strategy: 'evaluate';
  expression: string;
}

export type ExtractionConfig = JsonPathExtraction | SelectorExtraction | EvaluateExtraction;

// ── Tracker Config (matches D1 schema) ──

export interface TrackerConfig {
  id: string;
  name: string;
  type: TrackerType;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
  extract: ExtractionConfig;
  currency: string;
  interval_mins: number;
  alert_below: number | null;
  alert_above: number | null;
  alert_pct_drop: number | null;
  alert_pct_rise: number | null;
  tags: string[];
  group_id: string | null;
  enabled: boolean;
}

/** Raw row from D1 price_trackers table (JSON columns are strings) */
export interface TrackerRow {
  id: string;
  name: string;
  type: string;
  url: string;
  method: string;
  headers: string;
  body: string | null;
  extract: string;
  currency: string;
  interval_mins: number;
  alert_below: number | null;
  alert_above: number | null;
  alert_pct_drop: number | null;
  alert_pct_rise: number | null;
  tags: string;
  group_id: string | null;
  enabled: number;
  created_at: string;
  updated_at: string;
}

// ── R2 State ──

export interface TrackerState {
  status: AlertStatus;
  lastPrice: number | null;
  lastCheck: string | null;
  lastSuccess: string | null;
  lastError: string | null;
  baselinePrice: number | null;
  lowestPrice: number | null;
  highestPrice: number | null;
  alertedAt: string | null;
}

export interface PriceWatchState {
  trackers: Record<string, TrackerState>;
  lastRun: string | null;
}

// ── Fetch Results ──

export interface FetchResult {
  id: string;
  success: boolean;
  price: number | null;
  rawText: string | null;
  currency: string;
  error: string | null;
}

// ── Price Readings (D1) ──

export interface PriceReading {
  id: number;
  tracker_id: string;
  price: number;
  currency: string;
  raw_text: string | null;
  source_url: string | null;
  error: string | null;
  created_at: string;
}

// ── Alerts ──

export type PriceAlertType = 'drop_below' | 'rise_above' | 'pct_drop' | 'pct_rise' | 'error' | 'recovery';

export interface PriceAlertPayload {
  type: PriceAlertType;
  tracker: TrackerConfig;
  trackerState: TrackerState;
  result: FetchResult;
  threshold: number | null;
  timestamp: string;
}

// ── API Response Types ──

export interface PriceHistoryEntry {
  timestamp: string;
  price: number;
  error: string | null;
}

export interface TrackerStatusResponse {
  id: string;
  name: string;
  type: string;
  url: string;
  currency: string;
  tags: string[];
  status: AlertStatus;
  currentPrice: number | null;
  baselinePrice: number | null;
  lowestPrice: number | null;
  highestPrice: number | null;
  lastCheck: string | null;
  lastError: string | null;
  history: PriceHistoryEntry[];
  alerts: { below: number | null; above: number | null };
  enabled: boolean;
}

export interface PriceWatchStatusResponse {
  summary: {
    totalTrackers: number;
    activeAlerts: number;
    avgSavings: number | null;
  };
  trackers: TrackerStatusResponse[];
  lastRun: string | null;
}

// ── Top-level Config ──

export interface PriceWatchOptions<TEnv> {
  storage: {
    getD1: (env: TEnv) => D1Database;
    getR2: (env: TEnv) => R2Bucket;
    getAnalyticsEngine?: (env: TEnv) => AnalyticsEngineDataset | undefined;
    getBrowser?: (env: TEnv) => Fetcher | undefined;
  };
  defaults?: {
    intervalMins?: number;
    timeoutMs?: number;
    stateKey?: string;
    userAgent?: string;
    currency?: string;
  };
  cdpSecret?: (env: TEnv) => string | undefined;
  workerUrl?: (env: TEnv) => string | undefined;
  onAlert?: (alert: PriceAlertPayload, env: TEnv) => Promise<void>;
}
