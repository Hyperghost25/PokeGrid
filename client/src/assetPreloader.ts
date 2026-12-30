export const ASSET_CACHE_NAME = 'pokegrid-assets-v1';

export interface PreloadProgress {
  loaded: number;
  total: number;
  pct: number;
  done: boolean;
  swReady: boolean;
  error?: string;
}

export async function registerServiceWorker(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return Boolean(reg);
  } catch {
    return false;
  }
}

export async function preloadEventAssets(
  onProgress: (p: PreloadProgress) => void
): Promise<PreloadProgress> {
  const swReady = await registerServiceWorker();
  let urls: string[] = ['/world.json', '/data/firered_db.json', '/wasm/firered.wasm'];
  try {
    const res = await fetch('/api/asset-manifest', { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as { ok?: boolean; assets?: string[] };
      if (Array.isArray(data.assets) && data.assets.length > 0) {
        urls = data.assets;
      }
    }
  } catch {
    // Fall back to core trio if offline or manifest endpoint unreachable
  }

  const total = urls.length;
  let loaded = 0;
  onProgress({ loaded: 0, total, pct: 0, done: false, swReady });

  let cache: Cache | null = null;
  if (typeof caches !== 'undefined') {
    try {
      cache = await caches.open(ASSET_CACHE_NAME);
    } catch {
      cache = null;
    }
  }

  const concurrency = 6;
  let cursor = 0;
  const worker = async () => {
    while (cursor < urls.length) {
      const url = urls[cursor++];
      try {
        if (cache) {
          const hit = await cache.match(url);
          if (!hit) {
            const resp = await fetch(url);
            if (resp.ok) await cache.put(url, resp.clone());
          }
        } else {
          await fetch(url);
        }
      } catch {
        // Keep preloading remaining assets; individual misses retry live later
      } finally {
        loaded += 1;
        onProgress({
          loaded,
          total,
          pct: Math.round((loaded / Math.max(1, total)) * 100),
          done: loaded >= total,
          swReady,
        });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, () => worker()));
  const finalProgress: PreloadProgress = {
    loaded,
    total,
    pct: 100,
    done: true,
    swReady,
  };
  onProgress(finalProgress);
  return finalProgress;
}
