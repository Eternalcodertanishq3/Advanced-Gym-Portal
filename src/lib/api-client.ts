export const API_ROUTES = {
  HEALTH: "/api/health",
  EXPORT: "/api/export",
  UPLOAD: "/api/upload",
  PUSHER_AUTH: "/api/pusher/auth",
};

export async function fetcher<T>(url: string, init?: RequestInit): Promise<T> {
  if (!url.startsWith("/")) {
    throw new Error("Invalid API route: relative paths only");
  }
  const res = await fetch(url, {
    ...init,
    signal: init?.signal ?? AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`API Error (${res.status}): ${res.statusText || "Request failed"}`);
  }
  return res.json();
}
