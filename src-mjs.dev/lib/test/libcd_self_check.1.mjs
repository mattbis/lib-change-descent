/**
 * Distributed / `+resident` / `+Safe` real-world snapshot & log verification suite (`libcd_self_check.1.mjs`).
 *
 * Uses a recorded system log and memory snapshot to verify live disk state, `+Safe` rescue recovery,
 * once-per-context execution flagging, and local tooling integration.
 */

// 1p
import test from 'node:test'
import assert from 'node:assert'

// 2p
import { arg_parse_profile } from '../arg/libcd_arg.mjs'
import { ctx_create } from '../internal/ctx/libcd_ctx.mjs'
import { operation_run_pipeline } from '../internal/op/libcd_operation.mjs'
import { self_check_1_run } from '../internal/self_check/libcd_self_check_1.mjs'
import { local_run_lockdown_and_gate } from '../../../local/tool/libcd_local.mjs'

test('libcd_self_check.1: real-world +Safe scenario with snapshot comparison, rescue, and once-per-context flag', async () => {
    var prof= arg_parse_profile('+resident +Safe +session -nolimits')
    assert.strictEqual(prof.safe, true, '+Safe profile sets safe flag')
    assert.strictEqual(prof.resident, true, '+resident profile sets resident flag')

    var ctx= ctx_create(prof)
    assert.strictEqual(ctx.safe, true)
    assert.strictEqual(ctx.self_check_1_done, false)

    // 1. First invocation executes full real-world scenario and flags context
    var first= await self_check_1_run(ctx)
    assert.strictEqual(first.ok, true)
    assert.strictEqual(first.safe, true)
    assert.strictEqual(first.vfs_backend, 'node:vfs')
    assert.strictEqual(first.once_flagged, true)
    assert.strictEqual(first.cached_once, false)
    assert.strictEqual(first.run_count, 1)
    assert.strictEqual(first.transient_retries, 1)
    assert.strictEqual(first.rescues_count >= 1, true)
    assert.strictEqual(first.nodes_indexed, 10)
    assert.strictEqual(first.pages_allocated, 2)
    assert.strictEqual(first.comparison.log_verified, true)
    assert.deepStrictEqual(first.comparison.modified, ['assets/textures/rock_01.dds'])
    assert.strictEqual(first.comparison.matched_unchanged.length, 2)
    assert.strictEqual(first.comparison.added.length, 6)
    assert.strictEqual(first.bubble_delta < 1e-9, true)
    assert.strictEqual(ctx.self_check_1_done, true)

    // 2. Second invocation on the same context returns cached result without re-running
    var second= await self_check_1_run(ctx)
    assert.strictEqual(second.cached_once, true)
    assert.strictEqual(second.run_count, 1)

    // 3. Explicit force re-runs cleanly
    var forced= await self_check_1_run(ctx, { force: true })
    assert.strictEqual(forced.cached_once, false)
    assert.strictEqual(forced.run_count, 2)
})

test('libcd_self_check.1: -Safe opposite modifier enforces strict OP_EXHAUSTED failure without rescue', async () => {
    var prof= arg_parse_profile('+resident -Safe -nolimits')
    assert.strictEqual(prof.safe, false, '-Safe disables safe rescue mode')

    var ctx= ctx_create(prof)
    var skipped= await self_check_1_run(ctx)
    assert.strictEqual(skipped.skipped, true)
    assert.strictEqual(skipped.reason, 'SELF_CHECK_1_REQUIRES_SAFE_PROFILE')

    await assert.rejects(
        () => operation_run_pipeline(
            ctx,
            [
                function step_persistent_io_failure() {
                    throw new Error('EACCES: permission denied')
                }
            ],
            { max_retries: 1, skip_pre_check: true, skip_post_check: true }
        ),
        /\[OP_EXHAUSTED\]/
    )
})

test('libcd_self_check.1: tooling integration via local_run_lockdown_and_gate (--self-check-1 +Safe)', async () => {
    var tool_res= await local_run_lockdown_and_gate({
        lockdown: false,
        self_check_1: true,
        '+Safe': true,
        profile: '+resident +Safe -nolimits'
    })

    assert.strictEqual(tool_res.status, 'self_check_1_passed')
    assert.strictEqual(tool_res.self_check_1.ok, true)
    assert.strictEqual(tool_res.self_check_1.safe, true)
    assert.strictEqual(tool_res.self_check_1.vfs_backend, 'node:vfs')
    assert.strictEqual(tool_res.self_check_1.comparison.log_verified, true)
})
