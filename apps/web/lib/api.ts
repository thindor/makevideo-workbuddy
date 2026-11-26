export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? 'http://localhost:3001/api/v1';

function readCsrfToken(): string {
  if (typeof document === 'undefined') {
    return '';
  }
  return document.cookie
    .split('; ')
    .find((item) => item.startsWith('mv_csrf='))
    ?.split('=')[1] ?? '';
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    headers.set('x-csrf-token', readCsrfToken());
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    method,
    headers,
    credentials: 'include',
  });

  const text = await response.text();
  const body = text ? (JSON.parse(text) as T & { code?: string; message?: string }) : undefined;
  if (!response.ok) {
    throw new Error(body?.message ?? `Request failed with ${response.status}`);
  }
  return body as T;
}
