/**
 * A team member's computer connects to another member's shared computer (Dec 19 2026, device-parity plan Part E).
 *
 * Like an account computer's connect (accountDirectory.ts), and through the same address loop (`enrollAcross`):
 *   1. read the team again from this computer's own server (GET /api/resources/cloud/groups/:id, loopback); an address
 *      is never taken from the page. The machine must be shared with the team, connectable, and not this computer's;
 *   2. probe its addresses; at the first that answers, ask the local server for a team ticket bound to a fresh key
 *      (POST …/groups/:id/machines/:deviceId/ticket, 60 s, one use);
 *   3. POST <address>/api/mobile/enroll-member, and open the answer with the TEAM seal domain, so an answer meant for an
 *      account computer never opens here, nor this one there.
 * The device it gets there reaches only Peer Control's session routes, as far as that computer's grants allow.
 *
 * Pure: fetch and the random source are injected. The ticket, seal secret, private key and token never reach a log.
 */
import { TEAM_ACCESS_SEAL_INFO, B64U43 } from './accessSeal.js'
import {
  askLocal, enrollAcross, localOrigin, refusalCode,
  type AccountClientDeps, type AccountConnectResult, type AccountTarget, type LocalServer, type TicketResult,
} from './accountDirectory.js'
import { isPrivateLanAddress, isPublicAddress, isTailnetAddress } from './pairingLinkRules.js'
import { isTlsPin } from './pinnedTransport.js'
import { commonRefusal, jsonField, type JsonAnswer } from './remoteClient.js'

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const fail = (error: string): AccountConnectResult => ({ ok: false, error })
const SILENT = 'AASC Cloud didn’t answer. Try again.'

export interface TeamMachine {
  name: string
  teamName: string
  connectable: boolean
  mine: boolean
  target: AccountTarget | null
}

function addresses(raw: unknown): AccountTarget | null {
  if (!raw || typeof raw !== 'object') return null
  const port = jsonField(raw, ['port'])
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535) return null
  const pick = (key: string, ok: (a: string) => boolean): string | null => {
    const v = jsonField(raw, [key])
    return typeof v === 'string' && ok(v) ? v : null
  }
  const fp = jsonField(raw, ['fp'])
  return {
    lan: pick('lan', isPrivateLanAddress),
    tailnet: pick('tailnet', isTailnetAddress),
    publicAddress: pick('public', isPublicAddress),
    port,
    // The machine's TLS pin as the team lists it (Dec 24 2026); without it only Tailscale is dialled.
    ...(isTlsPin(fp) ? { tlsFingerprint: fp } : {}),
  }
}

/** The team machine as this computer's own server reads it from the team, or an error sentence. */
export async function readTeamMachine(
  deps: AccountClientDeps, local: LocalServer, teamId: string, machineId: string,
): Promise<{ ok: true; machine: TeamMachine } | { ok: false; error: string }> {
  const origin = localOrigin(local)
  if (!origin) return { ok: false, error: 'AASC is still starting on this computer. Try again in a moment.' }
  let a: JsonAnswer
  try {
    a = await askLocal(deps, origin, local, 'GET', `/api/resources/cloud/groups/${teamId}`)
  } catch {
    return { ok: false, error: SILENT }
  }
  const code = refusalCode(a)
  if (a.status === 409) return { ok: false, error: 'Sign in to AASC Cloud on this computer first.' }
  if (code === 'group_not_found') return { ok: false, error: 'You’re no longer in that team.' }
  if (code === 'forbidden') return { ok: false, error: 'Sign in to AASC Cloud again on this computer to use teams.' }
  if (a.status !== 200) return { ok: false, error: SILENT }
  const teamName = jsonField(a.data, ['data', 'name'])
  const machines = jsonField(a.data, ['data', 'machines'])
  if (typeof teamName !== 'string' || !Array.isArray(machines)) return { ok: false, error: SILENT }
  const raw = machines.find((m) => jsonField(m, ['deviceId']) === machineId)
  if (!raw) return { ok: false, error: 'That computer is no longer shared with the team.' }
  const name = jsonField(raw, ['name'])
  return {
    ok: true,
    machine: {
      name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : 'A team computer',
      teamName: teamName.slice(0, 80),
      connectable: jsonField(raw, ['connectable']) === true,
      mine: jsonField(raw, ['mine']) === true,
      target: addresses(jsonField(raw, ['paths'])),
    },
  }
}

