// The Full Client for the Mac App Store. Same app as electron-builder.client.cjs (no server, PTY or hooks), packed
// with Electron's MAS build inside the App Sandbox. Only the Clients fit the sandbox: Full and Lite run agent CLIs,
// install hooks into ~/.claude and open any project folder, which the sandbox forbids.
//
//   AASC_MAS_PROFILE=<path>.provisionprofile npm run electron:build:full-client:mas      (App Store upload, .pkg)
//   AASC_MAS_DEV_PROFILE=<path>.provisionprofile npm run electron:build:full-client:mas-dev   (local sandbox test)
//
// The profiles come from the Apple Developer portal (team ZKV5T6HS8A, App ID below). Without one the app-group
// entitlement gets the app killed at launch, so neither build runs before the profile exists.
const client = require('./electron-builder.client.cjs');

const TEAM_ID = 'ZKV5T6HS8A';

function masOptions(profileEnv) {
  const profile = process.env[profileEnv];
  return {
    entitlements: 'electron/entitlements.mas.client.plist',
    entitlementsInherit: 'electron/entitlements.mas.client.inherit.plist',
    // The App Store signs with the sandbox, not the hardened runtime, and notarization doesn't apply.
    hardenedRuntime: false,
    ...(profile ? { provisioningProfile: profile } : {}),
    extendInfo: {
      // Electron's MAS framework refuses to start unless the app names the team that signed it.
      ElectronTeamID: TEAM_ID,
      // HTTPS and WebSocket TLS only: exempt from export documentation.
      ITSAppUsesNonExemptEncryption: false,
    },
  };
}

module.exports = {
  ...client,
  directories: { output: 'dist/full-client-mas' },
  mac: {
    ...client.mac,
    target: [{ target: 'mas', arch: ['universal'] }],
    category: 'public.app-category.developer-tools',
    minimumSystemVersion: '12.0',
  },
  mas: masOptions('AASC_MAS_PROFILE'),
  masDev: masOptions('AASC_MAS_DEV_PROFILE'),
};
