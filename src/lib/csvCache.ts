import Papa from 'papaparse';

const cache = new Map<string, { data: any; timestamp: number }>();
const inFlight = new Map<string, Promise<any>>();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

function isValidCsvText(text: string): boolean {
  const trimmed = (text || '').trim();
  if (!trimmed) return false;
  // Reject HTML error/redirect pages from proxies or Google Sheets
  if (/^(<!doctype\s+html|<html[\s>])/i.test(trimmed)) return false;
  return true;
}

function appendCacheBuster(url: string, ts: number): string {
  const clean = url.replace(/([?&])(t|_t)=\d+/g, '$1').replace(/[?&]$/, '');
  return clean.includes('?') ? `${clean}&t=${ts}` : `${clean}?t=${ts}`;
}

export function clearCsvCache(urlPrefix?: string): void {
  if (!urlPrefix) {
    cache.clear();
    return;
  }
  for (const key of cache.keys()) {
    if (key.startsWith(urlPrefix)) {
      cache.delete(key);
    }
  }
}

export async function fetchAndParseCSV<T = any>(
  url: string,
  forceFresh = false,
  directFallbackUrl?: string
): Promise<T[]> {
  const baseUrl = url.split('&t=')[0].split('?t=')[0];

  const now = Date.now();
  if (!forceFresh && cache.has(baseUrl)) {
    const cached = cache.get(baseUrl)!;
    if (now - cached.timestamp < CACHE_TTL && Array.isArray(cached.data) && cached.data.length > 0) {
      console.log(`[CSV Cache Hit] ${baseUrl}`);
      return cached.data;
    }
  }

  if (!forceFresh && inFlight.has(baseUrl)) {
    console.log(`[CSV Cache Coalescing] ${baseUrl}`);
    return inFlight.get(baseUrl)! as Promise<T[]>;
  }

  console.log(`[CSV Fetch${forceFresh ? ' FRESH' : ''}] ${baseUrl}`);
  const fetchUrl = appendCacheBuster(baseUrl, now);

  const promise = (async () => {
    try {
      let text = '';
      let fetchedOk = false;

      try {
        const res = await fetch(fetchUrl, {
          cache: 'no-store',
          headers: {
            'Cache-Control': 'no-cache, no-store',
            Pragma: 'no-cache',
          },
        });
        if (res.ok) {
          const candidate = await res.text();
          if (isValidCsvText(candidate)) {
            text = candidate;
            fetchedOk = true;
          } else {
            console.warn(`[CSV Fetch] Invalid/empty proxy payload for ${baseUrl}`);
          }
        }
      } catch (err) {
        console.warn(`[CSV Fetch] Primary proxy error for ${baseUrl}:`, err);
      }

      if (!fetchedOk && directFallbackUrl) {
        console.warn(`[CSV Fetch] Trying direct fallback ${directFallbackUrl}`);
        const fbUrl = appendCacheBuster(directFallbackUrl, Date.now());
        const fbRes = await fetch(fbUrl, { cache: 'no-store' });
        if (!fbRes.ok) {
          throw new Error(`Failed to fetch CSV (fallback HTTP ${fbRes.status})`);
        }
        const fbText = await fbRes.text();
        if (!isValidCsvText(fbText)) {
          throw new Error('Data CSV dari Google Sheets kosong atau tidak valid');
        }
        text = fbText;
        fetchedOk = true;
      }

      if (!fetchedOk) {
        throw new Error(`Failed to fetch valid CSV from ${baseUrl}`);
      }

      const parsed = Papa.parse<T>(text, { skipEmptyLines: true });
      const data = parsed.data;
      if (data.length > 0) {
        cache.set(baseUrl, { data, timestamp: Date.now() });
      }
      return data;
    } finally {
      if (!forceFresh) {
        inFlight.delete(baseUrl);
      }
    }
  })();

  if (!forceFresh) {
    inFlight.set(baseUrl, promise);
  }
  return promise;
}
