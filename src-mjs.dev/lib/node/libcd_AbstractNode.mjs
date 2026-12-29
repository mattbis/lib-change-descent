/**
 * Abstract flyweight cursor over a `NODE_STRIDE` (32-byte) `SharedArrayBuffer` slot.
 *
 * Dual Surface OOP wrapper over `node_create_accessor` / `node_pool_*` primitives:
 * reuse a single instance via `bind(node_id)` in hot loops to keep allocations at zero,
 * while giving Phase 2 domain adapters a clean Go-style accessor contract.
 */

// 2p
import { invariant } from '../libcd_invariant.mjs'

export class AbstractNode {
    constructor(accessor, node_id= 0) {
        invariant(accessor && typeof accessor.get_flags === 'function', 'AbstractNode requires a valid NodeAccessor')
        invariant(Number.isInteger(node_id) && node_id >= 0, 'AbstractNode requires a non-negative integer node_id')
        this.accessor= accessor
        this._id= node_id
    }

    bind(node_id) {
        invariant(Number.isInteger(node_id) && node_id >= 0, 'node_id must be a non-negative integer')
        this._id= node_id
        return this
    }

    id(val) {
        if (val !== undefined) return this.bind(val)._id
        return this._id
    }

    flags(val) {
        if (val !== undefined) {
            this.accessor.set_flags(this._id, val)
            return val
        }
        return this.accessor.get_flags(this._id)
    }

    parent(val) {
        if (val !== undefined) {
            this.accessor.set_parent(this._id, val)
            return val
        }
        return this.accessor.get_parent(this._id)
    }

    name_ptr(val) {
        if (val !== undefined) {
            this.accessor.set_name_ptr(this._id, val)
            return val
        }
        return this.accessor.get_name_ptr(this._id)
    }

    hash_ptr(val) {
        if (val !== undefined) {
            this.accessor.set_hash_ptr(this._id, val)
            return val
        }
        return this.accessor.get_hash_ptr(this._id)
    }

    m_time(val) {
        if (val !== undefined) {
            this.accessor.set_m_time(this._id, val)
            return val
        }
        return this.accessor.get_m_time(this._id)
    }

    size(val) {
        if (val !== undefined) {
            this.accessor.set_size(this._id, val)
            return val
        }
        return this.accessor.get_size(this._id)
    }

    add_flag(flag) {
        this.accessor.add_flag(this._id, flag)
        return this
    }

    has_flag(flag) {
        return this.accessor.has_flag(this._id, flag)
    }

    canary() {
        return this.accessor.get_canary(this._id)
    }
}
