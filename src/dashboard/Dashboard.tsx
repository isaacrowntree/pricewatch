import { useState, useEffect, useCallback } from 'react';
import './Dashboard.css';

const REFRESH_INTERVAL = 60_000;
const MAX_HISTORY = 288;

interface PriceHistoryEntry {
  timestamp: string;
  price: number;
  error: string | null;
}

interface TrackerStatus {
  id: string;
  name: string;
  type: string;
  url: string;
  currency: string;
  tags: string[];
  status: string;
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

interface StatusResponse {
  summary: {
    totalTrackers: number;
    activeAlerts: number;
    avgSavings: number | null;
  };
  trackers: TrackerStatus[];
  lastRun: string | null;
}

function statusLabel(status: string): string {
  switch (status) {
    case 'tracking': return 'Tracking';
    case 'alerted': return 'Alert';
    case 'error': return 'Error';
    default: return 'Unknown';
  }
}

function statusColor(status: string): string {
  switch (status) {
    case 'tracking': return '#4ade80';
    case 'alerted': return '#fbbf24';
    case 'error': return '#ef4444';
    default: return '#6b7280';
  }
}

function statusBgColor(status: string): string {
  switch (status) {
    case 'tracking': return 'rgba(74, 222, 128, 0.25)';
    case 'alerted': return 'rgba(251, 191, 36, 0.25)';
    case 'error': return 'rgba(239, 68, 68, 0.25)';
    default: return 'rgba(107, 114, 128, 0.25)';
  }
}

function priceChangeColor(current: number | null, baseline: number | null): string {
  if (current === null || baseline === null || baseline === 0) return '#94a3b8';
  if (current < baseline) return '#4ade80'; // Drop = good (green)
  if (current > baseline) return '#ef4444'; // Rise = bad (red)
  return '#94a3b8'; // Stable
}

function priceChangeArrow(current: number | null, baseline: number | null): string {
  if (current === null || baseline === null || baseline === 0) return '';
  if (current < baseline) return ' \u2193'; // Down arrow
  if (current > baseline) return ' \u2191'; // Up arrow
  return '';
}

function formatPrice(price: number | null, currency: string): string {
  if (price === null) return '--';
  return `${currency} ${price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatTimeShort(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function timeAgo(iso: string | null): string {
  if (!iso) return 'Never';
  const seconds = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export function Dashboard() {
  const [data, setData] = useState<StatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch('./api/status');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const status = await res.json();
      setData(status);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load price tracking status');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
    const interval = setInterval(fetchData, REFRESH_INTERVAL);
    return () => clearInterval(interval);
  }, [fetchData]);

  if (loading) {
    return (
      <div className="pw-loading">
        <div className="pw-spinner" />
        <p>Loading price tracking status...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="pw-error-banner">
        <span>{error}</span>
        <button className="pw-btn" onClick={() => { setError(null); fetchData(); }}>
          Retry
        </button>
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="pw-page">
      <HeroSection
        summary={data.summary}
        lastRun={data.lastRun}
        onRefresh={fetchData}
      />
      <div className="pw-trackers-grid">
        {data.trackers.map((tracker) => (
          <TrackerCard key={tracker.id} tracker={tracker} />
        ))}
      </div>
      {data.trackers.length === 0 && (
        <div className="pw-empty">
          <p>No price trackers configured.</p>
        </div>
      )}
    </div>
  );
}

function HeroSection({
  summary,
  lastRun,
  onRefresh,
}: {
  summary: StatusResponse['summary'];
  lastRun: string | null;
  onRefresh: () => void;
}) {
  const hasAlerts = summary.activeAlerts > 0;
  const heroClass = hasAlerts ? 'pw-hero pw-hero-alerted' : 'pw-hero pw-hero-tracking';

  return (
    <div className={heroClass}>
      <div className="pw-hero-left">
        <div className="pw-hero-status-row">
          <span className={`pw-dot ${hasAlerts ? 'pw-dot-alerted' : 'pw-dot-tracking'}`} style={{ width: 12, height: 12 }} />
          <h1 className="pw-hero-title">
            {hasAlerts ? 'Price Alerts Active' : 'All Prices Tracked'}
          </h1>
        </div>
        <div className="pw-hero-meta">
          <span className="pw-hero-stat">
            {summary.totalTrackers} item{summary.totalTrackers !== 1 ? 's' : ''} tracked
          </span>
          {summary.activeAlerts > 0 && (
            <span className="pw-hero-stat pw-hero-alert-count">
              {summary.activeAlerts} alert{summary.activeAlerts !== 1 ? 's' : ''}
            </span>
          )}
          {summary.avgSavings !== null && (
            <span className="pw-hero-stat pw-hero-savings">
              Avg savings: {summary.avgSavings}%
            </span>
          )}
          {lastRun && (
            <span className="pw-hero-stat">
              Last run: {timeAgo(lastRun)}
            </span>
          )}
        </div>
      </div>
      <button className="pw-btn" onClick={onRefresh}>Refresh</button>
    </div>
  );
}

function TrackerCard({ tracker }: { tracker: TrackerStatus }) {
  const history = padHistory(tracker.history);
  const prices = history.filter((h): h is PriceHistoryEntry => h !== null).map((h) => h.price);
  const maxPrice = prices.length > 0 ? Math.max(...prices) : 1;
  const minPrice = prices.length > 0 ? Math.min(...prices) : 0;
  const priceRange = maxPrice - minPrice || 1;

  return (
    <div className="pw-card">
      <div className="pw-card-header">
        <div className="pw-card-header-left">
          <span className={`pw-dot pw-dot-${tracker.status}`} />
          <h3 className="pw-card-name">{tracker.name}</h3>
        </div>
        <div className="pw-card-header-right">
          <span className="pw-currency-badge">{tracker.currency}</span>
          <span className={`pw-status-badge pw-status-${tracker.status}`}>
            {statusLabel(tracker.status)}
          </span>
        </div>
      </div>

      <div className="pw-price-display">
        <span
          className="pw-current-price"
          style={{ color: priceChangeColor(tracker.currentPrice, tracker.baselinePrice) }}
        >
          {formatPrice(tracker.currentPrice, tracker.currency)}
          <span className="pw-price-arrow">
            {priceChangeArrow(tracker.currentPrice, tracker.baselinePrice)}
          </span>
        </span>
      </div>

      <div className="pw-stats-row">
        <div className="pw-stat">
          <span className="pw-stat-label">Low</span>
          <span className="pw-stat-value">{formatPrice(tracker.lowestPrice, tracker.currency)}</span>
        </div>
        <div className="pw-stat">
          <span className="pw-stat-label">High</span>
          <span className="pw-stat-value">{formatPrice(tracker.highestPrice, tracker.currency)}</span>
        </div>
        <div className="pw-stat">
          <span className="pw-stat-label">Baseline</span>
          <span className="pw-stat-value">{formatPrice(tracker.baselinePrice, tracker.currency)}</span>
        </div>
      </div>

      <div className="pw-viz">
        <div className="pw-viz-label">Price (24h)</div>
        <PriceSparkline
          history={history}
          minPrice={minPrice}
          priceRange={priceRange}
          alertBelow={tracker.alerts.below}
          alertAbove={tracker.alerts.above}
          maxPrice={maxPrice}
        />
      </div>

      <div className="pw-card-footer">
        <div className="pw-card-footer-left">
          <span className="pw-footer-item pw-footer-muted">{timeAgo(tracker.lastCheck)}</span>
        </div>
        <div className="pw-card-tags">
          {tracker.tags.map((tag) => (
            <span key={tag} className="pw-tag">{tag}</span>
          ))}
        </div>
      </div>

      {tracker.lastError && tracker.status === 'error' && (
        <div className="pw-card-error">{tracker.lastError}</div>
      )}
    </div>
  );
}

function padHistory(history: PriceHistoryEntry[]): (PriceHistoryEntry | null)[] {
  if (history.length >= MAX_HISTORY) return history.slice(-MAX_HISTORY);
  const padding: null[] = Array.from({ length: MAX_HISTORY - history.length }, () => null);
  return [...padding, ...history];
}

function PriceSparkline({
  history,
  minPrice,
  priceRange,
  alertBelow,
  alertAbove,
  maxPrice,
}: {
  history: (PriceHistoryEntry | null)[];
  minPrice: number;
  priceRange: number;
  alertBelow: number | null;
  alertAbove: number | null;
  maxPrice: number;
}) {
  const [tooltip, setTooltip] = useState<{ x: number; entry: PriceHistoryEntry } | null>(null);

  // Calculate alert threshold line positions (as % from bottom)
  const belowPct = alertBelow !== null ? ((alertBelow - minPrice) / priceRange) * 100 : null;
  const abovePct = alertAbove !== null ? ((alertAbove - minPrice) / priceRange) * 100 : null;

  return (
    <div className="pw-sparkline-container">
      <div className="pw-sparkline-bar">
        {/* Alert threshold lines */}
        {belowPct !== null && belowPct >= 0 && belowPct <= 100 && (
          <div className="pw-threshold-line pw-threshold-below" style={{ bottom: `${belowPct}%` }} />
        )}
        {abovePct !== null && abovePct >= 0 && abovePct <= 100 && (
          <div className="pw-threshold-line pw-threshold-above" style={{ bottom: `${abovePct}%` }} />
        )}

        {history.map((entry, i) => {
          const height = entry
            ? Math.max(((entry.price - minPrice) / priceRange) * 100, 2)
            : 0;
          const hasError = entry?.error !== null;
          return (
            <div
              key={i}
              className="pw-sparkline-segment"
              onMouseEnter={(e) => {
                if (entry) {
                  const rect = (e.target as HTMLElement).getBoundingClientRect();
                  const container = (e.target as HTMLElement).parentElement!.getBoundingClientRect();
                  setTooltip({ x: rect.left - container.left + rect.width / 2, entry });
                }
              }}
              onMouseLeave={() => setTooltip(null)}
            >
              <div
                className="pw-sparkline-fill"
                style={{
                  height: `${height}%`,
                  backgroundColor: entry
                    ? hasError ? '#ef4444' : '#6366f1'
                    : 'transparent',
                }}
              />
            </div>
          );
        })}
      </div>
      {tooltip && (
        <div className="pw-tooltip" style={{ left: `${tooltip.x}px` }}>
          <span className="pw-tooltip-price">${tooltip.entry.price.toFixed(2)}</span>
          <span className="pw-tooltip-time">{formatTimeShort(tooltip.entry.timestamp)}</span>
        </div>
      )}
      <div className="pw-sparkline-labels">
        <span>24h ago</span>
        <span>Now</span>
      </div>
    </div>
  );
}
