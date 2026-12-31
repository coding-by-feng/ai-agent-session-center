import type { HostedIdentity } from '../hostedAuthority.js';
// deviceAuth.ts — pairing phones with this Mac (AASC-15).
//
// Flow: the desktop asks for a one-time pairing code (shown as a QR). The phone
// redeems it and receives a device token at once, but the device is PENDING:
// its token can't open a session until someone approves it on the desktop,
// comparing a 6-digit confirmation code shown on both screens. An approved phone
// then proves it holds the token to get the normal one-hour session
// (authManager), so it survives server restarts without knowing the password.
//
// After pairing the token itself never travels again: the phone answers a
// single-use server nonce with HMAC-SHA256(key = SHA-256(token), nonce). On the
// unencrypted home-network path a sniffed exchange is worthless to replay.
// Device tokens are also bound to the dashboard password in force when they
// were issued: change the password and every paired phone must pair again.
//
// Pure logic over an injected store and clock, so it is testable without SQLite.

import { randomBytes, randomInt, randomUUID } from 'crypto';
import {
  challengeProof, hashSecret, machineProver, sameHash, FULL_CONTROL_PREFIX, PATHS_PROOF_PREFIX, TLS_PROOF_PREFIX, WHO_TAG_PREFIX, type MachineProver,
} from './deviceProofs.js';
import { PHONE_ACCESS, type PhoneAccess } from './phoneProfile.js';

// The proofs themselves live in deviceProofs.ts; importers of this module keep finding them here.
export {
  challengeProof, hashSecret, proofForToken, MAC_PROOF_PREFIX, PATHS_PROOF_PREFIX, TLS_PROOF_PREFIX, WHO_TAG_PREFIX,
} from './deviceProofs.js';

/** 'desktop': another computer's AASC, paired like a phone (Oct 28 2026). */
export type DevicePlatform = 'ios' | 'android' | 'desktop';
export type DeviceStatus = 'pending' | 'active' | 'revoked';
/**
 * How a device was paired (plan 17): `code` — a QR or typed code, then Allow on the desktop; `account` —
 * enrolled by a phone signed into this Mac's AASC Cloud account, active at once (accountEnroll.ts), or by a
 * computer signed into it (plan 18, computerEnroll.ts): pending until Allow, or active at once when the owner
 * chose "connect without asking".
 */
export type DeviceOrigin = 'code' | 'account';

export interface MobileDeviceRecord {
  /** Undefined only for devices paired before hosted identity binding. */
  hostedIdentity?: HostedIdentity | null;
  id: string;
  label: string;
  platform: DevicePlatform;
  tokenHash: string;
  status: DeviceStatus;
  confirmCode: string;
  /**
   * Non-secret reference to the backend pairing code the Mac last issued to this
   * phone (AASC-52: over its signed-in session, never in the QR): revoking the
   * phone revokes the backend device that code created. Recorded by the Mac,
   * never taken from the phone.
   */
  beCodeRef: string | null;
  /**
   * True only when the Mac bound `beCodeRef` itself (bindBackendCode). A phone
   * paired before AASC-51 chose its own at /pair: a revoke never acts on that one.
   */
  beCodeRefMacBound: boolean;
  /** Fingerprint of the dashboard password when the token was issued (null: none set). */
  credentialEpoch: string | null;
  origin: DeviceOrigin;
  /** The AASC Cloud account's email an `account` device enrolled through (null: none, or a `code` device). */
  accountEmail: string | null;
  /**
   * The phone's own backend device id an `account` device enrolled as (the redeem's phoneDeviceId): what an
   * explicit Revoke or Unpair revokes on the backend and denies here (accountPhoneRevocation.ts). Said only to this
   * computer's own page (`accountDeviceId` on GET /api/mobile/devices), which joins its lists by it; never on screen.
   * For an `account` computer (plan 18) it is the client computer's backend device id (the redeem's
   * clientDeviceId): what a later request by the same client replaces, and what Revoke denies here
   * (accountComputerRemoval.ts). The column kept its name.
   */
  accountPhoneId: string | null;
  createdAt: number;
  approvedAt: number | null;
  lastSeenAt: number | null;
  revokedAt: number | null;
}

/** A record made through the account, as the reconcile sees it (plan 18). Never a hash, a token or a code. */
export interface AccountDeviceRecord {
  id: string;
  label: string;
  platform: DevicePlatform;
  status: DeviceStatus;
  /** The backend device this record was enrolled as (the phone's, or the client computer's). */
  backendDeviceId: string;
  accountEmail: string | null;
}

