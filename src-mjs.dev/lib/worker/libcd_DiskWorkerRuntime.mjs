/**
 * lib/worker/libcd_DiskWorkerRuntime.mjs
 *
 * Worker thread side only.
 * Provides both functional routing/handling primitives and an ergonomic
 * `DiskWorkerRuntime` class for encapsulating state across incoming IPC messages.
 */

import { PROTOCOL_OP } from "./libcd_worker_op.mjs"
import { arg_get_opt } from "../arg/libcd_arg.mjs"
import {
  CTRL_SLOT,
  CTRL_FLAG,
  MUTEX_OWNER,
  worker_mutex_try_lock,
  worker_mutex_unlock,
  worker_mutex_status,
  worker_ctrl_flag_set,
  worker_ctrl_flag_clear,
} from "./libcd_worker_mutex.mjs"

/**
 * Functional primitive: Begin walking the filesystem from root_path.
 * Can accept an explicit runtime object (`thisArg` or `ctx`) holding state across iterations.
 *
 * @param {Object} payload
 * @param {Object} [ctx] Optional runtime context/state
 */
export function handle_start_scan(payload, ctx = null) {
  if (ctx) {
    ctx.root_path = payload.root_path
    ctx.uuid = payload.uuid
    ctx.is_ssd = payload.is_ssd
    ctx.buffers = {
      node_buffer: payload.node_buffer,
      string_heap: payload.string_heap,
      control_buffer: payload.control_buffer,
    }
    ctx.is_scanning = true
  }
  // TODO(matt): initialise node accessor from payload.node_buffer
  // TODO(matt): walk payload.root_path, write each node via create_node_accessor
  // TODO(matt): check control_buffer Atomics flag each iteration for pause/abort
  console.log(
    `[WORKER_RUNTIME] START_SCAN root=${payload.root_path} uuid=${payload.uuid}`,
  )
}

function _post_runtime_reply(ctx, reply) {
  if (ctx && ctx.parent_port && typeof ctx.parent_port.postMessage === "function") {
    ctx.parent_port.postMessage(reply)
  }
  return reply
}

function _run_db_mutex_op(op_name, active_flag, payload, ctx) {
  const opts = payload || {}
  const slot_id = arg_get_opt(opts, "slot_id", CTRL_SLOT.DB)
  const owner_id = arg_get_opt(opts, "owner_id", MUTEX_OWNER.WORKER_BASE)
  const control_buffer = ctx?.buffers?.control_buffer || arg_get_opt(opts, "control_buffer", null)

  if (!control_buffer) {
    return _post_runtime_reply(ctx, {
      op: op_name,
      ok: true,
      busy: false,
      mutex: "unbacked",
    })
  }

  const lock = worker_mutex_try_lock(control_buffer, slot_id, owner_id)
  if (!lock.acquired) {
    return _post_runtime_reply(ctx, {
      op: op_name,
      ok: false,
      busy: true,
      owner: lock.owner,
      epoch: lock.epoch,
    })
  }

  try {
    if (active_flag !== 0) {
      worker_ctrl_flag_set(control_buffer, active_flag, slot_id)
    }
    return _post_runtime_reply(ctx, {
      op: op_name,
      ok: true,
      busy: false,
      owner: owner_id,
      epoch: lock.epoch,
    })
  } finally {
    if (active_flag !== 0) {
      worker_ctrl_flag_clear(control_buffer, active_flag, slot_id)
    }
    worker_mutex_unlock(control_buffer, slot_id, owner_id)
  }
}

/**
 * Functional primitive: Pause the scan loop.
 * @param {Object} [ctx]
 */
export function handle_pause(ctx = null) {
  if (ctx) ctx.is_paused = true
  if (ctx?.buffers?.control_buffer) {
    worker_ctrl_flag_set(ctx.buffers.control_buffer, CTRL_FLAG.PAUSE, CTRL_SLOT.DB)
  }
  console.log("[WORKER_RUNTIME] PAUSE")
}

/**
 * Functional primitive: Resume from pause.
 * @param {Object} [ctx]
 */
export function handle_resume(ctx = null) {
  if (ctx) ctx.is_paused = false
  if (ctx?.buffers?.control_buffer) {
    worker_ctrl_flag_clear(ctx.buffers.control_buffer, CTRL_FLAG.PAUSE, CTRL_SLOT.DB)
  }
  console.log("[WORKER_RUNTIME] RESUME")
}

/**
 * Functional primitive: Terminate the worker cleanly.
 * @param {Object} [ctx]
 */
