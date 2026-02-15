/**
 * D1 database operations for price trackers, readings, and alert events
 */

import type { TrackerConfig, TrackerRow, PriceHistoryEntry } from '../types';

/** Parse a D1 tracker row into a TrackerConfig */
export function parseTrackerRow(row: TrackerRow): TrackerConfig {
  return {
    id: row.id,
    name: row.name,
    type: row.type as TrackerConfig['type'],
    url: row.url,
    method: row.method,
    headers: JSON.parse(row.headers),
    body: row.body,
    extract: JSON.parse(row.extract),
    currency: row.currency,
    interval_mins: row.interval_mins,
    alert_below: row.alert_below,
    alert_above: row.alert_above,
    alert_pct_drop: row.alert_pct_drop,
    alert_pct_rise: row.alert_pct_rise,
    tags: JSON.parse(row.tags),
    group_id: row.group_id,
    enabled: row.enabled === 1,
  };
}

// ── Tracker CRUD ──

/** Load all enabled trackers from D1 */
export async function loadTrackers(db: D1Database): Promise<TrackerConfig[]> {
  const result = await db.prepare('SELECT * FROM price_trackers WHERE enabled = 1').all<TrackerRow>();
  return result.results.map(parseTrackerRow);
}

/** Load all trackers from D1 (including disabled) */
export async function loadAllTrackers(db: D1Database): Promise<TrackerConfig[]> {
  const result = await db.prepare('SELECT * FROM price_trackers ORDER BY created_at').all<TrackerRow>();
  return result.results.map(parseTrackerRow);
}

/** Load a single tracker by ID */
export async function loadTracker(db: D1Database, id: string): Promise<TrackerConfig | null> {
  const result = await db.prepare('SELECT * FROM price_trackers WHERE id = ?').bind(id).first<TrackerRow>();
  return result ? parseTrackerRow(result) : null;
}

