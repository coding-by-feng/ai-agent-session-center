// Moves a Node server's clock on, for a check: $PARITY_SKEW is a file that holds the milliseconds.
import { readFileSync } from 'node:fs';
const real = Date.now;
let at = 0, skew = 0;
Date.now = () => {
  const now = real();
  if (now - at > 50) { at = now; try { skew = Number(readFileSync(process.env.PARITY_SKEW, 'utf8')) || 0; } catch { skew = 0; } }
  return now + skew;
};
