/**
 * Filesystem specialization of `AbstractNode` over the 32-byte `NODE_STRIDE` layout:
 *   0:     Flags (Uint8)
 *   1-2:   Reserved/Padding
 *   3:     Canary (Uint8, 0xAA)
 *   4-7:   ParentId (Int32)
 *   8-11:  NamePointer (Int32)
 *   12-15: HashPointer (Int32)
 *   16-23: MTime (Float64)
 *   24-31: Size (Float64)
 */

// 2p
import { AbstractNode } from './libcd_AbstractNode.mjs'

export const NODE_FLAG= Object.freeze({
    DIR: 1 << 0,
    SYMLINK: 1 << 1,
    DIRTY: 1 << 2,
    VIRTUAL: 1 << 3,
    SKIPPED: 1 << 4
})

export class Node extends AbstractNode {
    is_dir() {
        return this.has_flag(NODE_FLAG.DIR)
    }

    is_symlink() {
        return this.has_flag(NODE_FLAG.SYMLINK)
    }

    is_dirty() {
        return this.has_flag(NODE_FLAG.DIRTY)
    }

    mark_dirty() {
        return this.add_flag(NODE_FLAG.DIRTY)
    }
}
