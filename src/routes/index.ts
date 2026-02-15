/**
 * Hono route factory for PriceWatch
 *
 * Creates a mountable sub-app with:
 * - Status API (R2 state + D1 trackers + history)
 * - Tracker CRUD
 * - Price check trigger
 * - Alert events
 * - Config export/import
 * - Dashboard HTML
 */

import { Hono } from 'hono';
import type {
  TrackerConfig,
  TrackerStatusResponse,
  PriceWatchStatusResponse,
  PriceHistoryEntry,
} from '../types';
import { loadState } from '../engine/state';
import {
  loadAllTrackers,
  loadTracker,
  createTracker,
  updateTracker,
  deleteTracker,
  toggleTracker,
  loadHistory,
  loadAlertEvents,
} from '../engine/db';
import { fetchPrice } from '../engine/fetcher';

interface RouteConfig {
  stateKey: string;
  userAgent: string;
  timeoutMs: number;
  getD1: (c: any) => D1Database;
  getBucket: (c: any) => R2Bucket;
  cdpSecret?: (c: any) => string | undefined;
  workerUrl?: (c: any) => string | undefined;
}

export function createRoutes(config: RouteConfig): Hono {
  const app = new Hono();

  // ── Dashboard ──

  app.get('/', async (c) => {
    try {
      const { dashboardHtml } = await import('../dashboard-html');
      return c.html(dashboardHtml);
    } catch {
      return c.html('<html><body><h1>PriceWatch</h1><p>Dashboard not built. Run <code>npm run build</code>.</p></body></html>');
    }
  });

  // ── Status API ──

  app.get('/api/status', async (c) => {
    try {
      const db = config.getD1(c);
      const bucket = config.getBucket(c);
      const state = await loadState(bucket, config.stateKey);
      const trackers = await loadAllTrackers(db);

      // Load 24h history from D1
      const trackerIds = trackers.map((t) => t.id);
      let historyMap = new Map<string, PriceHistoryEntry[]>();
      try {
        historyMap = await loadHistory(db, trackerIds);
      } catch (err) {
        console.warn('[pricewatch] Failed to load history, falling back to empty:', err);
      }

      let activeAlerts = 0;
      const trackerStatuses: TrackerStatusResponse[] = trackers.map((tracker) => {
        const trackerState = state.trackers[tracker.id];
        const history = historyMap.get(tracker.id) ?? [];

        const status = trackerState?.status ?? 'tracking';
        if (status === 'alerted' || status === 'error') activeAlerts++;

        return {
          id: tracker.id,
          name: tracker.name,
          type: tracker.type,
          url: tracker.url,
          currency: tracker.currency,
          tags: tracker.tags,
          status,
          currentPrice: trackerState?.lastPrice ?? null,
          baselinePrice: trackerState?.baselinePrice ?? null,
          lowestPrice: trackerState?.lowestPrice ?? null,
          highestPrice: trackerState?.highestPrice ?? null,
          lastCheck: trackerState?.lastCheck ?? null,
          lastError: trackerState?.lastError ?? null,
          history,
          alerts: {
            below: tracker.alert_below,
            above: tracker.alert_above,
          },
          enabled: tracker.enabled,
        };
      });

      // Calculate average savings (baseline vs lowest across all trackers)
      let totalSavingsPct = 0;
      let savingsCount = 0;
      for (const ts of trackerStatuses) {
        if (ts.baselinePrice && ts.lowestPrice && ts.baselinePrice > 0) {
          const pct = ((ts.baselinePrice - ts.lowestPrice) / ts.baselinePrice) * 100;
          if (pct > 0) {
            totalSavingsPct += pct;
            savingsCount++;
          }
        }
      }

      const response: PriceWatchStatusResponse = {
        summary: {
          totalTrackers: trackers.length,
          activeAlerts,
          avgSavings: savingsCount > 0 ? Math.round((totalSavingsPct / savingsCount) * 100) / 100 : null,
        },
        trackers: trackerStatuses,
        lastRun: state.lastRun,
      };

      return c.json(response);
    } catch (err) {
      console.error('[pricewatch] Status API error:', err);
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  // ── Tracker CRUD ──

  app.get('/api/trackers', async (c) => {
    try {
      const db = config.getD1(c);
      const trackers = await loadAllTrackers(db);
      return c.json({ trackers });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  app.get('/api/trackers/:id', async (c) => {
    try {
      const db = config.getD1(c);
      const tracker = await loadTracker(db, c.req.param('id'));
      if (!tracker) return c.json({ error: 'Tracker not found' }, 404);
      return c.json(tracker);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  app.post('/api/trackers', async (c) => {
    try {
      const db = config.getD1(c);
      const body = await c.req.json<Partial<TrackerConfig> & { id: string; name: string; url: string; extract: TrackerConfig['extract'] }>();
      if (!body.id || !body.name || !body.url || !body.extract) {
        return c.json({ error: 'id, name, url, and extract are required' }, 400);
      }
      await createTracker(db, body);
      return c.json({ ok: true, id: body.id }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  app.put('/api/trackers/:id', async (c) => {
    try {
      const db = config.getD1(c);
      const body = await c.req.json<Partial<TrackerConfig>>();
      const updated = await updateTracker(db, c.req.param('id'), body);
      if (!updated) return c.json({ error: 'Tracker not found or no changes' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  app.delete('/api/trackers/:id', async (c) => {
    try {
      const db = config.getD1(c);
      const deleted = await deleteTracker(db, c.req.param('id'));
      if (!deleted) return c.json({ error: 'Tracker not found' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  app.post('/api/trackers/:id/toggle', async (c) => {
    try {
      const db = config.getD1(c);
      const toggled = await toggleTracker(db, c.req.param('id'));
      if (!toggled) return c.json({ error: 'Tracker not found' }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  app.post('/api/trackers/:id/check', async (c) => {
    try {
      const db = config.getD1(c);
      const tracker = await loadTracker(db, c.req.param('id'));
      if (!tracker) return c.json({ error: 'Tracker not found' }, 404);

      const result = await fetchPrice(tracker, {
        timeoutMs: config.timeoutMs,
        userAgent: config.userAgent,
        cdpSecret: config.cdpSecret?.(c),
        workerUrl: config.workerUrl?.(c),
      });
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  app.post('/api/trackers/:id/reset-baseline', async (c) => {
    try {
      const bucket = config.getBucket(c);
      const state = await loadState(bucket, config.stateKey);
      const id = c.req.param('id');

      const trackerState = state.trackers[id];
      if (!trackerState) return c.json({ error: 'Tracker state not found' }, 404);

      // Reset baseline to current price
      trackerState.baselinePrice = trackerState.lastPrice;
      trackerState.lowestPrice = trackerState.lastPrice;
      trackerState.highestPrice = trackerState.lastPrice;

      const { saveState: save } = await import('../engine/state');
      await save(bucket, config.stateKey, state);

      return c.json({ ok: true, baselinePrice: trackerState.baselinePrice });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  app.get('/api/trackers/:id/history', async (c) => {
    try {
      const db = config.getD1(c);
      const id = c.req.param('id');
      const historyMap = await loadHistory(db, [id]);
      return c.json({ history: historyMap.get(id) ?? [] });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  // ── Alert Events ──

  app.get('/api/alerts', async (c) => {
    try {
      const db = config.getD1(c);
      const trackerId = c.req.query('tracker_id');
      const limit = c.req.query('limit') ? Number(c.req.query('limit')) : undefined;
      const events = await loadAlertEvents(db, { trackerId, limit });
      return c.json({ alerts: events });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  // ── Config Export/Import ──

  app.get('/api/config', async (c) => {
    try {
      const db = config.getD1(c);
      const trackers = await loadAllTrackers(db);
      return c.json({ trackers });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  app.put('/api/config', async (c) => {
    try {
      const db = config.getD1(c);
      const body = await c.req.json<{
        trackers?: Array<Partial<TrackerConfig> & { id: string; name: string; url: string; extract: TrackerConfig['extract'] }>;
      }>();

      if (!body.trackers) {
        return c.json({ error: 'trackers array required' }, 400);
      }

      const existing = await loadAllTrackers(db);
      const existingIds = new Set(existing.map((t) => t.id));
      const incomingIds = new Set(body.trackers.map((t) => t.id));

      // Delete trackers not in import
      for (const ex of existing) {
        if (!incomingIds.has(ex.id)) {
          // eslint-disable-next-line no-await-in-loop
          await deleteTracker(db, ex.id);
        }
      }

      // Create or update trackers
      for (const t of body.trackers) {
        if (existingIds.has(t.id)) {
          // eslint-disable-next-line no-await-in-loop
          await updateTracker(db, t.id, t);
        } else {
          // eslint-disable-next-line no-await-in-loop
          await createTracker(db, t);
        }
      }

      return c.json({ ok: true, synced: body.trackers.length });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  // ── Forecast (stub — posts to agent gateway) ──

  app.post('/api/forecast/:id', async (c) => {
    try {
      const db = config.getD1(c);
      const id = c.req.param('id');
      const tracker = await loadTracker(db, id);
      if (!tracker) return c.json({ error: 'Tracker not found' }, 404);

      const bucket = config.getBucket(c);
      const state = await loadState(bucket, config.stateKey);
      const trackerState = state.trackers[id];

      const historyMap = await loadHistory(db, [id]);
      const history = historyMap.get(id) ?? [];

      return c.json({
        tracker: {
          id: tracker.id,
          name: tracker.name,
          currency: tracker.currency,
          url: tracker.url,
        },
        state: trackerState ?? null,
        history,
        message: 'Post this data to the agent gateway at /api/price-forecast for Claude analysis',
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Unknown error' }, 500);
    }
  });

  return app;
}
