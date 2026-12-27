import { useCallback, useEffect, useState } from 'react';
import type { AgentEvent } from '../../src/agent/agent';
import type { Commerce } from '../../src/domain/commerce';

export type Cart = Awaited<ReturnType<Commerce['viewCart']>>;
export type Preview = Awaited<ReturnType<Commerce['preview']>>;
export type Order = Awaited<ReturnType<Commerce['track']>>;
export type Results = Awaited<ReturnType<Commerce['search']>>;
export type Menu = Awaited<ReturnType<Commerce['menu']>>;
export type { AgentEvent };

export class ApiError extends Error { constructor(readonly code: string, message: string) { super(message); } }

let token: string | null = null;
try { token = localStorage.getItem('token'); } catch { /* storage blocked: session lasts until reload */ }
export const signedIn = () => token !== null;
export function setToken(t: string | null) {
  token = t;
  try { if (t) localStorage.setItem('token', t); else localStorage.removeItem('token'); } catch { /* ignore */ }
}

async function request(path: string, init: RequestInit = {}) {
  const res = await fetch(`/api${path}`, { ...init, headers: {
    'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  if (res.status === 401 && token) { setToken(null); location.hash = '#/login'; }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(body.code ?? 'ERROR', body.message ?? 'Could not reach the server');
  }
  return res;
}
export async function api<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const res = await request(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export async function chat(message: string, conversationId: string | undefined, on: (e: AgentEvent) => void) {
  const res = await request('/chat', { method: 'POST', body: JSON.stringify({ message, conversationId }) });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    const parts = (buffer + value).split('\n\n');
    buffer = parts.pop()!;
    for (const p of parts) on(JSON.parse(p.slice(6)));
  }
}

/** Load on mount, optionally repeat, and expose a manual reload. */
export function useLoad<T>(path: string, everyMs?: number) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const reload = useCallback(() => api<T>(path).then((d) => { setData(d); setError(''); }, (e) => setError(e.message)), [path]);
  useEffect(() => {
    void reload();
    if (!everyMs) return;
    const t = setInterval(reload, everyMs);
    return () => clearInterval(t);
  }, [reload, everyMs]);
  return { data, error, reload };
}
export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;
