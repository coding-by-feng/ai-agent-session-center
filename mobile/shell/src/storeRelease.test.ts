// What the stores ask of a build: Apple's privacy manifest (what the app's own Swift uses and what AASC Cloud
// keeps) and Google Play's app bundle beside the APK.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const mobile = resolve(__dirname, '../..');
const read = (path: string): string => readFileSync(resolve(mobile, path), 'utf8');

/** Apple's required-reason APIs, by the names Swift and Objective-C call them. */
const REASON_APIS: Record<string, RegExp> = {
  UserDefaults: /\bUserDefaults\b|@AppStorage/,
  SystemBootTime: /\bsystemUptime\b|\bmach_absolute_time\b/,
  FileTimestamp: /\b(?:creationDate|modificationDate|contentModificationDateKey|creationDateKey|attributesOfItem|getattrlist|f?stat)\b/,
  DiskSpace: /\b(?:volumeAvailableCapacity\w*|volumeTotalCapacity\w*|systemFreeSize|systemSize|statv?fs)\b/,
  ActiveKeyboards: /\bactiveInputModes\b/,
};

/** Every category declared, with its reasons. */
function declaredApis(manifest: string): Record<string, string[]> {
  const entry = /<key>NSPrivacyAccessedAPIType<\/key>\s*<string>NSPrivacyAccessedAPICategory(\w+)<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>([\s\S]*?)<\/array>/g;
  return Object.fromEntries([...manifest.matchAll(entry)].map(([, name, reasons]) =>
    [name, [...reasons.matchAll(/<string>([^<]+)<\/string>/g)].map((m) => m[1])]));
}

describe('the iOS privacy manifest', () => {
  it('declares exactly the required-reason APIs the app calls', () => {
    const app = resolve(mobile, 'ios/App/App');
    const code = readdirSync(app).filter((f) => /\.(swift|m|h)$/.test(f))
      .map((f) => readFileSync(resolve(app, f), 'utf8').replace(/\/\/.*$/gm, '')).join('\n');
    const used = Object.keys(REASON_APIS).filter((name) => REASON_APIS[name].test(code)).sort();
    expect(used).toContain('UserDefaults');
    const declared = declaredApis(read('ios/App/App/PrivacyInfo.xcprivacy'));
    expect(Object.keys(declared).sort()).toEqual(used);
    expect(declared.UserDefaults).toEqual(['CA92.1']);
    expect(declared.SystemBootTime).toEqual(['35F9.1']);
  });

  it('says the app never tracks, and names what an AASC Cloud account keeps', () => {
    const manifest = read('ios/App/App/PrivacyInfo.xcprivacy');
    expect(manifest).toMatch(/<key>NSPrivacyTracking<\/key>\s*<false\/>/);
    expect(manifest).toMatch(/<key>NSPrivacyTrackingDomains<\/key>\s*<array\/>/);
    const kept = [...manifest.matchAll(/<string>NSPrivacyCollectedDataType([A-Z]\w+)<\/string>/g)].map((m) => m[1])
      .filter((name) => !name.startsWith('Purpose'));
    expect(kept).toEqual(['EmailAddress', 'UserID', 'DeviceID', 'OtherDataTypes']);
  });

  it('ships inside the app target', () => {
    const project = read('ios/App/App.xcodeproj/project.pbxproj');
    const appResources = /504EC3021FED79650016851F \/\* Resources \*\/ = \{[\s\S]*?\};/.exec(project)?.[0] ?? '';
    expect(appResources).toContain('PrivacyInfo.xcprivacy in Resources');
  });
});

describe('the signed Android release', () => {
  it('builds the APK and the Google Play bundle, and checks who signed both', () => {
    const script = read('scripts/build-signed-apk.sh');
    expect(script).toMatch(/gradlew assembleRelease bundleRelease/);
    expect(script).toContain('outputs/bundle/release/app-release.aab');
    expect(script).toMatch(/check_signer "\$apk"/);
    expect(script).toMatch(/check_signer "\$aab"/);
  });
});
