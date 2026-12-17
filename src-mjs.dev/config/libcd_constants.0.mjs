/**
 * Base library constants — Schema Version 0 (`src-mjs.dev/config/libcd_constants.0.mjs`).
 * Frozen v0 snapshot consumed by `libcd_constants.mjs` so future revisions (`.1.mjs`, schema-generated
 * configs, or `etc/` release layers) can evolve cleanly without breaking existing callers.
 */

export const CONSTANTS_VERSION= 0

export const LIBCD_HEADER_SIZE= 64
export const LIBCD_MAGIC= 'LKMAN001' // increments on breaking binary manifest format migrations
export const LIBCD_CONFIG= ''
export const LIBCD_IMPRINT_MAGIC= 0x118CD // hexspeak 'libcd' user-space marker for disk imprint manifests
export const LIBCD_JOURNAL_MAGIC= 0xCDCD // OS journal binary packet magic header
export const LIBCD_NODE_STRIDE= 32
export const LIBCD_NODE_CANARY_OFFSET= 3
export const LIBCD_NODE_CANARY_VALUE= 0xAA
export const LIBCD_CONTROL_SLOT_SIZE= 64

export const LIBCD_CONSTANTS_V0= Object.freeze({
    version: CONSTANTS_VERSION,
    header_size: LIBCD_HEADER_SIZE,
    magic: LIBCD_MAGIC,
    config: LIBCD_CONFIG,
    imprint_magic: LIBCD_IMPRINT_MAGIC,
    journal_magic: LIBCD_JOURNAL_MAGIC,
    node_stride: LIBCD_NODE_STRIDE,
    node_canary_offset: LIBCD_NODE_CANARY_OFFSET,
    node_canary_value: LIBCD_NODE_CANARY_VALUE,
    control_slot_size: LIBCD_CONTROL_SLOT_SIZE
})
