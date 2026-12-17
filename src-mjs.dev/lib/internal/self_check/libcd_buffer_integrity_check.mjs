/**
 * perform checks as part of invariants in dev and alpha builds, to ensure I didnt make a mistake !
 * otherwise data will be corrupted..
 * @param {Object} buffer
 */
export function _run_full_buffer_integrity_check(buffer) {
    const stride= 32
    const CANARY_VAL= 0xAA
    const CANARY_OFFSET= 3 // Reserved byte 3 (bytes 24..31 are Float64 Size)

    const heap_limit= buffer.string_heap
        ? (buffer.string_heap.byteLength !== undefined ? buffer.string_heap.byteLength : buffer.string_heap.byte_length)
        : undefined

    // Multi-page node pool path
    if (Array.isArray(buffer.pages)) {
        const page_shift= buffer.page_shift || 16
        const page_mask= (1 << page_shift) - 1
        const node_count= buffer.cursor_i32 ? Atomics.load(buffer.cursor_i32, 0) : (buffer.node_cursor || 0)
        const u8_pages= []
        const i32_pages= []

        for (let i= 0; i < node_count; i++) {
            const page_idx= i >>> page_shift
            const local_id= i & page_mask
            const base= local_id * stride

            if (!u8_pages[page_idx]) {
                const page= buffer.pages[page_idx]
                if (!page) {
                    throw new Error(`NODE_PAGE_MISSING: Page ${page_idx} missing for Node ${i}.`)
                }
                u8_pages[page_idx]= new Uint8Array(page)
                i32_pages[page_idx]= new Int32Array(page)
            }

            const u8= u8_pages[page_idx]
            const i32= i32_pages[page_idx]

            if (u8[base + CANARY_OFFSET] !== CANARY_VAL) {
                throw new Error(`MEMORY_CORRUPTION: Node ${i} canary is dead at page ${page_idx} offset ${base + CANARY_OFFSET}. Expected ${CANARY_VAL}, found ${u8[base + CANARY_OFFSET]}`)
            }

            const parent_id= i32[(base + 4) / 4]
            if (parent_id !== 0 && parent_id >= i) {
                console.warn(`[DIAGNOSTIC]: Logical anomaly at Node ${i}: Parent ID ${parent_id} is higher than current ID.`)
            }

            const name_ptr= i32[(base + 8) / 4]
            if (heap_limit !== undefined && name_ptr > heap_limit) {
                throw new Error(`POINTER_OUT_OF_BOUNDS: Node ${i} namePointer ${name_ptr} exceeds StringHeap size (${heap_limit}).`)
            }

            const hash_ptr= i32[(base + 12) / 4]
            if (hash_ptr < 0) {
                throw new Error(`POINTER_OUT_OF_BOUNDS: Node ${i} hashPointer ${hash_ptr} is negative.`)
            }
        }
        return
    }

    // Single-buffer path
    for (let i= 0; i < buffer.node_cursor; i++) {
        const base= i * stride

        // 1. Check Canary (detects stride/offset borking)
        if (buffer.u8_view[base + CANARY_OFFSET] !== CANARY_VAL) {
            throw new Error(`MEMORY_CORRUPTION: Node ${i} canary is dead at offset ${base + CANARY_OFFSET}. Expected ${CANARY_VAL}, found ${buffer.u8_view[base + CANARY_OFFSET]}`)
        }

        // 2. Check Parent Pointer logic
        const parent_id= buffer.i32_view[(base + 4) / 4]
        if (parent_id !== 0 && parent_id >= i) {
            // In a descent, parents are usually created before children.
            // If a parent ID is higher than the current ID, something might be wrong.
            console.warn(`[DIAGNOSTIC]: Logical anomaly at Node ${i}: Parent ID ${parent_id} is higher than current ID.`)
        }

        // 3. String Heap Bounds
        const name_ptr= buffer.i32_view[(base + 8) / 4]
        if (heap_limit !== undefined && name_ptr > heap_limit) {
            throw new Error(`POINTER_OUT_OF_BOUNDS: Node ${i} namePointer ${name_ptr} exceeds StringHeap size (${heap_limit}).`)
        }

        // 4. Hash Pointer Bounds
        const hash_ptr= buffer.i32_view[(base + 12) / 4]
        if (hash_ptr < 0) {
            throw new Error(`POINTER_OUT_OF_BOUNDS: Node ${i} hashPointer ${hash_ptr} is negative.`)
        }
    }
}
