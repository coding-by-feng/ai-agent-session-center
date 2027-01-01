/**
 * XClaudeDevices — XClaude's two parts (Jan 2 2027): the sign-in, which lives under "Add a device" since it adds
 * servers, and the signed-in person's servers, which stay in the devices list with the other computers to open.
 * Signed out, the list shows nothing of it.
 */
import type { RemoteComputersAPI } from '@/types/electron';
import Button from '@/components/ui/Button';
import styles from '@/styles/modules/XClaudeDevices.module.css';
import { useXClaude, type XClaude } from './useXClaude';

type Request = NonNullable<RemoteComputersAPI['xclaude']>;

/** Sign in, the code to enter there, or sign out. */
export function XClaudeSignIn({ xclaude }: { xclaude: XClaude }) {
  const { view, message, busy, run } = xclaude;
  return (
    <div className={styles.part}>
      {view.state === 'out' && (
        <>
          <Button disabled={busy} onClick={() => void run('login')}>Sign in with XClaude</Button>
          {view.warning && <span role="status">{view.warning}</span>}
        </>
      )}
      {view.state === 'pending' && (
        <div role="status">Enter this code on xclaude.dev <strong>{view.code}</strong></div>
      )}
      {view.state === 'ready' && (
        <span>{view.workspaces.length === 0 ? 'Signed in. No active dedicated VPS.' : 'Signed in. Your servers are in the devices list at the top.'}</span>
      )}
      {view.state !== 'out' && (
        <Button variant="quiet" disabled={busy} onClick={() => void run('logout')}>
          {view.state === 'pending' ? 'Cancel' : 'Sign out of XClaude'}
        </Button>
      )}
      {message && <span role="alert">{message}</span>}
    </div>
  );
}

/** The servers to open; nothing until the person is signed in and has one. */
export function XClaudeServers({ xclaude }: { xclaude: XClaude }) {
  const { view, message, busy, run } = xclaude;
  if (view.state !== 'ready' || view.workspaces.length === 0) return null;
  return (
    <section aria-label="My XClaude VPS" className={`${styles.part} ${styles.servers}`}>
      <strong>My XClaude VPS</strong>
      {view.workspaces.map((w) => (
        <Button key={w.id} size="sm" disabled={busy} onClick={() => void run('connect', w.id)}>
          Open VPS {w.id.slice(0, 8)}
        </Button>
      ))}
      {message && <span role="alert">{message}</span>}
    </section>
  );
}

export function XClaudeSignInCard({ request }: { request: Request }) {
  return <XClaudeSignIn xclaude={useXClaude(request)} />;
}

export function XClaudeServerList({ request }: { request: Request }) {
  return <XClaudeServers xclaude={useXClaude(request)} />;
}