export function handle_terminate(ctx = null) {
  if (ctx) ctx.is_scanning = false
  if (ctx?.buffers?.control_buffer) {
    worker_ctrl_flag_set(ctx.buffers.control_buffer, CTRL_FLAG.ABORT, CTRL_SLOT.DB)
  }
  // TODO(matt): post DRAIN to imut_log worker
  // TODO(matt): self.close() or parentPort.close()
  console.log("[WORKER_RUNTIME] TERMINATE")
}

/**
 * Functional primitive: Rebuild DB under exclusive DB mutex (never runs concurrently).
 * @param {Object} [payload]
 * @param {Object} [ctx]
 */
export function handle_rebuild_db(payload = {}, ctx = null) {
  return _run_db_mutex_op(PROTOCOL_OP.REBUILD_DB, CTRL_FLAG.REBUILD_ACTIVE, payload, ctx)
}

/**
 * Functional primitive: Compact DB under exclusive DB mutex.
 * @param {Object} [payload]
 * @param {Object} [ctx]
 */
export function handle_compact_db(payload = {}, ctx = null) {
  return _run_db_mutex_op(PROTOCOL_OP.COMPACT_DB, CTRL_FLAG.COMPACT_ACTIVE, payload, ctx)
}

/**
 * Functional primitive: Incrementally verify DB under DB mutex (avoids full startup rebuild).
 * @param {Object} [payload]
 * @param {Object} [ctx]
 */
export function handle_verify_db(payload = {}, ctx = null) {
  return _run_db_mutex_op(PROTOCOL_OP.VERIFY_DB, 0, payload, ctx)
}

/**
 * Functional primitive: Return non-blocking status snapshot including mutex & control flags.
 * @param {Object} [ctx]
 */
export function handle_status(ctx = null) {
  const control_buffer = ctx?.buffers?.control_buffer || null
  const status = {
    op: PROTOCOL_OP.STATUS,
    is_scanning: Boolean(ctx?.is_scanning),
    is_paused: Boolean(ctx?.is_paused),
    root_path: ctx?.root_path || null,
    uuid: ctx?.uuid || null,
    mutex: control_buffer ? worker_mutex_status(control_buffer, CTRL_SLOT.DB) : null,
  }
  return _post_runtime_reply(ctx, status)
}

/**
 * Functional message router.
 * @param {{ op: number, payload?: Object }} message
 * @param {Object} [ctx]
 */
export function handle_message(message, ctx = null) {
  switch (message.op) {
    case PROTOCOL_OP.START_SCAN:
      return handle_start_scan(message.payload, ctx)
    case PROTOCOL_OP.PAUSE:
      return handle_pause(ctx)
    case PROTOCOL_OP.RESUME:
      return handle_resume(ctx)
    case PROTOCOL_OP.TERMINATE:
      return handle_terminate(ctx)
    case PROTOCOL_OP.REBUILD_DB:
      return handle_rebuild_db(message.payload, ctx)
    case PROTOCOL_OP.COMPACT_DB:
      return handle_compact_db(message.payload, ctx)
    case PROTOCOL_OP.VERIFY_DB:
      return handle_verify_db(message.payload, ctx)
    case PROTOCOL_OP.STATUS:
      return handle_status(ctx)
    default:
      console.warn(`[WORKER_RUNTIME] unknown op: ${message.op}`)
  }
}

/**
 * Ergonomic class wrapper for stateful worker thread execution.
 * Maintains scan state and buffer references across incoming messages.
 */
export class DiskWorkerRuntime {
  /**
   * @param {import('node:worker_threads').MessagePort} [parent_port]
   */
  constructor(parent_port = null) {
    this.parent_port = parent_port
    this.buffers = null
    this.root_path = null
    this.uuid = null
    this.is_ssd = false
    this.is_scanning = false
    this.is_paused = false
  }

  /**
   * Bind this instance as the message receiver on parent_port.
   */
  bind() {
    if (this.parent_port) {
      this.parent_port.on("message", (message) => this.handle_message(message))
    }
    return this
  }

  handle_message(message) {
    return handle_message(message, this)
  }

  start_scan(payload) {
    return handle_start_scan(payload, this)
  }

  pause() {
    return handle_pause(this)
  }

  resume() {
    return handle_resume(this)
  }

  terminate() {
    return handle_terminate(this)
  }

  rebuild_db(payload) {
    return handle_rebuild_db(payload, this)
  }

  compact_db(payload) {
    return handle_compact_db(payload, this)
  }

  verify_db(payload) {
    return handle_verify_db(payload, this)
  }

  status() {
    return handle_status(this)
  }
}
