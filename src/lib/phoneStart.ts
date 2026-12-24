/**
 * phoneStart — a phone's other ways to start a session (Dec 24 2026): on another computer over SSH, inside tmux, or
 * with a command of one's own. All need Full control (server/mobile/phoneFullRoutes.ts isFullLaunch).
 */
import type { CreateTerminalRequest } from '@/types/api';

export interface PhoneStart {
  /** '': the agent picked in the form. */
  ownCommand: string;
  /** null: this Mac. */
  ssh: PhoneSsh | null;
  tmux: 'none' | 'new' | 'attach';
  /** The tmux session to attach to. */
  tmuxName: string;
}

export interface PhoneSsh {
  host: string;
  username: string;
  /** '' is 22. */
  port: string;
  signIn: 'key' | 'password';
  /** '': SSH picks the key itself. */
  keyPath: string;
  password: string;
  /** The folder on that computer; '' is its home folder. */
  folder: string;
}

export const PLAIN_START: PhoneStart = { ownCommand: '', ssh: null, tmux: 'none', tmuxName: '' };
export const NEW_SSH: PhoneSsh = { host: '', username: '', port: '', signIn: 'key', keyPath: '', password: '', folder: '' };

export interface TmuxSessionRow {
  name: string;
  attached: boolean;
  windows: number;
}

/** Why it can't start yet, or null. */
export function startProblem(start: PhoneStart): string | null {
  const { ssh } = start;
  if (ssh && !ssh.host.trim()) return 'Enter the computer’s address';
  if (ssh && !ssh.username.trim()) return 'Enter the user name on that computer';
  if (ssh?.port.trim() && !(Number.isInteger(Number(ssh.port)) && Number(ssh.port) >= 1 && Number(ssh.port) <= 65535)) return 'The port is a number from 1 to 65535';
  if (ssh?.signIn === 'password' && !ssh.password) return 'Enter the password';
  if (start.tmux === 'attach' && !/^[A-Za-z0-9_.-]+$/.test(start.tmuxName)) return 'Choose a tmux session';
  return null;
}

function sshFields(ssh: PhoneSsh): Partial<CreateTerminalRequest> {
  return {
    host: ssh.host.trim(),
    username: ssh.username.trim(),
    ...(ssh.port.trim() ? { port: Number(ssh.port) } : {}),
    authMethod: ssh.signIn,
    ...(ssh.signIn === 'key' && ssh.keyPath ? { privateKeyPath: ssh.keyPath } : {}),
    ...(ssh.signIn === 'password' ? { password: ssh.password } : {}),
  };
}

/** What `start` adds to a launch request, or changes in it. {} for an ordinary start. */
export function startFields(start: PhoneStart): Partial<CreateTerminalRequest> {
  return {
    ...(start.ownCommand.trim() ? { command: start.ownCommand.trim() } : {}),
    ...(start.ssh ? { ...sshFields(start.ssh), workingDir: start.ssh.folder.trim() || '~', requireExistingDir: undefined } : {}),
    ...(start.tmux === 'new' ? { useTmux: true } : {}),
    ...(start.tmux === 'attach' ? { tmuxSession: start.tmuxName } : {}),
  };
}

export const isPlainStart = (start: PhoneStart): boolean => Object.keys(startFields(start)).length === 0;

async function readJson<T>(res: Response, fallback: string): Promise<T> {
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.error || fallback);
  return body;
}

export async function loadSshKeys(): Promise<Array<{ name: string; path: string }>> {
  return (await readJson<{ keys?: Array<{ name: string; path: string }> }>(await fetch('/api/ssh-keys'), 'Couldn’t read the Mac’s SSH keys')).keys ?? [];
}

/** The tmux sessions there now. Over SSH with a password there is no way to ask: type the name instead. */
export async function loadTmuxSessions(ssh: PhoneSsh | null): Promise<TmuxSessionRow[]> {
  const res = await fetch('/api/tmux-sessions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ssh ? sshFields(ssh) : {}),
  });
  return (await readJson<{ sessions?: TmuxSessionRow[] }>(res, 'Couldn’t read the tmux sessions')).sessions ?? [];
}
