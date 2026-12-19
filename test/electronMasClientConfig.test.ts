// electronMasClientConfig.test.ts — the Mac App Store Full Client: sandboxed, Electron's MAS build, and nothing the
// App Store or the sandbox refuses.
import { describe, it, expect, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const CONFIG = '../electron-builder.full-client-mas.cjs';
interface MasOptions {
  entitlements: string; entitlementsInherit: string; hardenedRuntime: boolean; provisioningProfile?: string;
  extendInfo: Record<string, unknown>;
}
interface Config {
  appId: string; extraMetadata: Record<string, unknown>; directories: { output: string };
  mac: { target: Array<{ target: string; arch: string[] }> }; mas: MasOptions; masDev: MasOptions;
}
const load = (): Config => {
  delete require.cache[require.resolve(CONFIG)];
  return require(CONFIG) as Config;
};
const plistKeys = (file: string) => [...readFileSync(file, 'utf8').matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]);

afterEach(() => {
  delete process.env.AASC_MAS_PROFILE;
  delete process.env.AASC_MAS_DEV_PROFILE;
});

describe('the Mac App Store Full Client', () => {
  it('is the Full Client: same app ID and data folder, own output folder', () => {
    const config = load();
    const client = require('../electron-builder.client.cjs') as Config;
    expect(config.appId).toBe(client.appId);
    expect(config.extraMetadata).toEqual(client.extraMetadata);
    expect(config.directories.output).toBe('dist/full-client-mas');
    expect(config.mac.target).toEqual([{ target: 'mas', arch: ['universal'] }]);
  });

  it.each(['mas', 'masDev'] as const)('%s runs sandboxed with the team ID Electron\'s MAS build needs', (key) => {
    const options = load()[key];
    expect(options.hardenedRuntime).toBe(false);
    expect(options.extendInfo.ElectronTeamID).toBe('ZKV5T6HS8A');
    expect(options.extendInfo.ITSAppUsesNonExemptEncryption).toBe(false);
    expect(plistKeys(options.entitlements)).toContain('com.apple.security.app-sandbox');
    expect(plistKeys(options.entitlementsInherit)).toEqual(expect.arrayContaining([
      'com.apple.security.app-sandbox', 'com.apple.security.inherit',
    ]));
  });

  it('asks only for what a remote-only window uses', () => {
    const keys = plistKeys('electron/entitlements.mas.client.plist');
    expect(keys).toEqual(expect.arrayContaining([
      'com.apple.security.network.client', 'com.apple.security.device.audio-input',
      'com.apple.security.files.user-selected.read-write', 'com.apple.security.application-groups',
    ]));
    // Listening, Apple Events, other people's libraries and temporary exceptions get an app rejected or aren't needed.
    for (const forbidden of [
      'com.apple.security.network.server', 'com.apple.security.automation.apple-events',
      'com.apple.security.cs.disable-library-validation',
    ]) expect(keys).not.toContain(forbidden);
    expect(keys.some((k) => k.includes('temporary-exception'))).toBe(false);
  });

  it('names the app group after the team and the app ID, or Electron\'s helpers are refused', () => {
    const { appId } = load();
    expect(readFileSync('electron/entitlements.mas.client.plist', 'utf8')).toContain(`<string>ZKV5T6HS8A.${appId}</string>`);
  });

  it('takes each provisioning profile from its own variable and leaves it out when unset', () => {
    expect(load().mas.provisioningProfile).toBeUndefined();
    process.env.AASC_MAS_PROFILE = '/tmp/store.provisionprofile';
    process.env.AASC_MAS_DEV_PROFILE = '/tmp/dev.provisionprofile';
    const config = load();
    expect(config.mas.provisioningProfile).toBe('/tmp/store.provisionprofile');
    expect(config.masDev.provisioningProfile).toBe('/tmp/dev.provisionprofile');
  });
});

describe('the Client package check on a Mac App Store build', () => {
  // electron-builder names a MAS build's platform 'mas'; the check once looked for app.asar outside the .app and failed.
  it('finds the .app for the mas platform as it does for darwin', () => {
    const { electronBinary } = require('../scripts/verify-client-package.cjs') as { electronBinary: (c: unknown) => string };
    const packager = { appInfo: { productFilename: 'AASC' }, executableName: 'aasc' };
    expect(electronBinary({ appOutDir: 'out', electronPlatformName: 'mas', packager })).toBe('out/AASC.app');
  });
});
