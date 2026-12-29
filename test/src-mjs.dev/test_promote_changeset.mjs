/**
 * test/src-mjs.dev/test_promote_changeset.mjs
 *
 * Behavioral tests for `local/maintainer/libcd_changeset.mjs` and `local/maintainer/libcd_promote.mjs`
 * verifying changeset diffing, 2p dependency detection, dry-run selection, and guard enforcement.
 */

// 1p
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 2p
import {
    changeset_scan_channel,
    changeset_select,
    changeset_check_deps
} from '../../local/maintainer/libcd_changeset.mjs'
import { promote_execute } from '../../local/maintainer/libcd_promote.mjs'

test('changeset_scan_channel & changeset_check_deps detect added files and missing 2p deps', function() {
    var sandbox= mkdtempSync(join(tmpdir(), 'libcd-promote-test-'))
    try {
        mkdirSync(join(sandbox, 'src-mjs.dev', 'lib'), { recursive: true })
        mkdirSync(join(sandbox, 'src-mjs.main', 'lib'), { recursive: true })

        writeFileSync(join(sandbox, 'src-mjs.dev', 'lib', 'dep.mjs'), 'export const X= 1\n', 'utf8')
        writeFileSync(join(sandbox, 'src-mjs.dev', 'lib', 'entry.mjs'), "import { X } from './dep.mjs'\nexport const Y= X\n", 'utf8')

        var scan= changeset_scan_channel('mjs', sandbox)
        assert.equal(scan.items.length, 2)

        var only_entry= changeset_select(scan, { files: 'lib/entry.mjs' })
        assert.equal(only_entry.length, 1)

        var deps_missing= changeset_check_deps(scan, only_entry)
        assert.equal(deps_missing.missing.length, 1)
        assert.equal(deps_missing.missing[0].missing_dep, 'lib/dep.mjs')

        var both= changeset_select(scan, { files: 'lib/entry.mjs,lib/dep.mjs' })
        var deps_ok= changeset_check_deps(scan, both)
        assert.equal(deps_ok.missing.length, 0)
    } finally {
        rmSync(sandbox, { recursive: true, force: true })
    }
})

test('promote_execute supports --dry-run without touching .main and blocks promotion without valid PIN', async function() {
    var sandbox= mkdtempSync(join(tmpdir(), 'libcd-promote-dry-'))
    try {
        mkdirSync(join(sandbox, 'src-mjs.dev', 'lib'), { recursive: true })
        mkdirSync(join(sandbox, 'src-mjs.main'), { recursive: true })
        writeFileSync(join(sandbox, 'src-mjs.dev', 'lib', 'mod.mjs'), 'export const OK= true\n', 'utf8')

        var dry_res= await promote_execute({ lang: 'mjs', files: 'lib/mod.mjs', dry_run: true }, sandbox)
        assert.equal(dry_res.status, 'dry_run')
        assert.equal(dry_res.selected.length, 1)
        assert.equal(existsSync(join(sandbox, 'src-mjs.main', 'lib', 'mod.mjs')), false)

        await assert.rejects(
            promote_execute({ lang: 'mjs', files: 'lib/mod.mjs' }, sandbox),
            /Authorization failure|Rate limit/
        )
    } finally {
        rmSync(sandbox, { recursive: true, force: true })
    }
})
