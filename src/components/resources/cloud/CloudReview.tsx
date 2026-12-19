/**
 * CloudReview — the "Save to cloud" review (AASC-62): what will be saved, what can't be (and
 * why), and the OK memory files need. Blocked resources are left out, never guessed at.
 * Dec 18 2026: a "possible secret" refusal lists its lines with a "Not a secret" box each; once all are
 * ticked, "Not a secret — save it" keeps those answers and reviews again (notSecret.ts on the server).
 */
import { useState } from 'react';
import Button from '@/components/ui/Button';
import RefusalReason from './RefusalReason';
import type { PublicationPlan } from '@/types/cloudResources';
import { cloudCount, cloudPackageSize, resourceKindLabel } from '@/lib/cloudFormat';
import styles from '@/styles/modules/CloudResources.module.css';
export default function CloudReview({
  publication,
  onConfirm,
  onClose,
  onNotSecret,
  busy = false,
  disabled = false,
  resourceName,
}: {
  /** The local catalog name for a blocked item; its id is a machine key. */
  resourceName?: (catalogId: string) => string | undefined;
  publication: PublicationPlan;
  onConfirm: () => void;
  onClose: () => void;
  /** Keeps "not a secret" answers for these line ids, then reviews again. Absent: no such boxes. */
  onNotSecret?: (ids: string[]) => void;
  busy?: boolean;
  disabled?: boolean;
}) {
  const [memory, setMemory] = useState(false);
  const hasMemory = publication.items.some((i) => i.manifest.kind === 'memory');
  const blocked = publication.blocked.length;
  // A save leaves blocked resources out; they are listed with the reason.
  const valid = publication.items.length > 0 && (!hasMemory || memory);
  return (
    <div>
      <p role="status">
        {cloudCount(publication.items.length, 'resource')} ready to save
        {blocked > 0 ? ` · ${blocked} can't be saved` : ''}
      </p>
      {publication.blocked.map((i) =>
        i.secretLines?.length && onNotSecret ? (
          <SecretLines
            key={i.catalogId}
            name={resourceName?.(i.catalogId) ?? i.catalogId}
            item={i as SecretItem}
            onNotSecret={onNotSecret}
            busy={busy || disabled}
          />
        ) : (
          <div className={styles.error} key={i.catalogId}>
            {resourceName?.(i.catalogId) ?? i.catalogId}: <RefusalReason reason={i.reason} />
          </div>
        ),
      )}
      <ul className={styles.reviewList}>
        {publication.items.map((i) => (
          <li key={i.catalogId}>
            <span className={styles.syncName}>{i.manifest.name}</span>
            <span className={styles.hint}>
              {resourceKindLabel(i.manifest.agent, i.manifest.kind)}
              {i.manifest.scope === 'project' ? ' · project' : ''} ·{' '}
              {i.baseVersion === null ? 'new' : `update after v${i.baseVersion}`} ·{' '}
              {cloudPackageSize(i.manifest.files.reduce((n, f) => n + f.bytes, 0))}
            </span>
          </li>
        ))}
      </ul>
      {hasMemory && (
        <label className={styles.check}>
          <input type="checkbox" checked={memory} onChange={(e) => setMemory(e.target.checked)} />
          OK to save the memory files listed here to the cloud.
        </label>
      )}
      <div className={styles.toolbar}>
        <Button variant="primary" disabled={!valid || busy || disabled} onClick={onConfirm}>
          Save {cloudCount(publication.items.length, 'resource')} to cloud
        </Button>
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </div>
  );
}

type SecretItem = PublicationPlan['blocked'][number] & {
  secretLines: NonNullable<PublicationPlan['blocked'][number]['secretLines']>;
};

/** A "possible secret" refusal whose lines the person can mark not secret, one box per line. */
function SecretLines({
  name,
  item,
  onNotSecret,
  busy,
}: {
  name: string;
  item: SecretItem;
  onNotSecret: (ids: string[]) => void;
  busy: boolean;
}) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const ids = item.secretLines.map((l) => l.id);
  const all = ids.every((id) => ticked.has(id));
  const toggle = (id: string, on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  return (
    <div className={styles.error}>
      <span>
        {name}: {item.reason.split('\n')[0]}
      </span>
      <ul className={styles.secretLines}>
        {item.secretLines.map((l) => (
          <li key={l.id}>
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={ticked.has(l.id)}
                onChange={(e) => toggle(l.id, e.target.checked)}
                aria-label={`Not a secret: ${l.file} line ${l.line}`}
              />
              <span className={styles.secretLine}>
                {l.file} · line {l.line}: {l.excerpt ?? 'line too long to check'}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <Button disabled={!all || busy} onClick={() => onNotSecret(ids)}>
        Not a secret — save it
      </Button>
    </div>
  );
}