/** What the desktop may see. Never a hash or a token. */
export interface MobileDeviceView {
  id: string;
  label: string;
  platform: DevicePlatform;
  status: DeviceStatus;
  /** Only while pending: the code the phone also shows, for the approval check. */
  confirmCode: string | null;
  origin: DeviceOrigin;
  accountEmail: string | null;
  createdAt: number;
  approvedAt: number | null;
  lastSeenAt: number | null;
  /** What the phone may do here (phoneProfile.ts). One set for every phone today. */
  access: PhoneAccess;
}

export interface MobileDeviceStore {
  insert(rec: MobileDeviceRecord): void;
  get(id: string): MobileDeviceRecord | null;
  update(id: string, patch: Partial<Pick<MobileDeviceRecord,
    'label' | 'status' | 'approvedAt' | 'lastSeenAt' | 'revokedAt' | 'beCodeRef' | 'beCodeRefMacBound'>>): void;
  /** Pending and active devices (revoked ones are kept but not listed). */
  listLive(): MobileDeviceRecord[];
  remove(id: string): void;
}

/** A pairing link or QR works for ten minutes (two until 2.10.64), once. */
export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_OUTSTANDING_CODES = 3;
/** A phone nobody approves within this window is revoked. */
export const PENDING_TTL_MS = 10 * 60 * 1000;
/** A sign-in challenge is answered within this window, once. */
export const CHALLENGE_TTL_MS = 60 * 1000;
/** Open challenges kept per device; older ones are dropped. */
const MAX_CHALLENGES_PER_DEVICE = 5;
/** Base32 without I, O, 0 and 1, which read alike. 10 characters ≈ 50 bits. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 10;
/** `lastSeenAt` moves at most this often while a session is in use: a busy device is one small write a minute. */
export const LAST_SEEN_STEP_MS = 60 * 1000;
const MAX_LABEL = 80;
/**
 * Plan 17 (L2): an `account` row is provisional until its first sign-in (lastSeenAt still null). One that hasn't
 * signed in within this window is deleted, and at most MAX_PROVISIONAL_ACCOUNT_ROWS may wait at once.
 */
export const PROVISIONAL_ACCOUNT_TTL_MS = 2 * 60 * 1000;
export const MAX_PROVISIONAL_ACCOUNT_ROWS = 5;

export class TooManyProvisionalPhonesError extends Error {
  constructor() {
    super(`At most ${MAX_PROVISIONAL_ACCOUNT_ROWS} phones can wait for their first sign-in at once`);
  }
}

/** Plan 18: as many account devices already wait for Allow or for their first sign-in (enrollComputer). */
export class TooManyWaitingAccountDevicesError extends Error {
  constructor() {
    super(`At most ${MAX_PROVISIONAL_ACCOUNT_ROWS} account devices can wait to be allowed or to sign in at once`);
  }
}

/** How the owner removed a device: Revoke on this machine, or the device removing itself (Unpair). */
export type OwnerRemoval = 'revoke' | 'unpair';

export type ExchangeResult =
  | { ok: true; device: MobileDeviceRecord }
  | { ok: false; reason: 'invalid' | 'pending' | 'revoked' };

/** May this phone be given a backend code (AASC-52)? */
export type BackendCodeHolder =
  | { ok: true; device: MobileDeviceRecord }
  | { ok: false; reason: 'unknown' | 'pending' | 'revoked' };

export interface DeviceAuthOptions {
  store: MobileDeviceStore;
  now?: () => number;
  /**
   * Fingerprint of the current dashboard password. A device token issued under
   * another fingerprint is revoked (revokeStaleCredentials at startup, and on
   * its next sign-in).
   */
  credentialEpoch?: () => string | null;
  /**
   * Review links (reviewLinks.ts, Dec 19 2026): long-lived codes that pair a computer with no Allow. Asked only
   * after the ten-minute codes, and only for a computer.
   */
  reviewLinks?: { take(codeHash: string): string | null; paired(codeRef: string, deviceId: string): void };
  /** Called once when a device stops being usable (deny, revoke, unpair, pending expiry). */
  onRevoked?: (device: MobileDeviceRecord) => void;
  /** Called when the desktop signs an approved phone out: its sessions end, its pairing stays. */
  onSignedOut?: (device: MobileDeviceRecord) => void;
  /**
   * Plan 17 (H1): the owner removed this device on purpose (Revoke on the desktop, or Unpair from the phone),
   * after onRevoked. Never for a password change, a pending or provisional expiry, or a replaced twin.
   * `how` (plan 18) says which of the two it was.
   */
  onRemovedByOwner?: (device: MobileDeviceRecord, how: OwnerRemoval) => void;
}

export function normalizePairingCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]/g, '');
}

function newPairingCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/** Control characters out, whitespace collapsed, at most MAX_LABEL characters; '' when nothing is left. */
function cleanLabel(raw: string): string {
  return raw.replace(/[\x00-\x1F\x7F-\x9F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL);
}

export function sanitizeDeviceLabel(raw: string): string {
  return cleanLabel(raw) || 'Phone';
}

export function toView(rec: MobileDeviceRecord): MobileDeviceView {
  return {
    id: rec.id,
    label: rec.label,
    platform: rec.platform,
    status: rec.status,
    confirmCode: rec.status === 'pending' ? rec.confirmCode : null,
    origin: rec.origin,
    accountEmail: rec.accountEmail,
    createdAt: rec.createdAt,
    approvedAt: rec.approvedAt,
    lastSeenAt: rec.lastSeenAt,
    access: PHONE_ACCESS,
  };
}

export class TooManyPairingCodesError extends Error {
  constructor() {
    super(`At most ${MAX_OUTSTANDING_CODES} pairing codes can be open at once`);
  }
}

export function createDeviceAuth(opts: DeviceAuthOptions) {
  const { store } = opts;
  const now = opts.now ?? Date.now;
  const currentEpoch = (): string | null => opts.credentialEpoch?.() ?? null;
  /** Open pairing codes, keyed by their hash. In memory on purpose: they live ten minutes. */
  const codes = new Map<string, { expiresAt: number; codeRef: string; platform?: 'phone' | 'desktop'; autoApprove?: boolean; hostedIdentity?: HostedIdentity }>();
  /** Open sign-in challenges, keyed by nonce. */
  const challenges = new Map<string, { deviceId: string; expiresAt: number }>();
  /** Keys macProof's decoy: the same question gets the same wrong answer, as a real phone's would. */
  const decoyKey = randomBytes(32);

  /** Who asks /identify: the approved record, under the current password, whose key made `tag`; else the decoy. */
  function proverFor(tag: string, phoneNonce: string): MachineProver {
    const rec = store.listLive().find((r) => r.status === 'active' && r.credentialEpoch === currentEpoch()
      && sameHash(challengeProof(r.tokenHash, `${WHO_TAG_PREFIX}${phoneNonce}`), tag));
    return machineProver(rec?.tokenHash ?? null, decoyKey, tag, phoneNonce);
  }

  function pruneChallenges(): void {
    const t = now();
    for (const [nonce, entry] of challenges) if (entry.expiresAt <= t) challenges.delete(nonce);
  }

  /** Consume a challenge and check the proof against the device's stored token hash. */
  function verifyProof(deviceId: string, nonce: string, proof: string): MobileDeviceRecord | null {
    pruneChallenges();
    const entry = challenges.get(nonce);
    if (!entry || entry.deviceId !== deviceId) return null;
    challenges.delete(nonce); // single use, right or wrong
    const rec = store.get(deviceId);
    if (!rec || !/^[0-9a-f]{64}$/.test(proof)) return null;
    return sameHash(challengeProof(rec.tokenHash, nonce), proof) ? rec : null;
  }

  function pruneCodes(): void {
    const t = now();
    for (const [hash, entry] of codes) if (entry.expiresAt <= t) codes.delete(hash);
  }

  function revokeRecord(rec: MobileDeviceRecord): void {
    if (rec.status === 'revoked') return;
    store.update(rec.id, { status: 'revoked', revokedAt: now() });
    opts.onRevoked?.({ ...rec, status: 'revoked', revokedAt: now() });
  }

  /** Pending devices nobody approved in time stop being approvable. */
  function expirePending(): void {
    const cutoff = now() - PENDING_TTL_MS;
    for (const rec of store.listLive()) {
      if (rec.status === 'pending' && rec.createdAt <= cutoff) revokeRecord(rec);
    }
  }

  /**
   * Active with nobody having clicked Allow, and not signed in yet. `approvedAt === createdAt` is what says
   * nobody clicked: enrollActive and an `auto` enrollComputer approve at creation, while `approve` stamps an
   * account record strictly later, so a computer the owner allowed is never swept for signing in late.
   */
  const isProvisional = (rec: MobileDeviceRecord): boolean =>
    rec.origin === 'account' && rec.status === 'active' && rec.lastSeenAt === null && rec.approvedAt === rec.createdAt;

  /** Delete a record that stops counting (replaced, never used): its sessions are cut like any removal. */
  function dropRecord(rec: MobileDeviceRecord): void {
    store.remove(rec.id);
    opts.onRevoked?.({ ...rec, status: 'revoked', revokedAt: now() });
  }

  /** Other live records of the same backend client computer (plan 18): what a new request may replace. */
  const accountComputerSiblings = (backendDeviceId: string, exceptId?: string): MobileDeviceRecord[] =>
    store.listLive().filter((rec) => rec.id !== exceptId && rec.origin === 'account' && rec.platform === 'desktop'
      && rec.accountPhoneId === backendDeviceId);

  /** Account records nobody has used yet: waiting for Allow, or active and waiting for their first sign-in. */
  const waitingAccountRows = (): MobileDeviceRecord[] =>
    store.listLive().filter((rec) => rec.origin === 'account' && (rec.status === 'pending' || isProvisional(rec)));

  /**
   * L2: an account row whose phone never signed in within PROVISIONAL_ACCOUNT_TTL_MS is deleted (its sessions cut
   * like any removal, through onRevoked). Lazy: list, exchange and enroll call it. Returns the rows still waiting.
   */
  function sweepProvisional(): MobileDeviceRecord[] {
    const cutoff = now() - PROVISIONAL_ACCOUNT_TTL_MS;
    const waiting: MobileDeviceRecord[] = [];
    for (const rec of store.listLive()) {
      if (!isProvisional(rec)) continue;
      if (rec.createdAt > cutoff) {
        waiting.push(rec);
        continue;
      }
      store.remove(rec.id);
      opts.onRevoked?.({ ...rec, status: 'revoked', revokedAt: now() });
    }
    return waiting;
  }


  return {
    hostedIdentity(id:string): HostedIdentity | null | undefined {
      const device=store.get(id); return device ? device.hostedIdentity : null;
    },
    identifyIdentity(tag:string,nonce:string): HostedIdentity | null | undefined {
      if(!/^[0-9a-f]{64}$/.test(tag) || nonce.length>256) return null;
      const rec=store.listLive().find(r=>r.status==='active' && r.credentialEpoch===currentEpoch() && sameHash(challengeProof(r.tokenHash,`${WHO_TAG_PREFIX}${nonce}`),tag));
      return rec ? rec.hostedIdentity : null;
    },
    pairingIdentity(code:string): HostedIdentity | undefined {
      pruneCodes(); return codes.get(hashSecret(normalizePairingCode(code)))?.hostedIdentity;
    },
    hasPairingCode(code: string): boolean {
      pruneCodes();
      return codes.has(hashSecret(normalizePairingCode(code)));
    },
    invalidatePairingCode(code: string): void {
      codes.delete(hashSecret(normalizePairingCode(code)));
    },
    clearPairingCodes(): void { codes.clear(); },
    /**
     * A new pairing code. `codeRef` names it without being it, so whoever made the link can
     * withdraw it (cancelPairingCode) without the code ever leaving the QR.
     */
    createPairingCode(options: { platform?: 'phone' | 'desktop'; autoApprove?: boolean; hostedIdentity?: HostedIdentity } = {}): { code: string; expiresAt: number; codeRef: string } {
      pruneCodes();
      const admin=options.hostedIdentity?.accessMode === 'admin';
      const count=[...codes.values()].filter(c=>(c.hostedIdentity?.accessMode==='admin')===admin).length;
      if (count >= (admin ? 10 : MAX_OUTSTANDING_CODES)) throw new TooManyPairingCodesError();
      const code = newPairingCode();
      const expiresAt = now() + (options.hostedIdentity?.desktopGrant ? 55_000 : PAIRING_CODE_TTL_MS);
      const codeRef = randomBytes(16).toString('hex');
      codes.set(hashSecret(code), { expiresAt, codeRef, platform: options.platform, hostedIdentity: options.hostedIdentity, autoApprove: options.platform === 'desktop' && options.autoApprove === true });
      return { code, expiresAt, codeRef };
    },

    /** Withdraw an unused code by its reference. False when it was used, expired or never made. */
    cancelPairingCode(codeRef: string): boolean {
      pruneCodes();
      for (const [hash, entry] of codes) {
        if (entry.codeRef === codeRef) {
          codes.delete(hash);
          return true;
        }
      }
      return false;
    },

    /**
     * Redeem a pairing code. The device comes back pending, with its token shown
     * this once, and no backend code: the QR carries none (AASC-52), and a value
     * the phone sends is never used, or a phone could point a later revoke at
     * another phone's backend device.
     */
    redeem(input: { code: string; label: string; platform: DevicePlatform }):
      { device: MobileDeviceRecord; deviceToken: string } | null {
      pruneCodes();
      const hash = hashSecret(normalizePairingCode(input.code));
      let entry = codes.get(hash);
      let reviewRef: string | null = null;
      if (!entry && input.platform === 'desktop') {
        reviewRef = opts.reviewLinks?.take(hash) ?? null;
        if (reviewRef) entry = { expiresAt: 0, codeRef: reviewRef, platform: 'desktop', autoApprove: true };
      }
      if (!entry) return null;
      if (entry.platform && (input.platform === 'desktop' ? 'desktop' : 'phone') !== entry.platform) return null;
      codes.delete(hash); // single use, even if the rest fails
      const deviceToken = randomBytes(32).toString('base64url');
      const device: MobileDeviceRecord = {
        id: randomUUID(),
        ...(entry.hostedIdentity ? {hostedIdentity:entry.hostedIdentity} : {}),
        label: cleanLabel(input.label) || (input.platform === 'desktop' ? 'Computer' : 'Phone'),
        platform: input.platform,
        tokenHash: hashSecret(deviceToken),
        status: entry.autoApprove ? 'active' : 'pending',
        confirmCode: String(randomInt(0, 1_000_000)).padStart(6, '0'),
        // Issued later, to the approved phone only (bindBackendCode).
        beCodeRef: null,
        beCodeRefMacBound: false,
        credentialEpoch: currentEpoch(),
        origin: 'code',
        accountEmail: null,
        accountPhoneId: null,
        createdAt: now(),
        approvedAt: entry.autoApprove ? now() : null,
        lastSeenAt: null,
        revokedAt: null,
      };
      store.insert(device);
      // A new desktop connection supersedes only the same grant on this server.
      const grant = device.hostedIdentity?.desktopGrant;
      if (grant) for (const old of store.listLive()) {
        if (old.id !== device.id && old.hostedIdentity?.desktopGrant === grant) revokeRecord(old);
      }
      if (reviewRef) opts.reviewLinks?.paired(reviewRef, device.id);
      return { device, deviceToken };
    },

    /**
     * Plan 17: a phone signed into this Mac's AASC Cloud account, whose enroll ticket the backend just redeemed
     * for this Mac (accountEnroll.ts). No code and no Allow: the account vouched for the phone, so the record is
     * active at once, approved now, under the current password, and its token is shown this once (sealed to the
     * phone's key by the caller). Revoke, Unpair and a password change treat it like any phone.
     */
    enrollActive(input: {
      label: string;
      platform: 'ios' | 'android';
      accountEmail: string | null;
      accountPhoneId: string | null;
    }): { device: MobileDeviceRecord; deviceToken: string } {
      if (sweepProvisional().length >= MAX_PROVISIONAL_ACCOUNT_ROWS) throw new TooManyProvisionalPhonesError();
      const deviceToken = randomBytes(32).toString('base64url');
      const at = now();
      const device: MobileDeviceRecord = {
        id: randomUUID(),
        label: cleanLabel(input.label) || 'Phone',
        platform: input.platform,
        tokenHash: hashSecret(deviceToken),
        status: 'active',
        // Never shown (only a pending device shows its code), but the column is required.
        confirmCode: String(randomInt(0, 1_000_000)).padStart(6, '0'),
        beCodeRef: null,
        beCodeRefMacBound: false,
        credentialEpoch: currentEpoch(),
        origin: 'account',
        accountEmail: input.accountEmail,
        accountPhoneId: input.accountPhoneId,
        createdAt: at,
        approvedAt: at,
        lastSeenAt: null,
        revokedAt: null,
      };
      store.insert(device);
      return { device, deviceToken };
    },

    /**
     * Plan 18, stage 2: a computer signed into this machine's AASC Cloud account, whose access ticket the
     * backend just redeemed for this machine (computerEnroll.ts). `ask`: PENDING with a confirm code, exactly
     * like a computer paired by link, until Allow. `auto`: ACTIVE at once, provisional until its first sign-in
     * like an account phone. The token is shown this once (sealed to the client's key by the caller).
     *
     * `backendDeviceId` is the client's own backend device id. A request replaces what that same client left
     * waiting (a pending or provisional record). A record the owner allowed stays in force until the new one
     * is: at once with `auto`, at Allow with `ask` (approve), so nothing changes without a click.
     */
    enrollComputer(input: {
      label: string;
      accountEmail: string | null;
      backendDeviceId: string;
      approve: 'ask' | 'auto';
    }): { device: MobileDeviceRecord; deviceToken: string } {
      expirePending();
      sweepProvisional();
      for (const rec of accountComputerSiblings(input.backendDeviceId)) {
        if (input.approve === 'auto' || rec.status === 'pending' || isProvisional(rec)) dropRecord(rec);
      }
      if (waitingAccountRows().length >= MAX_PROVISIONAL_ACCOUNT_ROWS) throw new TooManyWaitingAccountDevicesError();
      const deviceToken = randomBytes(32).toString('base64url');
      const at = now();
      const auto = input.approve === 'auto';
      const device: MobileDeviceRecord = {
        id: randomUUID(),
        label: cleanLabel(input.label) || 'Computer',
        platform: 'desktop',
        tokenHash: hashSecret(deviceToken),
        status: auto ? 'active' : 'pending',
        confirmCode: String(randomInt(0, 1_000_000)).padStart(6, '0'),
        beCodeRef: null,
        beCodeRefMacBound: false,
        credentialEpoch: currentEpoch(),
        origin: 'account',
        accountEmail: input.accountEmail,
        accountPhoneId: input.backendDeviceId,
        createdAt: at,
        approvedAt: auto ? at : null,
        lastSeenAt: null,
        revokedAt: null,
      };
      store.insert(device);
      return { device, deviceToken };
    },

    /** Plan 18: account devices still waiting, for Allow or for their first sign-in (stale ones swept first). */
    waitingAccountCount(): number {
      expirePending();
      sweepProvisional();
      return waitingAccountRows().length;
    },

    /**
     * A single-use nonce for the next sign-in or unpair. Issued for any id, so
     * the answer doesn't reveal which device ids exist.
     */
    createChallenge(deviceId: string): { nonce: string; expiresAt: number } {
      pruneChallenges();
      const mine = [...challenges.entries()].filter(([, e]) => e.deviceId === deviceId);
      for (const [nonce] of mine.slice(0, Math.max(0, mine.length - MAX_CHALLENGES_PER_DEVICE + 1))) {
        challenges.delete(nonce);
      }
      const nonce = randomBytes(24).toString('base64url');
      const expiresAt = now() + CHALLENGE_TTL_MS;
      challenges.set(nonce, { deviceId, expiresAt });
      return { nonce, expiresAt };
    },

    /** Prove the device token (challenge + HMAC) for permission to open a session. */
    exchange(deviceId: string, nonce: string, proof: string): ExchangeResult {
      expirePending();
      sweepProvisional();
      const rec = verifyProof(deviceId, nonce, proof);
      if (!rec) return { ok: false, reason: 'invalid' };
      if (rec.status === 'revoked') return { ok: false, reason: 'revoked' };
      if (rec.credentialEpoch !== currentEpoch()) {
        revokeRecord(rec); // the dashboard password changed since this phone paired
        return { ok: false, reason: 'revoked' };
      }
      if (rec.status === 'pending') return { ok: false, reason: 'pending' };
      store.update(rec.id, { lastSeenAt: now() });
      return { ok: true, device: { ...rec, lastSeenAt: now() } };
    },

    /**
     * A signed-in device used this computer (Dec 31 2026). Sign-ins alone left "last seen" up to an hour behind, because
     * one session serves many requests. Only a device that has signed in: its first sign-in is what stamps the rest.
     * A saved time that lies ahead (this computer's clock was wrong) is replaced.
     */
    noteSeen(id: string, at = now()): void {
      const rec = store.get(id);
      if (!rec || rec.status !== 'active' || rec.lastSeenAt === null) return;
      if (rec.lastSeenAt <= now() && at - rec.lastSeenAt < LAST_SEEN_STEP_MS) return;
      store.update(id, { lastSeenAt: at });
    },

    approve(id: string): MobileDeviceView | null {
      expirePending();
      const rec = store.get(id);
      if (!rec || rec.status !== 'pending') return null;
      // An account record's Allow is stamped strictly after its creation: that is what tells a click from an
      // approval at creation (isProvisional), even when both fall in one millisecond.
      const approvedAt = rec.origin === 'account' ? Math.max(now(), rec.createdAt + 1) : now();
      store.update(id, { status: 'active', approvedAt });
      // Plan 18: the allowed request takes the place of the client's earlier record, which stayed in force
      // until this click (enrollComputer).
      if (rec.origin === 'account' && rec.platform === 'desktop' && rec.accountPhoneId) {
        accountComputerSiblings(rec.accountPhoneId, rec.id).forEach(dropRecord);
      }
      return toView({ ...rec, status: 'active', approvedAt });
    },

    /**
     * Nov 6 2026: the desktop allowed `id` and said it replaces these older
     * pairings of the same phone (a phone that lost its key can't unpair them
     * itself). Only an active row with the same platform and name (case and
     * outer spaces aside) goes, through `revokeRecord` like any revoke, so its
     * sessions, sockets and backend device go too; anything else is skipped.
     * Nothing goes unless `id` itself is approved.
     */
    replaceTwins(id: string, ids: readonly string[]): { replaced: string[]; skipped: string[] } {
      const fresh = store.get(id);
      const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
      const replaced: string[] = [];
      const skipped: string[] = [];
      for (const oldId of ids) {
        const rec = oldId === id ? null : store.get(oldId);
        const twin = fresh?.status === 'active' && rec?.status === 'active'
          && rec.platform === fresh.platform && sameName(rec.label, fresh.label);
        if (!twin || !rec) {
          skipped.push(oldId);
          continue;
        }
        revokeRecord(rec);
        replaced.push(oldId);
      }
      return { replaced, skipped };
    },

    /**
     * Dec 20 2026: the owner removed a phone or tablet row a newer pairing replaced (replacedPairings.ts; the
     * route checks the rule). Like a replaced twin it goes through `revokeRecord`, so its sessions, sockets and
     * push device go, and never through onRemovedByOwner: an account phone is not signed out of AASC Cloud or
     * refused here, because the same phone may be using the account through its newer row.
     */
    revokeReplaced(id: string): boolean {
      const rec = store.get(id);
      if (!rec || rec.status !== 'active' || rec.platform === 'desktop') return false;
      revokeRecord(rec);
      return true;
    },

    /** Refuse a pending phone. Its row is deleted; it never had access. */
    deny(id: string): boolean {
      const rec = store.get(id);
      if (!rec || rec.status !== 'pending') return false;
      store.remove(id);
      opts.onRevoked?.({ ...rec, status: 'revoked', revokedAt: now() });
      return true;
    },

    revoke(id: string): boolean {
      const rec = store.get(id);
      if (!rec || rec.status === 'revoked') return false;
      revokeRecord(rec);
      opts.onRemovedByOwner?.({ ...rec, status: 'revoked', revokedAt: now() }, 'revoke');
      return true;
    },

    /**
     * The desktop names a pending or approved phone. The label is only ever
     * set here and at pairing (a sign-in never sends one), so a rename sticks.
     * Null for an unknown or revoked phone, or a name with nothing left once cleaned.
     */
    rename(id: string, label: string): MobileDeviceView | null {
      const rec = store.get(id);
      const cleaned = cleanLabel(label);
      if (!rec || rec.status === 'revoked' || !cleaned) return null;
      store.update(id, { label: cleaned });
      return toView({ ...rec, label: cleaned });
    },

    /**
     * End an approved phone's sessions and live sockets (onSignedOut) without
     * revoking it: the phone signs in again with its key. Null unless approved.
     */
    signOut(id: string): MobileDeviceView | null {
      const rec = store.get(id);
      if (!rec || rec.status !== 'active') return null;
      opts.onSignedOut?.(rec);
      return toView(rec);
    },

    /** The phone removes itself, proving its token the same way as sign-in. */
    unpair(deviceId: string, nonce: string, proof: string): boolean {
      const rec = verifyProof(deviceId, nonce, proof);
      if (!rec || rec.status === 'revoked') return false;
      revokeRecord(rec);
      opts.onRemovedByOwner?.({ ...rec, status: 'revoked', revokedAt: now() }, 'unpair');
      return true;
    },

    /** L2: account rows still waiting for their first sign-in (sweeping the stale ones first). */
    provisionalAccountCount(): number {
      return sweepProvisional().length;
    },

    list(): MobileDeviceView[] {
      expirePending();
      sweepProvisional();
      return store.listLive().map(toView);
    },

    /**
     * This Mac proves to a phone that it holds the phone's key, for a phone
     * that lost track of the Mac's address and found an AASC at a new one (the
     * phone's LAN rescan, POST /identify). `tag` names the phone without its id
     * (WHO_TAG_PREFIX); the proof covers `reachedAt`, this Mac's own address
     * and port on the request's socket, so a box that passes the question on
     * gets a proof for the Mac's address, not for the one the phone dialled.
     * Only an approved phone with a token from the current password is
     * vouched for; any other tag gets a decoy of the same shape, stable per
     * question, so the answer doesn't say which phones exist.
     */
    macProof(tag: string, phoneNonce: string, reachedAt: string): string {
      return proverFor(tag, phoneNonce).over(reachedAt);
    },

    /**
     * macProof in two steps (deviceProofs.ts machineProver): who asks first, the address after. The route binds
     * the answer to an address that depends on what this machine publishes only for a device it vouches for;
     * every other tag gets the decoy over the socket address, with nothing looked up (mobileRouter /identify).
     */
    macProver: proverFor,

    /**
     * This Mac proves, with the phone's key, the Tailscale address (null: none,
     * written '-') and port it tells that phone (POST /paths), over a nonce the
     * phone chose. The phone saves the address only if the proof is the one it
     * computes itself. Null unless the phone is approved and still paired with a
     * token from the current password (the same test as macProof's).
     */
    pathsProof(deviceId: string, nonce: string, tailnet: string | null, port: number): string | null {
      const rec = store.get(deviceId);
      if (!rec || rec.status !== 'active' || rec.credentialEpoch !== currentEpoch()) return null;
      return challengeProof(rec.tokenHash, `${PATHS_PROOF_PREFIX}${nonce}:${tailnet ?? '-'}:${port}`);
    },

    /**
     * The same, for this Mac's home-network TLS pin (lanTls.ts): the phone uses `https://<lan>` with this
     * fingerprint only if the proof is the one it computes. Null on the same terms as pathsProof's.
     */
    tlsProof(deviceId: string, nonce: string, fingerprint: string): string | null {
      const rec = store.get(deviceId);
      if (!rec || rec.status !== 'active' || rec.credentialEpoch !== currentEpoch()) return null;
      return challengeProof(rec.tokenHash, `${TLS_PROOF_PREFIX}${nonce}:${fingerprint}`);
    },

    /**
     * What this phone's app answers to an unlock nonce (fullControl.ts). Null unless it is a phone, approved, under
     * the current password: a paired computer has no phone limits and never unlocks anything.
     */
    fullControlProof(deviceId: string, nonce: string): string | null {
      const rec = store.get(deviceId);
      if (!rec || rec.platform === 'desktop' || rec.status !== 'active' || rec.credentialEpoch !== currentEpoch()) return null;
      return challengeProof(rec.tokenHash, `${FULL_CONTROL_PREFIX}${nonce}`);
    },

    /**
     * May this phone get a backend code (AASC-52)? Only once approved, and only
     * with a token from the current dashboard password: one from before a
     * password change is revoked here, as at sign-in.
     */
    backendCodeHolder(deviceId: string): BackendCodeHolder {
      expirePending();
      const rec = store.get(deviceId);
      if (!rec) return { ok: false, reason: 'unknown' };
      if (rec.status === 'revoked') return { ok: false, reason: 'revoked' };
      if (rec.credentialEpoch !== currentEpoch()) {
        revokeRecord(rec);
        return { ok: false, reason: 'revoked' };
      }
      if (rec.status === 'pending') return { ok: false, reason: 'pending' };
      return { ok: true, device: rec };
    },

    /**
     * Record the backend code the Mac just issued to this approved phone, so
     * revoking the phone revokes the backend device that code creates. Replaces
     * the previous one: a phone holds one backend code at a time.
     */
    bindBackendCode(deviceId: string, beCodeRef: string): boolean {
      const rec = store.get(deviceId);
      if (!rec || rec.status !== 'active') return false;
      store.update(deviceId, { beCodeRef, beCodeRefMacBound: true });
      return true;
    },

    /** The backend codes bound to phones still paired (pending or active). */
    linkedBackendCodeRefs(): Set<string> {
      return new Set(store.listLive()
        .filter((rec) => rec.beCodeRefMacBound && rec.beCodeRef)
        .map((rec) => rec.beCodeRef as string));
    },

    /**
     * Revoke every phone whose token came from another dashboard password, at
     * once: the password is read at startup, so a change takes effect when the
     * server starts with it. Each revoke fires onRevoked, which also revokes the
     * phone's backend device. Returns how many phones were revoked.
     *
     * Nothing happens while no password is in force: serverConfig.ts reads a
     * missing or unreadable file as "no password", and phone routes are refused
     * then anyway. A phone is revoked once a different password is set.
     */
    revokeStaleCredentials(): number {
      const epoch = currentEpoch();
      if (epoch === null) return 0;
      const stale = store.listLive().filter((rec) => rec.credentialEpoch !== epoch);
      stale.forEach(revokeRecord);
      return stale.length;
    },

    /**
     * Plan 18 (accountDeviceReconcile.ts): the live records made through the account, each with the backend
     * device it was enrolled as. Waiting ones too. Never a token, a hash or a confirm code.
     */
    accountDeviceRecords(): AccountDeviceRecord[] {
      return store.listLive()
        .filter((rec) => rec.origin === 'account' && rec.accountPhoneId)
        .map((rec) => ({
          id: rec.id,
          label: rec.label,
          platform: rec.platform,
          status: rec.status,
          backendDeviceId: rec.accountPhoneId as string,
          accountEmail: rec.accountEmail,
        }));
    },

    /**
     * Plan 18: the account signed this record's backend device out (accountDeviceReconcile.ts). The record is
     * revoked like a local Revoke for everything the device could do here (onRevoked: its sessions and sockets
     * end at once, its key is refused from now on). It is NOT this machine's owner removing it, so
     * onRemovedByOwner is not called: nothing is pushed back to the backend and nothing joins the deny list.
     * Only ever a record made through the account: false, and nothing done, for any other.
     */
    revokeSignedOut(id: string): boolean {
      const rec = store.get(id);
      if (!rec || rec.status === 'revoked' || rec.origin !== 'account' || !rec.accountPhoneId) return false;
      revokeRecord(rec);
      return true;
    },

    /** Test seam: how many pairing codes are open. */
    openCodeCount(): number {
      pruneCodes();
      return codes.size;
    },
  };
}

export type DeviceAuth = ReturnType<typeof createDeviceAuth>;
