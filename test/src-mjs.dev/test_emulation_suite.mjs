/**
 * test/src-mjs.dev/test_emulation_suite.mjs
 *
 * Battle-test suite for `src-mjs.dev` under emulated CPU load, disk conditions, and node quantities.
 * Set `LIBCD_EMULATE_SCALE=large` (or numeric count) to run multi-page 70,000+ node stress checks.
 */

// 1p
import { test } from 'node:test'
import assert from 'node:assert/strict'

// 2p
import {
    EMULATION_SCALE,
    emulate_cpu_load,
    emulate_disk_condition,
    emulate_quantity_nodes
} from './libcd_emulate.mjs'

test('emulate_cpu_load: low_load baseline acquires mutex cleanly without contention', async function() {
    var res= await emulate_cpu_load('low_load', { iterations: 60 })
    assert.equal(res.workers, 1)
    assert.ok(res.total_acquired > 0)
    assert.ok(res.ui_acquired > 0)
})

test('emulate_cpu_load: high_load multi-worker Atomics contention completes without deadlock', async function() {
    var res= await emulate_cpu_load('high_load', { workers: 4, iterations: 120, cpu_burn_iters: 800 })
    assert.equal(res.workers, 4)
    assert.ok(res.total_acquired > 0)
    assert.equal(res.ui_acquired + res.ui_busy, 50)
})

test('emulate_disk_condition: fast_nvme, throttled_hdd (+Safe rescue), and abrupt_disconnect durability', async function() {
    var nvme= await emulate_disk_condition('fast_nvme')
    assert.equal(nvme.pipeline_ok, true)
    assert.equal(nvme.config_intact, true)
    assert.equal(nvme.frames_read, 2)
    assert.equal(nvme.rescues, 0)

    var hdd= await emulate_disk_condition('throttled_hdd')
    assert.equal(hdd.safe_active, true)
    assert.equal(hdd.pipeline_ok, true)
    assert.ok(hdd.attempts >= 2, 'throttled_hdd should retry on transient EBUSY')
    assert.equal(hdd.config_intact, true)
    assert.equal(hdd.frames_read, 2)

    var drop= await emulate_disk_condition('abrupt_disconnect')
    assert.equal(drop.pipeline_ok, true)
    assert.equal(drop.config_intact, true)
    assert.equal(drop.frames_read, 2)
})

test('emulate_quantity_nodes: multi-page SharedArrayBuffer pool, string_heap dedup, and 0xAA canary integrity', function() {
    var env_scale= process.env.LIBCD_EMULATE_SCALE
    var target= env_scale
        ? (/^\d+$/.test(env_scale) ? Number(env_scale) : env_scale)
        : EMULATION_SCALE.large

    var res= emulate_quantity_nodes(target)
    assert.equal(res.canary_ok, res.count)
    assert.ok(res.pages_allocated >= 2, 'large scale must cross 65,536-node page boundary')
    assert.ok(res.dir_hash >= 0 && res.dir_hash < 1, 'descent hash remains in [0, 1) domain')
    assert.ok(res.heap_used_bytes > 0)
})
