/**
 * CentralGrantsList — the person's "Always allow" grants (Dec 4 2026, server/mcp/grants.ts), under Settings →
 * ADVANCED → Central sessions. Each row is one central allowed one tool without a card; Remove takes it back, and
 * that central asks again next time. Hidden when there are none, or when /api/mcp is not here (central sessions off,
 * or another device: 404).
 *
 *   Always allowed
 *   Global Content Creation Central · session_close        [Remove]
 */
import { useCallback, useEffect, useState } from 'react';
import Button from '@/components/ui/Button';
import { showToast } from '@/components/ui/ToastContainer';
import styles from '@/styles/modules/Settings.module.css';

export interface CentralGrantRow {
  centralId: string;
  tool: string;
  centralName: string | null;
  grantedAt: number;
}

const ENDPOINT = '/api/mcp/grants';

function parseGrants(raw: unknown): CentralGrantRow[] {
  const rows = (raw as { grants?: unknown })?.grants;
  if (!Array.isArray(rows)) return [];
  return rows.filter(
    (g): g is CentralGrantRow => !!g && typeof g.centralId === 'string' && typeof g.tool === 'string' && typeof g.grantedAt === 'number',
  ).map((g) => ({ ...g, centralName: typeof g.centralName === 'string' ? g.centralName : null }));
}

export default function CentralGrantsList() {
  const [grants, setGrants] = useState<CentralGrantRow[]>([]);
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(ENDPOINT)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) setGrants(parseGrants(data));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const remove = useCallback(async (g: CentralGrantRow) => {
    const key = `${g.centralId}:${g.tool}`;
    setRemoving(key);
    try {
      const res = await fetch(ENDPOINT, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ centralId: g.centralId, tool: g.tool }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setGrants((now) => now.filter((x) => !(x.centralId === g.centralId && x.tool === g.tool)));
    } catch {
      showToast('Couldn’t remove that grant. Try again.', 'error');
    } finally {
      setRemoving(null);
    }
  }, []);

  if (grants.length === 0) return null;
  return (
    <div className={styles.grantList} data-testid="central-grants">
      <h5 className={styles.grantHeading}>Always allowed</h5>
      <ul className={styles.grantRows}>
        {grants.map((g) => {
          const key = `${g.centralId}:${g.tool}`;
          const who = g.centralName || `Central ${g.centralId.slice(0, 8)}`;
          return (
            <li key={key} className={styles.grantRow}>
              <span className={styles.grantText}>
                {who} · <code>{g.tool}</code>
              </span>
              <Button
                size="sm"
                disabled={removing === key}
                onClick={() => void remove(g)}
                aria-label={`Remove: ${who} may use ${g.tool} without asking`}
              >
                Remove
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
