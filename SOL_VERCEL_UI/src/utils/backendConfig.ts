const STORAGE_KEY = 'sol_backend_url';
const CHANGE_EVENT = 'sol-backend-changed';

function normalizeBaseUrl(raw: string): string {
  let clean = String(raw || '').trim();
  if (!clean || /[\s\u0000-\u001F\u007F]/.test(clean)) return '';
  if (/^(javascript|data|vbscript|file|about|blob):/i.test(clean)) {
    return '';
  }
  if (!/^https?:\/\//i.test(clean)) {
    const isLocal =
      clean.startsWith('localhost') ||
      clean.startsWith('127.') ||
      clean.startsWith('192.168.') ||
      clean.startsWith('10.') ||
      clean.endsWith('.local') ||
      clean.includes('.local:');
    clean = `${isLocal ? 'http://' : 'https://'}${clean}`;
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    if (parsed.username || parsed.password) {
      return '';
    }
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

export function bootstrapBackendFromQuery(): void {
  if (typeof window === 'undefined') return;
  try {
    const params = new URLSearchParams(window.location.search);
    const paramBackend = params.get('backend');
    if (paramBackend !== null) {
      const normalized = normalizeBaseUrl(paramBackend);
      if (normalized) {
        localStorage.setItem(STORAGE_KEY, normalized);
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage/URL errors
  }
}

export function getBackendBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    const stored = normalizeBaseUrl(localStorage.getItem(STORAGE_KEY) || '');
    if (stored) return stored;
  } catch {
    // Ignore storage read errors
  }
  const envUrl = normalizeBaseUrl((import.meta as { env?: Record<string, string> })?.env?.VITE_BACKEND_URL || '');
  return envUrl;
}

export function setBackendBaseUrl(url: string): string {
  const normalized = normalizeBaseUrl(url);
  if (typeof window !== 'undefined') {
    try {
      if (normalized) {
        localStorage.setItem(STORAGE_KEY, normalized);
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
      window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: normalized }));
    } catch {
      // Ignore
    }
  }
  return normalized;
}

export function clearBackendBaseUrl(): void {
  setBackendBaseUrl('');
}

export function isHostedUiOnlyOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  if (host.endsWith('.vercel.app') || host.endsWith('.netlify.app') || host.endsWith('.pages.dev')) {
    return true;
  }
  const configured = getBackendBaseUrl();
  return Boolean(configured && configured !== window.location.origin);
}

export function resolveBackendUrl(pathOrUrl: string): string {
  if (!pathOrUrl) return pathOrUrl;
  const trimmed = pathOrUrl.trim();
  if (/^(https?:\/\/|wss?:\/\/|blob:)/i.test(trimmed)) {
    return trimmed;
  }
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(trimmed)) {
    return trimmed;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(trimmed)) {
    return '';
  }
  const base = getBackendBaseUrl();
  if (!base) return trimmed;
  const rel = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${base}${rel}`;
}

export function resolveWebSocketUrl(wsPath: string): string {
  const rel = wsPath.startsWith('/') ? wsPath : `/${wsPath}`;
  const base = getBackendBaseUrl();
  if (base) {
    try {
      const parsed = new URL(base);
      const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${parsed.host}${rel}`;
    } catch {
      // Fall through to window.location
    }
  }
  if (typeof window !== 'undefined') {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}${rel}`;
  }
  return `ws://localhost:3000${rel}`;
}

export function subscribeBackendChange(cb: (url: string) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (e: Event) => {
    cb((e as CustomEvent<string>).detail ?? getBackendBaseUrl());
  };
  window.addEventListener(CHANGE_EVENT, handler);
  return () => window.removeEventListener(CHANGE_EVENT, handler);
}

let routingInstalled = false;

function safeOverrideWindowProp(key: string, value: unknown): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const desc = Object.getOwnPropertyDescriptor(window, key);
    if (desc && desc.configurable === false && !desc.writable) {
      return false;
    }
    Object.defineProperty(window, key, {
      configurable: true,
      writable: true,
      enumerable: desc ? desc.enumerable : true,
      value,
    });
    return true;
  } catch {
    try {
      (window as unknown as Record<string, unknown>)[key] = value;
      return true;
    } catch {
      return false;
    }
  }
}

