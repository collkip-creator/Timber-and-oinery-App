let memoryToken: string | null = null;
let memoryOwnerToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export function setOwnerToken(token: string | null): void {
  memoryOwnerToken = token;
}

export function getOwnerToken(): string | null {
  return memoryOwnerToken;
}

let tauriBackendPort = 3000;

export interface TauriBackendDiagnostics {
  port: number;
  nodeExe: string;
  nodeExists: boolean;
  serverEntry: string;
  serverExists: boolean;
  dataDir: string;
  logPath: string;
  spawnError: string;
  processExited: string | null;
  logTail: string;
}

export function isTauriDesktop(): boolean {
  if (typeof window === 'undefined') return false;
  const proto = window.location.protocol;
  const host = window.location.hostname;
  return (
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) ||
    proto === 'tauri:' ||
    host === 'tauri.localhost' ||
    host.endsWith('.tauri.localhost')
  );
}

export async function syncTauriBackendDiagnostics(): Promise<TauriBackendDiagnostics | null> {
  if (typeof window === 'undefined') return null;
  const internals = (
    window as unknown as {
      __TAURI_INTERNALS__?: {
        invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
      };
    }
  ).__TAURI_INTERNALS__;
  if (!internals?.invoke) return null;
  try {
    const info = await internals.invoke<TauriBackendDiagnostics>('get_backend_info');
    if (info && typeof info.port === 'number' && info.port > 0) {
      tauriBackendPort = info.port;
    }
    return info;
  } catch {
    return null;
  }
}

export function getTauriBackendPort(): number {
  return tauriBackendPort;
}

export async function openDesktopBrowserUrl(url: string): Promise<void> {
  const internals =
    typeof window !== 'undefined'
      ? (
          window as unknown as {
            __TAURI_INTERNALS__?: {
              invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
            };
          }
        ).__TAURI_INTERNALS__
      : undefined;

  if (internals?.invoke) {
    try {
      await internals.invoke('open_external_url', { url });
      return;
    } catch {
      // Fall through to local backend launcher (e.g. older Tauri binary)
    }
  }

  await apiFetch('/api/system/open-browser', {
    method: 'POST',
    body: JSON.stringify({ url }),
  });
}

export function resolveApiUrl(path: string): string {
  if (path.startsWith('/api') && isTauriDesktop()) {
    return `http://127.0.0.1:${tauriBackendPort}${path}`;
  }
  return path;
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit & { rawBody?: boolean; ownerAuth?: boolean } = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.headers) {
    Object.assign(headers, options.headers as Record<string, string>);
  }
  if (memoryToken) {
    headers['Authorization'] = `Bearer ${memoryToken}`;
  }
  if (options.ownerAuth && memoryOwnerToken) {
    headers['X-Owner-Authorization'] = `Bearer ${memoryOwnerToken}`;
  }
  if (!options.rawBody && options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(resolveApiUrl(path), {
    ...options,
    headers,
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errData = (await res.json()) as { error?: string };
      if (errData?.error) message = errData.error;
    } catch {
      // ignore non-json
    }
    throw new Error(message);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

export function formatKes(amount: number | string | null | undefined): string {
  const num = Number(amount ?? 0);
  return `KES ${num.toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatNum(val: number | string | null | undefined, decimals = 2): string {
  const num = Number(val ?? 0);
  return num.toLocaleString('en-KE', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>): void {
  const escape = (cell: string | number | null | undefined) => {
    const s = String(cell ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const csv = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function isSafeImageDataUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value);
}
