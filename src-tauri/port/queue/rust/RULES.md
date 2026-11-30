# Port rules

Behavior the port must keep exactly, learned from corrections. Every agent prompt rust-anything writes includes these rules. Edit them by hand, or add one with `rust-anything rules --add`.

- Size check waived for sessionQueueCodec (user, 2026-11-30): exact JSON.stringify/JSON.parse emulation needs 361 lines against a 281 limit; every other gate check passes, held-out included.
