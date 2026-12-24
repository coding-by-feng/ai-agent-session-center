// start-server.cjs — runs the AASC Node server for the Lite Plus shell (docs/plans/lite-plus.md, P1).
// The shell (src-tauri/app) sets every input through the environment (liteplus-core sidecar.rs):
//   AASC_LITEPLUS_BUNDLE   the staged dist/server-bundle.cjs (its dist/client is the Lite Plus UI)
//   AASC_LITEPLUS_PORT     the port the shell chose
//   AASC_LITEPLUS_VERSION  what the server tells AASC Cloud about this install
//   APP_USER_DATA          Lite Plus's own data folder
// It prints `AASC_LITEPLUS_READY <port>` once the server listens, and shuts the server down when the
// shell stops it (SIGTERM) or goes away (its stdin closes).
'use strict';

const bundlePath = process.env.AASC_LITEPLUS_BUNDLE;
const port = Number(process.env.AASC_LITEPLUS_PORT);
if (!bundlePath || !Number.isInteger(port) || port <= 0) {
  console.error('start-server: AASC_LITEPLUS_BUNDLE and AASC_LITEPLUS_PORT are required');
  process.exit(2);
}

const server = require(bundlePath);
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  Promise.resolve(server.shutdownServer?.())
    .catch((err) => console.error('start-server: shutdown failed:', err instanceof Error ? err.message : err))
    .finally(() => process.exit(code));
}
process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));
process.stdin.on('end', () => stop(0));
process.stdin.resume();

server
  .startServer(port, {
    // No OS keychain in P1: the cloud device token is then never stored (cloud is off in Lite Plus).
    cloudEncryption: {
      isAvailable: () => false,
      encrypt: () => { throw new Error('no keychain in Lite Plus P1'); },
      decrypt: () => { throw new Error('no keychain in Lite Plus P1'); },
    },
    appInfo: { version: process.env.AASC_LITEPLUS_VERSION || '0.0.0', lite: true },
  })
  .then((listening) => console.log(`AASC_LITEPLUS_READY ${listening}`))
  .catch((err) => {
    console.error('start-server:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
