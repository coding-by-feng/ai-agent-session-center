# Port rules

Behavior the port must keep exactly, learned from corrections. Every agent prompt rust-anything writes includes these rules. Edit them by hand, or add one with `rust-anything rules --add`.

- OPEN, not waived: sessionQueueCodec fails the size check (364 lines, limit 281). The waiver given on 2026-11-30 rested on a wrong claim that the port was exact, and the user withdrew it: NOT DONE until P3 rewrites the JSON layer (UTF-16 keys, no wire markers).
- Known differences from Node, in no recorded case: object keys holding a lone surrogate, a `__proto__` key, and stored objects shaped like a wire marker (`{"$undefined":true}`, `{"$num":"NaN"}`).

- 2026-11-30: superseded by src-tauri/server/src/queue_codec.rs on liteplus-jsjson, which has none of the differences above. This crate stays as a record; its gate still fails on size.
