/**
 * Versioned constants router (`src-mjs.dev/config/libcd_constants.mjs`).
 * Exposes the active constants version (`v0` via `libcd_constants.0.mjs`), frozen version lookup,
 * and safe null-prototype override resolution for `etc/` release layers and future schema generations.
 */

// 2p
import { invariant } from '../lib/libcd_invariant.mjs'
import {
    CONSTANTS_VERSION as V0_VERSION,
    LIBCD_CONSTANTS_V0,
    LIBCD_HEADER_SIZE,
    LIBCD_MAGIC,
    LIBCD_CONFIG,
    LIBCD_IMPRINT_MAGIC,
    LIBCD_JOURNAL_MAGIC,
    LIBCD_NODE_STRIDE,
    LIBCD_NODE_CANARY_OFFSET,
    LIBCD_NODE_CANARY_VALUE,
    LIBCD_CONTROL_SLOT_SIZE
} from './libcd_constants.0.mjs'

export const LIBCD_CONSTANTS_ACTIVE_VERSION= V0_VERSION

const _constants_versions= new Map([
    [V0_VERSION, LIBCD_CONSTANTS_V0]
])

export const LIBCD_CONSTANTS= LIBCD_CONSTANTS_V0
export const LIBCD_CONSTANTS_VERSION= LIBCD_CONSTANTS_ACTIVE_VERSION

// Re-export active version constants for direct zero-overhead static imports
export {
    LIBCD_HEADER_SIZE,
    LIBCD_MAGIC,
    LIBCD_CONFIG,
    LIBCD_IMPRINT_MAGIC,
    LIBCD_JOURNAL_MAGIC,
    LIBCD_NODE_STRIDE,
    LIBCD_NODE_CANARY_OFFSET,
    LIBCD_NODE_CANARY_VALUE,
    LIBCD_CONTROL_SLOT_SIZE
}

/**
 * space-prefixed function: constants_version
 * returns the currently active base constants schema version.
 * @returns {number}
 */
export function constants_version() {
    return LIBCD_CONSTANTS_ACTIVE_VERSION
}

/**
 * space-prefixed function: constants_has_version
 * checks whether a constants version is registered.
 * @param {number} version
 * @returns {boolean}
 */
export function constants_has_version(version) {
    return _constants_versions.has(version)
}

/**
 * space-prefixed function: constants_get
 * retrieves the frozen constants table for `version` (or a specific key safely via Object.hasOwn).
 * @param {number} [version= LIBCD_CONSTANTS_ACTIVE_VERSION]
 * @param {string} [key= undefined]
 * @returns {*}
 */
export function constants_get(version= LIBCD_CONSTANTS_ACTIVE_VERSION, key= undefined) {
    var table= _constants_versions.get(version)
    invariant(table !== undefined, `UNKNOWN_CONSTANTS_VERSION: ${version}`)
    if (key === undefined) {
        return table
    }
    invariant(Object.hasOwn(table, key), `UNKNOWN_CONSTANT_KEY: '${key}' in v${version}`)
    return table[key]
}

/**
 * space-prefixed function: constants_resolve
 * creates a frozen null-prototype constants snapshot by layering known overrides atop a base version.
 * @param {Object|null} [overrides= null]
 * @param {number} [version= LIBCD_CONSTANTS_ACTIVE_VERSION]
 * @returns {Object}
 */
export function constants_resolve(overrides= null, version= LIBCD_CONSTANTS_ACTIVE_VERSION) {
    var base= constants_get(version)
    var resolved= Object.create(null)
    var keys= Object.keys(base)
    var i= 0
    while (i < keys.length) {
        var k= keys[i]
        resolved[k]= base[k]
        i= i + 1
    }
    if (overrides && typeof overrides === 'object') {
        var ov_keys= Object.keys(overrides)
        var j= 0
        while (j < ov_keys.length) {
            var ok= ov_keys[j]
            if (ok !== 'version' && Object.hasOwn(base, ok) && overrides[ok] !== undefined) {
                resolved[ok]= overrides[ok]
            }
            j= j + 1
        }
    }
    return Object.freeze(resolved)
}
