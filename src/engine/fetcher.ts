/**
 * Price fetcher — extracts prices via API calls or browser rendering
 *
 * Supports three extraction strategies:
 * - jsonPath: Fetch URL, parse JSON, resolve path
 * - selector: Browser rendering with CSS selector extraction
 * - evaluate: Browser rendering with JS expression evaluation
 */

import type { TrackerConfig, FetchResult } from '../types';

const MAX_BODY_SIZE = 64 * 1024;

interface FetchOptions {
  timeoutMs: number;
  userAgent: string;
  cdpSecret?: string;
  workerUrl?: string;
}

/**
 * Fetch the current price for a tracker
 */
export async function fetchPrice(
  tracker: TrackerConfig,
  options: FetchOptions,
): Promise<FetchResult> {
  try {
    if (tracker.type === 'browser' && tracker.extract.strategy !== 'jsonPath') {
      return await fetchBrowserPrice(tracker, options);
    }
    return await fetchApiPrice(tracker, options);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return {
      id: tracker.id,
      success: false,
      price: null,
      rawText: null,
      currency: tracker.currency,
      error: message,
    };
  }
}

/**
 * API-based price extraction: HTTP fetch + JSON path or text parsing
 */
async function fetchApiPrice(
  tracker: TrackerConfig,
  options: FetchOptions,
): Promise<FetchResult> {
  const method = tracker.method.toUpperCase();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);

  try {
    const headers: Record<string, string> = {
      'User-Agent': options.userAgent,
      ...tracker.headers,
    };

    const fetchOptions: RequestInit = {
      method,
      signal: controller.signal,
      redirect: 'follow',
      headers,
    };

    if (tracker.body && method !== 'GET' && method !== 'HEAD') {
      fetchOptions.body = tracker.body;
    }

    const response = await fetch(tracker.url, fetchOptions);
    clearTimeout(timer);

    if (!response.ok) {
      return {
        id: tracker.id,
        success: false,
        price: null,
        rawText: null,
        currency: tracker.currency,
        error: `HTTP ${response.status} ${response.statusText}`,
      };
    }

    const body = await readBodyCapped(response);

    if (tracker.extract.strategy === 'jsonPath') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        return {
          id: tracker.id,
          success: false,
          price: null,
          rawText: body.slice(0, 200),
          currency: tracker.currency,
          error: 'Response is not valid JSON',
        };
      }

      const extracted = resolveJsonPath(parsed, tracker.extract.path);
      if (extracted === undefined) {
        return {
          id: tracker.id,
          success: false,
          price: null,
          rawText: null,
          currency: tracker.currency,
          error: `JSON path "${tracker.extract.path}" not found`,
        };
      }

      const rawText = typeof extracted === 'string' ? extracted : JSON.stringify(extracted);
      const price = parsePrice(rawText);

      if (price === null) {
        return {
          id: tracker.id,
          success: false,
          price: null,
          rawText,
          currency: tracker.currency,
          error: `Could not parse price from "${rawText}"`,
        };
      }

      return {
        id: tracker.id,
        success: true,
        price,
        rawText,
        currency: tracker.currency,
        error: null,
      };
    }

    // For selector/evaluate on API type, try to extract from raw HTML/text
    const rawText = body.slice(0, 500);
    const price = parsePrice(body);

    return {
      id: tracker.id,
      success: price !== null,
      price,
      rawText,
      currency: tracker.currency,
      error: price === null ? 'Could not parse price from response' : null,
    };
  } catch (err) {
    clearTimeout(timer);
    const message = err instanceof Error ? err.message : 'Unknown error';
    const isTimeout = message.includes('abort');

    return {
      id: tracker.id,
      success: false,
      price: null,
      rawText: null,
      currency: tracker.currency,
      error: isTimeout ? `Timeout after ${options.timeoutMs}ms` : message,
    };
  }
}

/**
 * Browser-based price extraction via CDP
 */
