export async function api(path, session, body, method = body ? 'POST' : 'GET') {
  const r = await fetch((import.meta.env.VITE_API_URL || '') + path, {
    method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
    body: body ? JSON.stringify(body) : undefined });
  return r.json().catch(() => ({ error: 'Network error' }));
}
