/**
 * Runtime invariant assertions with bit-flag severity control (`src-mjs.dev/lib/libcd_invariant.mjs`).
 *
 * Leaf module (zero `2p` imports) so constants, arg parsing, memory accessors, and security modules
 * can safely import `invariant` without circular dependencies.
 *
 * Bit flags (`LIBCD_INVARIANT_MASK`) control assertion severity across dev, audit, and resident modes.
 */

export const LIBCD_INVARIANT_MASK= Object.freeze({
    OFF: 0x00,          // Disabled / no-op
    THROW: 0x01,        // Throw Error('[INTERNAL_INVARIANT]: ...') on failure (default)
    WARN: 0x02,         // Emit console.warn('[INTERNAL_INVARIANT][WARN]: ...') on failure
    LOG: 0x04,          // Record diagnostic entry in ring history (and optional hook)
    SOFT: 0x08,         // Advisory / non-fatal unless STRICT or HALT is also set
    STRICT: 0x10,       // Escalate even SOFT / WARN assertions to throw (dev/alpha)
    HALT: 0x20,         // Fatal memory/canary breach — logs and throws immediately

    // Presets
    DEFAULT: 0x01,      // THROW
    DEV: 0x15,          // THROW | LOG | STRICT
    RESIDENT_SOFT: 0x0e,// WARN | LOG | SOFT
    AUDIT_ONLY: 0x06    // WARN | LOG
})

const _invariant_state_sab= new SharedArrayBuffer(4)
const _invariant_flags_i32= new Int32Array(_invariant_state_sab)
Atomics.store(_invariant_flags_i32, 0, LIBCD_INVARIANT_MASK.DEFAULT)

const _MAX_INVARIANT_HISTORY= 128
const _invariant_history= []
var _invariant_record_hook= null

/**
 * space-prefixed function: invariant_flags
 * Go-style accessor for the active invariant severity bitmask.
 * Calling with `val` updates the bitmask atomically; calling without args returns current mask.
 * @param {number} [val= undefined]
 * @returns {number}
 */
export function invariant_flags(val= undefined) {
    if (val !== undefined) {
        var normalized= val & 0xff
        Atomics.store(_invariant_flags_i32, 0, normalized)
        return normalized
    }
    return Atomics.load(_invariant_flags_i32, 0) & 0xff
}

/**
 * space-prefixed function: invariant_add_flag
 * sets one or more severity bits on the active invariant mask.
 * @param {number} bit
 * @returns {number} updated mask
 */
export function invariant_add_flag(bit) {
    Atomics.or(_invariant_flags_i32, 0, bit & 0xff)
    return invariant_flags()
}

/**
 * space-prefixed function: invariant_clear_flag
 * clears one or more severity bits from the active invariant mask.
 * @param {number} bit
 * @returns {number} updated mask
 */
export function invariant_clear_flag(bit) {
    Atomics.and(_invariant_flags_i32, 0, (~(bit & 0xff)) & 0xff)
    return invariant_flags()
}

/**
 * space-prefixed function: invariant_has_flag
 * checks whether a severity bit is currently enabled.
 * @param {number} bit
 * @param {number} [mask= undefined]
 * @returns {boolean}
 */
export function invariant_has_flag(bit, mask= undefined) {
    var active= (mask !== undefined) ? (mask & 0xff) : invariant_flags()
    return (active & (bit & 0xff)) === (bit & 0xff) && bit !== 0
}

/**
 * space-prefixed function: invariant_on_record
 * registers (or clears with `null`) an external observer invoked when LOG (`0x04`) captures a failure.
 * @param {function|null} [fn= undefined]
 */
export function invariant_on_record(fn= undefined) {
    if (fn !== undefined) {
        _invariant_record_hook= (typeof fn === 'function') ? fn : null
    }
    return _invariant_record_hook
}

/**
 * space-prefixed function: invariant_history
 * returns a shallow snapshot of recorded invariant failure entries.
 * @returns {Array<Object>}
 */
export function invariant_history() {
    return _invariant_history.slice()
}

/**
 * space-prefixed function: invariant_clear_history
 * clears recorded invariant failure entries.
 */
export function invariant_clear_history() {
    _invariant_history.length= 0
}

