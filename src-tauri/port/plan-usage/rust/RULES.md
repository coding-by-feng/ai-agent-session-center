# Port rules

Behavior the port must keep exactly, learned from corrections. Every agent prompt rust-anything writes includes these rules. Edit them by hand, or add one with `rust-anything rules --add`.

- Date strings are parsed as ISO 8601 only (V8's ISO extras kept); V8's legacy Date.parse fallback for non-ISO strings is not ported (user decision 2026-11-30: real files write ISO or epoch numbers)
