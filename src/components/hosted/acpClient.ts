export async function acpCall(body: Record<string, unknown>) {
  const res = await fetch('/api/workspace/acp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(body.action === 'start' ? 50000 : 12000),
  });
  if (!res.ok) throw Error(String(res.status));
  return res.status === 204 ? null : await res.json();
}
