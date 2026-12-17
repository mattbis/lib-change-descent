# Coding Style & Bitwise Safety (`lib-change-descent`)

## Jump Table

| Section | Focus |
| :--- | :--- |
| [JavaScript Style Rules](#javascript-style-rules) | `var`, no semicolons, 4-space indent, ternary formatting, `snake_case` & Go-style accessors |
| [Resident Defensive Coding](#resident-defensive-coding) | `Object.create(null)`, `Map`, `Object.freeze`, `arg_get_opt` |
| [JavaScript Bitwise Quirks & Limitations](#javascript-bitwise-quirks-and-limitations) | 32-bit signed coercion, `NODE_STRIDE` layout, `Atomics`, `BigInt64Array` |

---

## JavaScript Style Rules

Mostly `.mjs` at the moment:

- **Do not circular loop** — understand execution flow alongside [LIB_STRUCTURE.md](LIB_STRUCTURE.md).
- **Quotes:** Prefer single quotes (`'...'`); double quotes are reserved for special/magical situations.
- **Spacing on Declarations & Comparisons:** Make the significant part of a declaration stand out:
  - Prefer `var x= true`
  - Prefer `function foo(a= )`
  - `===` stands out visually because assignment uses `=` without leading space (`x= val`).
- **Ternary Formatting:** Prefer ternary expressions when the value expression warrants it (or one-liners when simple). Indent `?` and `:` cleanly for readability; chaining ternaries is fine instead of sprawling `if`/`else` chains:
  ```javascript
  var x= (cond)
      ? .5 + (Math.cos(x * pi) * .5) * .5
      : 1 - (Math.cos(x * pi) * .2) * Math.sin(x * pi) * (x * .22) + .22
  ```
- **Prefer `var` for Performance:** Since we do not use TypeScript, optimize hot paths with `var` (zero TDZ checks in V8); use `const` and `let` where block-scoping execution semantics make code clearer.
- **No Semicolons:** Omit semicolons (`no-semicolon` style).
- **Indentation:** Exactly 4 spaces (never 2 spaces or tabs).
- **Go-Style Accessor Methods (No `get_` / `set_`):** Prefer `thing.mjs` accessors (`volume_id(val)` sets `val` if provided, or returns the current value when omitted) rather than `get_volume_id()` / `set_volume_id()`. *(Exception: low-level `NODE_STRIDE` struct accessors in `libcd_struct_offset_manager.0.mjs` retain `get_`/`set_` for branch-free monomorphic JIT inlining.)*
- **Method & Function Naming:** Prefer C/Python `snake_case` (`grouping_thing_thing()`) so built-in JS/Node APIs stand out immediately from library/third-party calls. Primary class constructors may use `PascalCase` (or `SnakeCase()`), and files use `libcd_` prefixes (`snake_case.mjs` for utilities/ops, `libcd_PascalCase.mjs` for primary classes).

---

## Resident Defensive Coding

See [security.md](security.md) for the full threat model:

- Dictionaries and string/path caches must use `Object.create(null)` or `new Map()`, never plain `{}`.
- Exported constant tables, protocol enums (`PROTOCOL_OP`), and vole masks (`LIBCD_VOLE_MASK`) must be frozen with `Object.freeze()`.
- Constructor and driver options must be extracted safely via `arg_get_opt(opts, 'key', def)` or `Object.hasOwn()`, avoiding logical OR fallbacks (`options.foo || def`).

---

## JavaScript Bitwise Quirks and Limitations

When dealing with a low-level, zero-GC binary architecture in JavaScript, understand how V8 handles bitwise operations.

### The 32-bit Signed Integer Coercion

All JS numbers are 64-bit IEEE 754 floats (`Float64`), but bitwise operators (`&`, `|`, `^`, `~`, `<<`, `>>`, `>>>`) immediately coerce operands to **32-bit signed integers**:

```javascript
let flag = 0b10000000_00000000_00000000_00000000 // Exceeds signed 32-bit max
console.log(flag | 0) // Output: -2147483648 (Silent coercion to negative)
```

### Why This Matters for `NODE_STRIDE`

- Byte 0 (`Flags`) is a `Uint8` (`0`..`255`), so bitwise operations (`val | FLAG`) fit safely within 32-bit bounds.
- As `NODE_STRIDE` scales (32-byte to 64-byte layouts for forensics/security mapping):
  - **Never use bitwise operators on 64-bit pointers or timestamps (`mtime`, `BTime`, `size`).**
  - **Never pack bitwise flags into a `Float64Array`** — bitwise math silently truncates the float and corrupts data.

### Safe Usage Guidelines

1. **Restrict Bitwise to 8-, 16-, and 32-bit Integers:** Only perform `&` and `|` on views from `Uint8Array`, `Int32Array`, or `Uint32Array`.
2. **Use `Atomics` for Thread Safety:** Standard operators (`|=`) race on `SharedArrayBuffer`. Always use `Atomics.or()`, `Atomics.and()`, `Atomics.load()`, and `Atomics.store()`. For 64-bit float fields (`m_time`, `size`), use `BigUint64Array` + scratch reinterpretation (`libcd_struct_offset_manager.0.mjs`).
3. **BigInt for 64-bit Bitmasks (If Necessary):** Use `BigInt64Array` with `n` literals (`1n << 60n`), keeping conversion overhead in mind for tight loops.
