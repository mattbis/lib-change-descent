/**
 * imut_log worker.
 * Runs in a dedicated worker thread. It is the single writer to the log.
 * Nothing outside this file may write to the log directly.
 *
 * Receives: postMessage({ kind, op, ts, data }) or { type: 'DRAIN' } or { type: 'SET_TARGET', path }
 * Flushes:  on FLUSH_THRESHOLD entries staged, or on 'DRAIN' signal from lifecycle
 */

// 1p
import { parentPort } from 'node:worker_threads'

// 2p
import { storage_append_frame } from '../../storage/libcd_storage_io.mjs'

/** how many entries to hold before flushing */
const FLUSH_THRESHOLD= 64

/** in-memory ring — plain array, entries are cheap plain objects */
const queue= []

/** optional persistent target path (configured via SET_TARGET or LIBCD_IMUT_LOG_PATH) */
var log_target_path= process.env.LIBCD_IMUT_LOG_PATH || null

/**
 * Stage one entry into the queue.
 * If the threshold is hit, flush immediately.
 * @param {{ kind: string, op: string, ts: number, data: unknown }} entry
 */
function stage(entry) {
    queue.push(entry)
    console.log(`[IMUT_LOG][STAGE] ${entry.kind}:${entry.op} ts=${entry.ts}`)

    if (queue.length >= FLUSH_THRESHOLD) flush()
}

/**
 * Drain the queue to persistent storage via `libcd_storage_io` when a target path is configured.
 * Notifies parentPort after flush so manifest can update.
 */
function flush() {
    if (queue.length === 0) return

    const batch= queue.splice(0, queue.length)
    var frame_bytes= 0
    if (log_target_path) {
        var res= storage_append_frame(log_target_path, {
            ts: Date.now(),
            count: batch.length,
            entries: batch
        })
        frame_bytes= res.bytes_written
    }
    console.log(`[IMUT_LOG][FLUSH] ${batch.length} entries${frame_bytes ? ` (${frame_bytes}B)` : ''}`)

    // notify parent (manifest hook) that a flush occurred
    parentPort?.postMessage({ type: 'FLUSHED', count: batch.length, bytes: frame_bytes, path: log_target_path, ts: Date.now() })
}

// ---- message handler ----
parentPort?.on('message', (msg) => {
    if (msg?.type === 'SET_TARGET') {
        log_target_path= (typeof msg.path === 'string' && msg.path.length > 0) ? msg.path : null
        return
    }
    if (msg?.type === 'DRAIN') {
        // lifecycle ABORT / session end — flush everything now
        flush()
        return
    }

    // normal op entry
    stage(msg)
})