async function fetchBrowserPrice(
  tracker: TrackerConfig,
  options: FetchOptions,
): Promise<FetchResult> {
  if (!options.workerUrl || !options.cdpSecret) {
    // Fall back to API extraction
    return fetchApiPrice(tracker, options);
  }

  const cdpUrl = `${options.workerUrl}/cdp?secret=${encodeURIComponent(options.cdpSecret)}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);

    // Use the CDP endpoint to navigate and extract
    const cdpPayload = {
      url: tracker.url,
      extract: tracker.extract,
    };

    const response = await fetch(cdpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cdpPayload),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!response.ok) {
      const text = await response.text();
      return {
        id: tracker.id,
        success: false,
        price: null,
        rawText: null,
        currency: tracker.currency,
        error: `CDP request failed: ${response.status} ${text.slice(0, 200)}`,
      };
    }

    const result = await response.json<{ text?: string; error?: string }>();

    if (result.error) {
      return {
        id: tracker.id,
        success: false,
        price: null,
        rawText: result.text ?? null,
        currency: tracker.currency,
        error: result.error,
      };
    }

    const rawText = result.text ?? '';
    const price = parsePrice(rawText);

    return {
      id: tracker.id,
      success: price !== null,
      price,
      rawText,
      currency: tracker.currency,
      error: price === null ? `Could not parse price from "${rawText}"` : null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    const isTimeout = message.includes('abort');

    // Fall back to API extraction on CDP failure
    if (!isTimeout) {
      console.warn(`[pricewatch] CDP extraction failed for ${tracker.name}, falling back to API:`, message);
      return fetchApiPrice(tracker, options);
    }

    return {
      id: tracker.id,
      success: false,
      price: null,
      rawText: null,
      currency: tracker.currency,
      error: `Timeout after ${options.timeoutMs}ms`,
    };
  }
}

/**
 * Parse a price from a string. Strips currency symbols, commas, whitespace.
 * Returns null if the string cannot be parsed as a valid non-negative number.
 */
export function parsePrice(text: string): number | null {
  if (!text) return null;

  // Convert to string if it's a number already
  const str = String(text).trim();

  // Try direct number parse first (handles "42.99", "0.0005", etc.)
  const direct = Number(str);
  if (!isNaN(direct) && direct >= 0) return direct;

  // Strip common currency symbols and whitespace
  const cleaned = str
    .replace(/[£€¥₹₩₿$NZDAUDUSDGBPEUR]/gi, '')
    .replace(/,/g, '')
    .replace(/\s/g, '')
    .trim();

  // Extract the first number-like pattern
  const match = cleaned.match(/(\d+\.?\d*)/);
  if (!match) return null;

  const price = parseFloat(match[1]);
  if (isNaN(price) || price < 0) return null;

  return price;
}

/**
 * Resolve a simple JSON path ($.foo.bar, $.items[0].id) against an object.
 * Returns undefined for missing paths.
 */
export function resolveJsonPath(obj: unknown, path: string): unknown {
  if (!path.startsWith('$')) return undefined;
  const rest = path.slice(1);
  if (rest === '' || rest === '.') return obj;

  const segments = rest.match(/\.([^.[]+)|\[(\d+)]/g);
  if (!segments) return undefined;

  let current: unknown = obj;
  for (const seg of segments) {
    if (current === null || current === undefined) return undefined;
    if (seg.startsWith('[')) {
      const index = parseInt(seg.slice(1, -1), 10);
      if (!Array.isArray(current)) return undefined;
      if (index < 0 || index >= current.length) return undefined;
      current = current[index];
    } else {
      const key = seg.slice(1);
      if (typeof current !== 'object') return undefined;
      current = (current as Record<string, unknown>)[key];
    }
  }
  return current;
}

async function readBodyCapped(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';

  const chunks: Uint8Array[] = [];
  let totalSize = 0;

  while (totalSize < MAX_BODY_SIZE) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    totalSize += value.length;
  }

  reader.releaseLock();
  const decoder = new TextDecoder();
  return chunks.map((c) => decoder.decode(c, { stream: true })).join('') + decoder.decode();
}
