/**
 * useUserCenterDevices — everything the User Center's device list draws and does: the four sources joined
 * (`accountDeviceList`), Connect and Open for a computer, and Remove, which ends whatever a device has here and on the
 * account in one go.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { bindingKey, type CloudSession } from '@/components/resources/cloud/cloudSession';
import { useAccountDirectory } from '@/hooks/useAccountDirectory';
import type { Pairings } from '@/hooks/usePairings';
import { useRemoteComputers } from '@/hooks/useRemoteComputers';
import { deviceRows, removalPlan, type DeviceRow } from '@/lib/accountDeviceList';
import { CloudApiError, cloudApi, type CloudReviewBinding } from '@/lib/cloudApi';
import { removePhone, renamePhone } from '@/lib/mobilePairingApi';
import { usePresenceStore } from '@/stores/presenceStore';
import type { RemoteComputersAPI } from '@/types/electron';
import { useAccountDevices } from './useAccountDevices';
import { reason } from './words';

const REFUSED = { ok: false as const, error: '' };
/** A browser has no main process to open computers with: the hooks then read an empty list, and no row offers Open. */
const NO_REMOTES: RemoteComputersAPI = {
  list: () => Promise.resolve([]),
  add: () => Promise.resolve(REFUSED),
  check: () => Promise.resolve(REFUSED),
  open: () => Promise.resolve(REFUSED),
  remove: () => Promise.resolve(REFUSED),
  rename: () => Promise.resolve(REFUSED),
};

function remotesApi(): RemoteComputersAPI {
  return window.electronAPI?.remotes ?? NO_REMOTES;
}

/** The connection as it is now; null while this computer has no working account. */
export function workingBinding(session: CloudSession): CloudReviewBinding | null {
  const { connection, state } = session.status;
  return connection !== null && state !== 'revoked' ? connection : null;
}

/** Signs a device out of the account. One the account no longer has is done, not an error. */
export async function endOnAccount(id: string, binding: CloudReviewBinding): Promise<void> {
  try {
    await cloudApi.signOutAccountDevice(id, binding);
  } catch (err) {
    if (!(err instanceof CloudApiError && err.code === 'device_not_found')) throw err;
  }
}

/** `offered`: this window has an account at all (Lite and hosted windows don't, whatever connection they find). */
export function useUserCenterDevices(session: CloudSession, pairings: Pairings, offered: boolean) {
  const binding = offered ? workingBinding(session) : null;
  const [api] = useState(remotesApi);
  const canOpen = api !== NO_REMOTES;
  const remotes = useRemoteComputers(api);
  const directory = useAccountDirectory(api, binding === null ? '' : bindingKey(binding));
  const account = useAccountDevices(binding);
  const presence = usePresenceStore((s) => s.devices);
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  /** By row key. */
  const [connecting, setConnecting] = useState<ReadonlySet<string>>(() => new Set());
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  const machines = directory.view.state === 'ok' ? directory.view.machines : null;
  const { computers, checks } = remotes;
  const rows = useMemo(() => deviceRows({
    account: account.devices, paired: pairings.devices, replaced: pairings.replaced, machines, computers, checks, presence, gone,
  }), [account.devices, pairings.devices, pairings.replaced, machines, computers, checks, presence, gone]);

  const setError = useCallback((key: string, message: string | null) => {
    setErrors((old) => {
      const rest = Object.fromEntries(Object.entries(old).filter(([k]) => k !== key));
      return message === null ? rest : { ...rest, [key]: message };
    });
  }, []);

  const connect = async (row: DeviceRow): Promise<void> => {
    const id = row.remote?.machineId ?? null;
    if (id === null || connecting.has(row.key) || !api.accountConnect) return;
    setConnecting((old) => new Set(old).add(row.key));
    setError(row.key, null);
    let failed: string | null = null;
    try {
      const res = await api.accountConnect(id);
      if (!open.current) return;
      if (res.ok) remotes.follow(res.data);
      else failed = res.error;
    } catch (err) {
      failed = reason(err);
    }
    if (!open.current) return;
    setConnecting((old) => new Set([...old].filter((key) => key !== row.key)));
    setError(row.key, failed);
    directory.refresh();
  };

  const openComputer = async (row: DeviceRow, id: string): Promise<void> => {
    setError(row.key, null);
    try {
      const res = await api.open(id);
      if (!open.current) return;
      if (!res.ok) setError(row.key, res.error);
      void remotes.checkOne(id).then(() => remotes.reload());
    } catch (err) {
      if (open.current) setError(row.key, reason(err));
    }
  };

  /** Resolves to why some of it is still there, or null once all of it is gone. */
  const remove = async (row: DeviceRow): Promise<string | null> => {
    const plan = removalPlan(row, binding !== null);
    if (plan === null) return null;
    let left: string | null = null;
    try {
      if (plan.pairedId !== null) await removePhone(plan.pairedId);
      if (plan.recordId !== null) {
        const res = await api.remove(plan.recordId);
        if (!res.ok) throw new Error(res.error);
        remotes.removed(plan.recordId);
      }
      if (plan.accountId !== null && binding !== null) {
        await endOnAccount(plan.accountId, binding);
        const { accountId } = plan;
        setGone((old) => new Set(old).add(accountId));
      }
    } catch (err) {
      left = reason(err);
    }
    await pairings.refresh();
    account.refresh();
    directory.refresh();
    return left;
  };

  const rename = async (row: DeviceRow, name: string): Promise<string | null> => {
    try {
      const record = row.remote?.record ?? row.link;
      if (record) {
        const res = await api.rename(record.id, name);
        if (!res.ok) return res.error;
        await remotes.reload();
      }
      if (row.paired) {
        await renamePhone(row.paired.id, name);
        await pairings.refresh();
      }
      return null;
    } catch (err) {
      return reason(err);
    }
  };

  return { api, canOpen, remotes, account, rows, connecting, errors, connect, openComputer, remove, rename };
}

export type UserCenterDevices = ReturnType<typeof useUserCenterDevices>;
