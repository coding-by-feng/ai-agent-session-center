// test/serverTestSetup.ts — runs before every server test file (vitest.config.ts setupFiles).
//
// Central sessions (server/mcp) were off by default from Oct 28 to Dec 4 2026. The suites that exercise them
// were written against the feature being on, so each file starts with `mcp.enabled: true` in the
// loaded config; a test that needs the switch off still sets `config.mcp = { enabled: false }`, and
// test/mcp/runtime.test.ts deletes it to check the real default.
import { config } from '../server/serverConfig.js';

config.mcp = { ...config.mcp, enabled: true };

// "Always allow" grants (server/mcp/grants.ts) never touch a real data folder: each test file gets its own file
// under the OS temp dir, so a test that grants writes nowhere a person's AASC reads.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.AASC_CENTRAL_GRANTS_FILE ??= join(tmpdir(), `aasc-test-grants-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
// Prompt images (server/promptImages.ts, Dec 4 2026): a test's `[Image #N]` prompt must not copy into ./data.
process.env.AASC_PROMPT_IMAGES_DIR ??= join(tmpdir(), `aasc-test-prompt-images-${process.pid}-${Math.random().toString(36).slice(2)}`);
