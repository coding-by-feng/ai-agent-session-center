/**
 * The key this app's own window sends to its server's /api/computers (plan Part A security review, Dec 19 2026).
 *
 * Made once per launch in the main process and handed to the server in memory (startServer's options) and to this
 * app's pages only through the preload (`remote:windowKey`, answered for the local app's own frames). It is written
 * to no file, environment variable or log, so an agent session or script on this Mac, which passes every loopback
 * check, still cannot act on a paired computer at the level its owner set for people.
 */
import { randomBytes } from 'node:crypto'

const KEY = randomBytes(32).toString('hex')

export function computersWindowKey(): string {
  return KEY
}
