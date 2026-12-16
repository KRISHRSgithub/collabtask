let token = "";
let refreshing: Promise<boolean> | null = null;

export const refresh = () =>
  (refreshing ??= fetch("/api/auth/refresh", { method: "POST" })
    .then(async (r) => { if (r.ok) token = (await r.json()).accessToken; return r.ok; })
    .finally(() => (refreshing = null)));

export async function api<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const r = await fetch("/api" + path, {
    ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...init.headers },
  });
  if (r.status === 401 && retry && !path.startsWith("/auth") && (await refresh())) return api<T>(path, init, false);
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? "Request failed");
  const data = r.status === 204 ? null : await r.json();
  if (data?.accessToken) token = data.accessToken;
  return data as T;
}
