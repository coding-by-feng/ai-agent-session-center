/**
 * BootMark — what the app shows while it starts (Dec 3 2026): the AASC bot inside a turning ring, and one line.
 *
 *        ╭ ─ ─ ╮
 *       │ ◕ ‿ ◕ │      index.html draws the same mark as static HTML inside #root, so the page is never blank
 *        ╰ ─ ─ ╯       while the entry script loads; each boot step (Connecting…, Loading…) then renders this
 *     Starting AASC…   component in the same place, so start-up reads as one screen.
 *
 * Keep the two in step: test/bootMark.test.ts checks index.html's copy. No imports beyond the logo: it sits on the
 * boot path, in the entry chunk.
 */
import BotLogo from './BotLogo';
import styles from '@/styles/modules/AppLayout.module.css';

export default function BootMark({ label }: { label: string }) {
  return (
    <div className={styles.bootScreen} role="status" aria-live="polite">
      <span className={styles.bootRing} aria-hidden="true">
        <BotLogo size={40} />
      </span>
      <span className={styles.bootLabel}>{label}</span>
    </div>
  );
}
