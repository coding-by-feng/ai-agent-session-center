/**
 * Review links (Dec 19 2026): an owner-made pairing link for a computer that approves itself and stays valid for
 * days, so someone the owner can't watch for (an App Store reviewer) can pair a Client at any time. A normal link
 * lives ten minutes, once, and waits for Allow (deviceAuth.ts); this one takes a bounded number of computers until
 * it expires or the owner revokes it, and revoking it revokes every computer that paired through it.
 *
 * Only the code's hash is kept, in <data>/review-links.json (mode 600), so a restart keeps the link working.
 * Phones can't use it: they always wait for Allow.
 */
import { randomBytes, randomInt } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { hashSecret } from './deviceAuth.js';

export const MAX_REVIEW_LINK_DAYS = 14;
export const MAX_REVIEW_LINK_USES = 10;
export const MAX_OPEN_REVIEW_LINKS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Same alphabet and length as a pairing code (≈ 50 bits): the Clients already in users' hands accept exactly ten
 * characters (pairingLinkRules.ts MAC_CODE). Guessing it over days is what /pair's rate limit stops (five wrong
 * codes, then a fifteen-minute block per address).
 */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 10;

const RecordSchema = z.object({
  codeRef: z.string().regex(/^[0-9a-f]{32}$/),
  codeHash: z.string().regex(/^[0-9a-f]{64}$/),
  label: z.string().max(80),
  createdAt: z.number(),
  expiresAt: z.number(),
  usesLeft: z.number().int().min(0),
  deviceIds: z.array(z.string()).max(MAX_REVIEW_LINK_USES),
});
type ReviewLinkRecord = z.infer<typeof RecordSchema>;
const FileSchema = z.object({ links: z.array(RecordSchema) });

export interface ReviewLinkView {
  codeRef: string;
  label: string;
  createdAt: number;
  expiresAt: number;
  usesLeft: number;
  pairedDevices: number;
}

export class ReviewLinkLimitError extends Error {
  constructor() {
    super(`At most ${MAX_OPEN_REVIEW_LINKS} review links can be open at once. Revoke one first.`);
  }
}

export interface ReviewLinksOptions {
  /** The JSON file; null keeps links in memory only (tests). */
  file: string | null;
  now?: () => number;
  warn?: (message: string) => void;
}

const toView = (rec: ReviewLinkRecord): ReviewLinkView => ({
  codeRef: rec.codeRef,
  label: rec.label,
  createdAt: rec.createdAt,
  expiresAt: rec.expiresAt,
  usesLeft: rec.usesLeft,
  pairedDevices: rec.deviceIds.length,
});

export function createReviewLinks(opts: ReviewLinksOptions) {
  const now = opts.now ?? Date.now;
  let links: ReviewLinkRecord[] = load();

  function load(): ReviewLinkRecord[] {
    if (!opts.file) return [];
    let raw: string;
    try {
      raw = readFileSync(opts.file, 'utf8');
    } catch {
      return [];
    }
    try {
      return FileSchema.parse(JSON.parse(raw)).links;
    } catch {
      // A damaged file opens nothing: no link works until a new one is made.
      opts.warn?.(`Ignoring ${opts.file}: it isn't a valid review-link file`);
      return [];
    }
  }

  function save(): void {
    if (!opts.file) return;
    const tmp = `${opts.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ links }, null, 2), { mode: 0o600 });
    renameSync(tmp, opts.file);
  }

  /** Expired links stop working, but stay listed (and revocable) until revoked: their computers are still paired. */
  const isOpen = (rec: ReviewLinkRecord): boolean => rec.expiresAt > now() && rec.usesLeft > 0;

  return {
    create(input: { days: number; uses: number; label?: string }): { code: string; view: ReviewLinkView } {
      if (links.filter(isOpen).length >= MAX_OPEN_REVIEW_LINKS) throw new ReviewLinkLimitError();
      const days = Math.min(Math.max(Math.floor(input.days), 1), MAX_REVIEW_LINK_DAYS);
      const uses = Math.min(Math.max(Math.floor(input.uses), 1), MAX_REVIEW_LINK_USES);
      let code = '';
      for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
      const at = now();
      const rec: ReviewLinkRecord = {
        codeRef: randomBytes(16).toString('hex'),
        codeHash: hashSecret(code),
        label: (input.label ?? 'Review').replace(/[\x00-\x1F\x7F-\x9F]+/g, ' ').trim().slice(0, 80) || 'Review',
        createdAt: at,
        expiresAt: at + days * DAY_MS,
        usesLeft: uses,
        deviceIds: [],
      };
      links = [...links, rec];
      save();
      return { code, view: toView(rec) };
    },

    /**
     * Spend one use of the link whose code hashes to `codeHash`. Returns its reference, or null when no open link
     * has that code. The caller records the new computer with `paired`.
     */
    take(codeHash: string): string | null {
      const rec = links.find((l) => l.codeHash === codeHash);
      if (!rec || !isOpen(rec)) return null;
      links = links.map((l) => (l === rec ? { ...l, usesLeft: l.usesLeft - 1 } : l));
      save();
      return rec.codeRef;
    },

    paired(codeRef: string, deviceId: string): void {
      links = links.map((l) => (l.codeRef === codeRef ? { ...l, deviceIds: [...l.deviceIds, deviceId] } : l));
      save();
    },

    list(): ReviewLinkView[] {
      return links.map(toView);
    },

    /** Remove the link. Returns the ids of the computers that paired through it (to revoke), or null if unknown. */
    revoke(codeRef: string): string[] | null {
      const rec = links.find((l) => l.codeRef === codeRef);
      if (!rec) return null;
      links = links.filter((l) => l !== rec);
      save();
      return rec.deviceIds;
    },
  };
}

export type ReviewLinks = ReturnType<typeof createReviewLinks>;