async function askTeamTicket(
  deps: AccountClientDeps, local: LocalServer, teamId: string, machineId: string, clientKey: string,
): Promise<TicketResult> {
  const origin = localOrigin(local)
  if (!origin) return { ok: false, error: SILENT }
  let a: JsonAnswer
  try {
    a = await askLocal(deps, origin, local, 'POST', `/api/resources/cloud/groups/${teamId}/machines/${machineId}/ticket`, { clientKey })
  } catch {
    return { ok: false, error: SILENT }
  }
  const code = refusalCode(a)
  if (code === 'machine_not_found') return { ok: false, error: 'That computer is no longer shared with the team.' }
  if (code === 'group_not_found') return { ok: false, error: 'You’re no longer in that team.' }
  if (code === 'rate_limited' || a.status === 429) return { ok: false, error: 'Too many tries. Wait a minute, then try again.' }
  const ticket = jsonField(a.data, ['data', 'ticket'])
  const sealSecret = jsonField(a.data, ['data', 'sealSecret'])
  if ((a.status !== 200 && a.status !== 201) || typeof ticket !== 'string' || !B64U43.test(ticket)
    || typeof sealSecret !== 'string' || !B64U43.test(sealSecret)) return { ok: false, error: SILENT }
  return { ok: true, ticket, sealSecret }
}

function teamRefusal(name: string, a: JsonAnswer): string {
  switch (jsonField(a.data, ['code'])) {
    case 'INVALID_TICKET': return `${name} refused the sign-in. Try again.`
    case 'CLIENT_REVOKED': return `${name}’s owner removed this computer from the team’s access.`
    case 'TEAM_ENROLL_OFF': return `${name} isn’t open to its teams right now.`
    case 'BUSY':
    case 'ENROLL_BUSY': return `${name} is busy. Try again in a few seconds.`
    case 'CLOUD_UNAVAILABLE': return `${name} couldn’t reach AASC Cloud. Try again in a moment.`
    default:
  }
  const common = commonRefusal(a)
  if (common) return common
  if (a.status === 404 || a.status === 400) return `Update AASC on ${name} to connect through a team.`
  return `Connecting to ${name} failed (${a.status}).`
}

/** Connect this computer to a team computer. `teamId` and `machineId` come from the page, so they are checked here. */
export async function connectThroughTeam(
  deps: AccountClientDeps, local: LocalServer, teamId: string, machineId: string,
): Promise<AccountConnectResult & { teamName?: string }> {
  if (!ID.test(teamId) || !ID.test(machineId)) return fail('That computer is no longer shared with the team.')
  const read = await readTeamMachine(deps, local, teamId, machineId)
  if (read.ok === false) return fail(read.error)
  const { machine } = read
  if (machine.mine) return fail('That computer is yours: connect to it from your devices.')
  if (!machine.connectable) return fail(`${machine.name} needs to sign in to AASC Cloud again first.`)
  if (!machine.target) return fail(`${machine.name} isn’t sharing an address with the team yet.`)
  const out = await enrollAcross(deps, {
    name: machine.name, machineId, target: machine.target, enrollPath: '/api/mobile/enroll-member', sealInfo: TEAM_ACCESS_SEAL_INFO,
    ticket: (clientKey) => askTeamTicket(deps, local, teamId, machineId, clientKey),
    refusal: teamRefusal,
  })
  return out.ok ? { ...out, teamName: machine.teamName } : out
}
