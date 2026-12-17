// triggers very important things - even if not with `+start` and `+resident`

// 2p
import { run_pre_op_check, run_self_check } from '../self_check/libcd_self_check.mjs'
import { arg_get_opt } from '../../arg/libcd_arg.mjs'
import { post } from '../imut_log/libcd_imut_log.mjs'
import { make_entry } from '../imut_log/libcd_imut_log_entry.mjs'

// factors of mod controlled micro pause.... 
export const libcd_micro_pause= Object.freeze({
    factors: Object.freeze({
        bg: 10,       // +bg profile: 10ms yield to prevent starving host CPU
        fg: 1,        // +fg profile: 1ms minimal yield during burst operations
        nolimits: 0   // -nolimits profile: 0ms zero-pause tight loop
    }),

    get_factor: function(ctx) {
        var profile= ctx?.profile || 'bg'
        if (typeof profile === 'object' && profile !== null) {
            if (profile.nolimits === true || profile['-nolimits'] === true) return this.factors.nolimits
            if (profile.fg === true || profile.bg === false || profile['-bg'] === true) return this.factors.fg
            if (profile.bg === true || profile.fg === false || profile['-fg'] === true) return this.factors.bg
            if (profile.yield_ms !== undefined) return profile.yield_ms
        }
        var str= typeof profile === 'string' ? profile : (profile?.profile || 'bg')
        if (str.includes('-nolimits') || str.includes('+nolimits')) return this.factors.nolimits
        if (str.includes('-bg') || str.includes('+fg')) return this.factors.fg
        if (str.includes('-fg') || str.includes('+bg') || str === 'bg') return this.factors.bg
        if (str.includes('fg')) return this.factors.fg
        return this.factors.bg
    },

    yield: function(ctx, reason) {
        var ms= this.get_factor(ctx)
        if (ms === 0) return Promise.resolve()
        return new Promise(function(resolve) {
            setTimeout(resolve, ms)
        })
    },

    retry_backoff: function(attempt, ctx) {
        var factor= this.get_factor(ctx)
        var base= (factor === 0) ? 2 : factor
        var ms= Math.min(attempt * attempt * base, 1000)
        return new Promise(function(resolve) {
            setTimeout(resolve, ms)
        })
    }
})

/**
 * checks whether `+Safe` / `+safe` rescue mode is active on the context or options.
 */
export function operation_is_safe(ctx, options= {}) {
    var opts= options || {}
    if (arg_get_opt(opts, 'safe', false) === true || arg_get_opt(opts, 'Safe', false) === true || opts['+safe'] === true || opts['+Safe'] === true) {
        return true
    }
    if (ctx && typeof ctx === 'object') {
        if (ctx.safe === true || ctx['+safe'] === true || ctx['+Safe'] === true) {
            return true
        }
        if (typeof ctx.profile === 'string' && /(?:^|\s)\+safe(?:\s|$)/i.test(ctx.profile)) {
            return true
        }
    }
    return false
}

/**
 * records and rescues a failed operation step when `+Safe` is active so resident loops survive transient OS/volume faults.
 */
export function operation_rescue_step(ctx, err, attempt, step, step_idx= 0) {
    var record= {
        step: (step && step.name) ? step.name : String(step_idx),
        error: (err && err.message) ? err.message : String(err),
        code: (err && err.code) ? err.code : 'ERR_OP',
        attempt: attempt,
        ts: Date.now()
    }
    if (ctx && Array.isArray(ctx.rescues)) {
        ctx.rescues.push(record)
    }
    post(make_entry('OP_RESCUE', 'STEP_RESCUED', record))
    return record
}

/**
 * execute an operation or composed pipeline of sub-operations using thisArg (ctx)
 * wraps steps inside try {} catch {} and delegates to operation_retry_step on failure.
 * When `+Safe` is active, exhausted steps are rescued into `ctx.rescues` and `imut_log` instead of crashing.
 */
export async function operation_run_pipeline(ctx, steps_or_fn, options= {}) {
    var opts= options || {}
    var steps= Array.isArray(steps_or_fn) ? steps_or_fn : [steps_or_fn]
    var max_retries= arg_get_opt(opts, 'max_retries', arg_get_opt(ctx, 'max_retries', 3)) || 3
    var safe_mode= operation_is_safe(ctx, opts)
    var rescued_steps= []

    if (arg_get_opt(opts, 'skip_pre_check', false) !== true) {
        if (ctx) run_pre_op_check(ctx)
    }

    for (var i= 0; i < steps.length; i++) {
        var step= steps[i]
        var attempt= 0
        var success= false

        while (!success) {
            try {
                await step.call(ctx, options)
                success= true
            } catch (err) {
                attempt++
                if (attempt > max_retries) {
                    if (safe_mode) {
                        var rescue= operation_rescue_step(ctx, err, attempt, step, i)
                        rescued_steps.push(rescue)
                        success= true
                        break
                    }
                    throw new Error(`[OP_EXHAUSTED]: step ${step.name || i} failed after ${max_retries} retries: ${err.message}`)
                }
                await operation_retry_step(ctx, err, attempt, step)
            }
        }

        // micro-pause between composed sub-operations if more steps remain
        if (i < steps.length - 1) {
            await libcd_micro_pause.yield(ctx, 'step_boundary')
        }
    }

    if (arg_get_opt(opts, 'skip_post_check', false) !== true) {
        if (ctx) run_self_check(ctx)
    }

    return {
        status: rescued_steps.length > 0 ? 'rescued' : 'completed',
        safe: safe_mode,
        steps_executed: steps.length,
        rescued_steps: rescued_steps
    }
}

/**
 * handles operational failures within try {} catch {} boundaries
 */
export async function operation_retry_step(ctx, err, attempt, step) {
    // TODO (matt): record failure snapshot to imut_log
    await libcd_micro_pause.retry_backoff(attempt, ctx)
}

/// each op has context, when run... a pipeline tracks the progress...
export class libcd_Operation {
    constructor(ctx, options= {}) {
        this.ctx= ctx
        this.options= options
    }

    async run(steps_or_fn) {
        return operation_run_pipeline(this.ctx, steps_or_fn, this.options)
    }
}
