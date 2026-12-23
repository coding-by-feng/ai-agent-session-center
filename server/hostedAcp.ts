import { remoteAcp } from './remoteAcp.js';
import type { HostedConfig } from './hostedConfig.js';
import {
  extractToken,
  getTokenHostedIdentity,
  getTokenLineage,
  getTokenDeviceId,
} from './authManager.js';
import { currentHostedOwner } from './hostedAuthority.js';
import { hostedSessionAllowed } from './hostedAccess.js';

// Mounted only behind authMiddleware. A paired desktop has a computer token, not a phone token.
export function hostedAcp(hosted: HostedConfig, env: NodeJS.ProcessEnv = process.env) {
  return remoteAcp(
    {
      binary: env.AASC_ACP_BINARY ?? '',
      project: env.AASC_ACP_PROJECT ?? '',
    },
    (req) => {
      const token = extractToken(req);
      const identity = getTokenHostedIdentity(token);
      const owner = currentHostedOwner(hosted);
      const lineage = getTokenLineage(token);
      if (
        !lineage ||
        getTokenDeviceId(token) ||
        !hostedSessionAllowed(hosted, req) ||
        identity?.accessMode !== 'use' ||
        owner?.accessMode !== 'use' ||
        owner.sub !== identity.sub ||
        owner.ownerEpoch !== identity.ownerEpoch
      )
        return null;
      return JSON.stringify([hosted.orderId, identity.sub, identity.ownerEpoch, lineage]);
    },
  );
}
