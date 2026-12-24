// fullControlWiring.ts — Full control (fullControl.ts) joined to this server: the live connection's Commands rule,
// the list of command lines, and the phone's own routes.

import type { Router } from 'express';
import { extractToken, getTokenDeviceId } from '../authManager.js';
import { secureChannel } from '../projectTransfer/wiring.js';
import { getForegroundProcess } from '../sshManager.js';
import { closePhoneShells, setPhoneShellRule } from '../wsManager.js';
import { createFullControl, type FullControl } from './fullControl.js';
import { dropArriving } from './fullControlGrant.js';
import { createFullControlRouter } from './fullControlRouter.js';
import { createShellLines, setShellLines } from './shellLines.js';

export function createFullControlWiring(proofFor: (deviceId: string, nonce: string) => string | null): { control: FullControl; router: Router } {
  const control = createFullControl({
    proofFor,
    onLocked: (deviceId) => {
      closePhoneShells(deviceId);
      dropArriving(deviceId);
      lines.forget(deviceId);
    },
  });
  const lines = createShellLines({ control, foregroundProcess: getForegroundProcess });
  setShellLines(lines);
  setPhoneShellRule({ isOpen: (deviceId) => control.stateOf(deviceId) === 'open', typed: lines.typed });
  const router = createFullControlRouter({
    control,
    phoneOf: (req) => getTokenDeviceId(extractToken(req)),
    isEncrypted: secureChannel,
  });
  return { control, router };
}