function _invariant_record(level, message, mask) {
    var entry= {
        level: level,
        message: message,
        mask: mask,
        ts: Date.now()
    }
    if (_invariant_history.length >= _MAX_INVARIANT_HISTORY) {
        _invariant_history.shift()
    }
    _invariant_history.push(entry)
    if (_invariant_record_hook !== null) {
        try {
            _invariant_record_hook(entry)
        } catch (_err) {
            // observer failures must never mask the invariant itself
        }
    }
}

/**
 * Core invariant assertion controlled by active or explicit bit flags.
 * @param {*} condition
 * @param {string} message
 * @param {number} [flags= undefined]
 * @returns {boolean}
 */
export function invariant(condition, message, flags= undefined) {
    if (condition) return true

    var mask= (flags !== undefined) ? (flags & 0xff) : invariant_flags()
    if (mask === LIBCD_INVARIANT_MASK.OFF) {
        return false
    }

    var is_halt= (mask & LIBCD_INVARIANT_MASK.HALT) !== 0
    var is_strict= (mask & LIBCD_INVARIANT_MASK.STRICT) !== 0
    var is_soft= (mask & LIBCD_INVARIANT_MASK.SOFT) !== 0

    if ((mask & LIBCD_INVARIANT_MASK.LOG) !== 0) {
        _invariant_record(is_halt ? 'fatal' : (is_soft && !is_strict ? 'soft' : 'invariant'), message, mask)
    }

    if (is_halt) {
        throw new Error(`[INTERNAL_INVARIANT][FATAL]: ${message}`)
    }

    if (is_strict || (!is_soft && (mask & LIBCD_INVARIANT_MASK.THROW) !== 0)) {
        throw new Error(`[INTERNAL_INVARIANT]: ${message}`)
    }

    if ((mask & LIBCD_INVARIANT_MASK.WARN) !== 0 || is_soft) {
        console.warn(`[INTERNAL_INVARIANT][WARN]: ${message}`)
    }

    return false
}

/**
 * Soft/advisory invariant variant: warns/logs without throwing unless STRICT (`0x10`) or HALT (`0x20`) is active.
 * @param {*} condition
 * @param {string} message
 * @param {number} [flags= undefined]
 * @returns {boolean}
 */
export function invariant_soft(condition, message, flags= undefined) {
    if (condition) return true
    var active= (flags !== undefined) ? (flags & 0xff) : invariant_flags()
    if (active === LIBCD_INVARIANT_MASK.OFF) {
        return false
    }
    var effective= active | LIBCD_INVARIANT_MASK.SOFT
    if ((effective & LIBCD_INVARIANT_MASK.WARN) === 0 && (effective & LIBCD_INVARIANT_MASK.LOG) === 0) {
        effective= effective | LIBCD_INVARIANT_MASK.WARN
    }
    return invariant(false, message, effective)
}

/**
 * Strict invariant variant: enforces THROW | STRICT unless explicitly passed `OFF` (`0x00`).
 * @param {*} condition
 * @param {string} message
 * @param {number} [flags= undefined]
 * @returns {boolean}
 */
export function invariant_strict(condition, message, flags= undefined) {
    if (condition) return true
    var active= (flags !== undefined) ? (flags & 0xff) : invariant_flags()
    if (flags === LIBCD_INVARIANT_MASK.OFF) {
        return false
    }
    return invariant(false, message, active | LIBCD_INVARIANT_MASK.STRICT | LIBCD_INVARIANT_MASK.THROW)
}

/**
 * Fatal invariant variant: always logs and throws `[INTERNAL_INVARIANT][FATAL]` regardless of soft/warn flags.
 * @param {*} condition
 * @param {string} message
 * @returns {boolean}
 */
export function invariant_fatal(condition, message) {
    if (condition) return true
    return invariant(false, message, LIBCD_INVARIANT_MASK.HALT | LIBCD_INVARIANT_MASK.LOG | LIBCD_INVARIANT_MASK.THROW)
}

/**
 * Executes `fn` with a scoped temporary invariant severity mask, restoring the previous mask afterwards.
 * @param {number} temp_flags
 * @param {Function} fn
 * @returns {*}
 */
export function invariant_with_flags(temp_flags, fn) {
    var prev= invariant_flags()
    invariant_flags(temp_flags)
    try {
        return fn()
    } finally {
        invariant_flags(prev)
    }
}