export function installBackendRouting(): void {
  if (typeof window === 'undefined' || routingInstalled) return;
  routingInstalled = true;
  bootstrapBackendFromQuery();

  const nativeFetch = window.fetch.bind(window);
  const routedFetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const base = getBackendBaseUrl();
    if (base) {
      if (typeof input === 'string') {
        if (input.startsWith('/api/') || input === '/api' || input.startsWith('/ws/')) {
          return nativeFetch(`${base}${input}`, init);
        }
      } else if (input instanceof URL) {
        if (input.origin === window.location.origin && (input.pathname.startsWith('/api/') || input.pathname.startsWith('/ws/'))) {
          return nativeFetch(`${base}${input.pathname}${input.search}`, init);
        }
      } else if (typeof Request !== 'undefined' && input instanceof Request) {
        try {
          const parsed = new URL(input.url, window.location.origin);
          if (parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/')) {
            const rewrittenReq = new Request(`${base}${parsed.pathname}${parsed.search}`, input);
            return nativeFetch(rewrittenReq, init);
          }
        } catch {
          // Ignore malformed request URL
        }
      }
    }
    return nativeFetch(input, init);
  }) as typeof window.fetch;
  safeOverrideWindowProp('fetch', routedFetch);

  const NativeWebSocket = window.WebSocket;
  class SolRoutedWebSocket extends NativeWebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      let targetUrl = String(url);
      const base = getBackendBaseUrl();
      if (base) {
        try {
          const parsed = new URL(targetUrl, window.location.href);
          if (
            (parsed.host === window.location.host || !targetUrl.includes('://')) &&
            parsed.pathname.startsWith('/ws/')
          ) {
            const wsBase = resolveWebSocketUrl(parsed.pathname + parsed.search);
            targetUrl = wsBase;
          }
        } catch {
          if (targetUrl.startsWith('/ws/')) {
            targetUrl = resolveWebSocketUrl(targetUrl);
          }
        }
      }
      super(targetUrl, protocols);
    }
  }
  safeOverrideWindowProp('WebSocket', SolRoutedWebSocket as unknown as typeof WebSocket);
}

export async function testBackendConnection(candidateUrl: string): Promise<{
  ok: boolean;
  normalizedUrl: string;
  latencyMs?: number;
  error?: string;
  networkInfo?: {
    platform?: string;
    mdnsHost?: string;
    ips?: string[];
    publicUrl?: string | null;
    httpPort?: number;
    httpsPort?: number;
    esp32Online?: boolean;
    geminiConfigured?: boolean;
  };
}> {
  const normalizedUrl = normalizeBaseUrl(candidateUrl);
  if (!normalizedUrl) {
    return { ok: false, normalizedUrl: '', error: 'Enter your laptop URL (e.g. https://xxxx.trycloudflare.com).' };
  }

  if (typeof window !== 'undefined' && window.location.protocol === 'https:' && normalizedUrl.startsWith('http://')) {
    return {
      ok: false,
      normalizedUrl,
      error:
        'Browser security blocks HTTP from an HTTPS Vercel site. Paste your laptop HTTPS tunnel URL (https://...trycloudflare.com) or https://<LAN_IP>:3443.',
    };
  }

  const startedAt = performance.now();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(`${normalizedUrl}/api/network-info`, {
      method: 'GET',
      signal: controller.signal,
    });
    window.clearTimeout(timer);
    if (!res.ok) {
      return { ok: false, normalizedUrl, error: `Backend returned HTTP ${res.status}` };
    }
    const info = await res.json();
    return {
      ok: true,
      normalizedUrl,
      latencyMs: Math.round(performance.now() - startedAt),
      networkInfo: info,
    };
  } catch (err) {
    window.clearTimeout(timer);
    const msg = (err as Error)?.name === 'AbortError' ? 'Connection timed out (5s).' : (err as Error)?.message || 'Network error';
    return {
      ok: false,
      normalizedUrl,
      error: `${msg} Ensure start-windows.bat or ./start-linux.sh is running on your laptop.`,
    };
  }
}