/** Create a new tracker */
export async function createTracker(
  db: D1Database,
  tracker: Partial<TrackerConfig> & { id: string; name: string; url: string; extract: TrackerConfig['extract'] },
): Promise<void> {
  await db.prepare(`
    INSERT INTO price_trackers (id, name, type, url, method, headers, body, extract, currency, interval_mins, alert_below, alert_above, alert_pct_drop, alert_pct_rise, tags, group_id, enabled)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    tracker.id,
    tracker.name,
    tracker.type ?? 'api',
    tracker.url,
    tracker.method ?? 'GET',
    JSON.stringify(tracker.headers ?? {}),
    tracker.body ?? null,
    JSON.stringify(tracker.extract),
    tracker.currency ?? 'NZD',
    tracker.interval_mins ?? 60,
    tracker.alert_below ?? null,
    tracker.alert_above ?? null,
    tracker.alert_pct_drop ?? null,
    tracker.alert_pct_rise ?? null,
    JSON.stringify(tracker.tags ?? []),
    tracker.group_id ?? null,
    tracker.enabled === false ? 0 : 1,
  ).run();
}

/** Update an existing tracker (partial update) */
export async function updateTracker(db: D1Database, id: string, updates: Partial<TrackerConfig>): Promise<boolean> {
  const fields: string[] = [];
  const values: unknown[] = [];

  const fieldMap: Record<string, (v: unknown) => unknown> = {
    name: (v) => v,
    type: (v) => v,
    url: (v) => v,
    method: (v) => v,
    headers: (v) => JSON.stringify(v),
    body: (v) => v,
    extract: (v) => JSON.stringify(v),
    currency: (v) => v,
    interval_mins: (v) => v,
    alert_below: (v) => v,
    alert_above: (v) => v,
    alert_pct_drop: (v) => v,
    alert_pct_rise: (v) => v,
    tags: (v) => JSON.stringify(v),
    group_id: (v) => v,
    enabled: (v) => v ? 1 : 0,
  };

  for (const [key, transform] of Object.entries(fieldMap)) {
    if (key in updates) {
      fields.push(`${key} = ?`);
      values.push(transform((updates as Record<string, unknown>)[key]));
    }
  }

  if (fields.length === 0) return false;

  fields.push("updated_at = datetime('now')");
  values.push(id);

  const result = await db.prepare(
    `UPDATE price_trackers SET ${fields.join(', ')} WHERE id = ?`,
  ).bind(...values).run();

  return result.meta.changes > 0;
}

/** Delete a tracker */
export async function deleteTracker(db: D1Database, id: string): Promise<boolean> {
  const result = await db.prepare('DELETE FROM price_trackers WHERE id = ?').bind(id).run();
  return result.meta.changes > 0;
}

/** Toggle tracker enabled/disabled */
export async function toggleTracker(db: D1Database, id: string): Promise<boolean> {
  const result = await db.prepare(
    "UPDATE price_trackers SET enabled = CASE WHEN enabled = 1 THEN 0 ELSE 1 END, updated_at = datetime('now') WHERE id = ?",
  ).bind(id).run();
  return result.meta.changes > 0;
}

// ── Price Readings ──

/** Insert one price reading row */
export async function insertReading(
  db: D1Database,
  trackerId: string,
  price: number,
  currency: string,
  rawText: string | null,
  sourceUrl: string | null,
  error: string | null,
): Promise<void> {
  await db.prepare(
    'INSERT INTO price_readings (tracker_id, price, currency, raw_text, source_url, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).bind(trackerId, price, currency, rawText, sourceUrl, error, new Date().toISOString()).run();
}

/** Batch-load 24h history for all given tracker IDs in one query */
export async function loadHistory(
  db: D1Database,
  trackerIds: string[],
): Promise<Map<string, PriceHistoryEntry[]>> {
  const result = new Map<string, PriceHistoryEntry[]>();
  if (trackerIds.length === 0) return result;

  const placeholders = trackerIds.map(() => '?').join(', ');
  const rows = await db.prepare(`
    SELECT tracker_id, created_at, price, error
    FROM price_readings
    WHERE tracker_id IN (${placeholders})
      AND created_at >= datetime('now', '-24 hours')
    ORDER BY created_at ASC
  `).bind(...trackerIds).all<{
    tracker_id: string;
    created_at: string;
    price: number;
    error: string | null;
  }>();

  for (const row of rows.results) {
    const entries = result.get(row.tracker_id) ?? [];
    entries.push({
      timestamp: row.created_at,
      price: row.price,
      error: row.error,
    });
    result.set(row.tracker_id, entries);
  }

  return result;
}

/** Delete readings older than 48h */
export async function pruneHistory(db: D1Database): Promise<void> {
  await db.prepare(
    "DELETE FROM price_readings WHERE created_at < datetime('now', '-48 hours')",
  ).run();
}

// ── Alert Events ──

/** Insert a price alert event */
export async function insertAlertEvent(
  db: D1Database,
  trackerId: string,
  type: string,
  price: number | null,
  threshold: number | null,
  message: string | null,
): Promise<void> {
  await db.prepare(
    'INSERT INTO price_alert_events (tracker_id, type, price, threshold, message, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).bind(trackerId, type, price, threshold, message, new Date().toISOString()).run();
}

/** Load recent alert events */
export async function loadAlertEvents(
  db: D1Database,
  options: { trackerId?: string; limit?: number } = {},
): Promise<Array<{ id: number; tracker_id: string; type: string; price: number | null; threshold: number | null; message: string | null; created_at: string }>> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (options.trackerId) {
    conditions.push('tracker_id = ?');
    params.push(options.trackerId);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = options.limit ?? 50;

  const result = await db.prepare(
    `SELECT * FROM price_alert_events ${where} ORDER BY created_at DESC LIMIT ?`,
  ).bind(...params, limit).all();

  return result.results as Array<{ id: number; tracker_id: string; type: string; price: number | null; threshold: number | null; message: string | null; created_at: string }>;
}
