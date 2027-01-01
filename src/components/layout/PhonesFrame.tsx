/**
 * PhonesFrame — the paired phones and tablets, in the header panel's own frame, under the computers (Dec 28 2026).
 * To read only: renaming, full control and Remove are in the User Center, at "Manage devices…".
 */
import { ago } from '@/components/account/words';
import { useRemoteAccessView } from '@/components/account/useRemoteAccessView';
import type { Pairings } from '@/hooks/usePairings';
import { useSwitcherCollapse } from '@/hooks/useSwitcherCollapse';
import { useT } from '@/stores/languageStore';
import rows from '@/styles/modules/RemoteComputers.module.css';
import styles from '@/styles/modules/DevicesSwitcher.module.css';
import SwitcherFrame from './SwitcherFrame';

export default function PhonesFrame({ pairings }: { pairings: Pairings }) {
  const t = useT();
  const { view } = useRemoteAccessView();
  const { collapsed, toggle } = useSwitcherCollapse();
  const { devices, replaced, now } = pairings;
  const phones = devices.filter((d) => d.status === 'active' && d.platform !== 'desktop' && !replaced.includes(d.id));
  if (phones.length === 0) return null;
  return (
    <SwitcherFrame
      title={t('uc.panel.phones')}
      kind="link"
      aside={t('uc.panel.onlineOf', { online: phones.filter((p) => p.online).length, count: phones.length })}
      collapse={{ collapsed: collapsed.has('phones'), onToggle: () => toggle('phones') }}
    >
      <ul className={rows.list}>
        {phones.map((p) => {
          const path = p.online ? view?.phones.find((r) => r.id === p.id)?.lastPath : null;
          const state = p.online ? t('uc.online') : p.lastSeenAt ? ago(t, p.lastSeenAt, now) : t('uc.neverSeen');
          const words = (...parts: (string | null)[]) => parts.filter(Boolean).join(' · ');
          const control = p.fullControl ? t('uc.fullControl') : null;
          return (
            <li key={p.id} className={`${rows.row} ${styles.card}`}>
              <span className={rows.top}>
                <span className={`${rows.dot} ${p.online ? rows.online : ''}`} aria-hidden="true" />
                <span className={rows.name} title={p.label}>{p.label}</span>
                <span className={`${styles.aside} ${styles.phoneState}`} title={words(state, path ? t(`uc.path.${path}`) : null, control)}>
                  {words(state, control)}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </SwitcherFrame>
  );
}
