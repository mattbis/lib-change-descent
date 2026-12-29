const std = @import("std");
const builtin = @import("builtin");
const journal = @import("journal");

const win_stdout = if (builtin.os.tag == .windows) struct {
    const STD_OUTPUT_HANDLE: std.os.windows.DWORD = @bitCast(@as(i32, -11));
    extern "kernel32" fn GetStdHandle(nStdHandle: std.os.windows.DWORD) callconv(.winapi) std.os.windows.HANDLE;
    extern "kernel32" fn WriteFile(
        hFile: std.os.windows.HANDLE,
        lpBuffer: [*]const u8,
        nNumberOfBytesToWrite: std.os.windows.DWORD,
        lpNumberOfBytesWritten: ?*std.os.windows.DWORD,
        lpOverlapped: ?*anyopaque,
    ) callconv(.winapi) std.os.windows.BOOL;
} else struct {};

const StdoutWriter = struct {
    pub fn writeAll(_: StdoutWriter, bytes: []const u8) !void {
        if (builtin.os.tag == .windows) {
            const handle = win_stdout.GetStdHandle(win_stdout.STD_OUTPUT_HANDLE);
            var offset: usize = 0;
            while (offset < bytes.len) {
                var written: std.os.windows.DWORD = 0;
                const chunk_len: std.os.windows.DWORD = @intCast(@min(bytes.len - offset, 65536));
                if (win_stdout.WriteFile(handle, bytes[offset..].ptr, chunk_len, &written, null) == .FALSE) {
                    return error.Unexpected;
                }
                if (written == 0) break;
                offset += written;
            }
        } else {
            var offset: usize = 0;
            while (offset < bytes.len) {
                const rc = std.os.linux.write(1, bytes[offset..].ptr, bytes.len - offset);
                const err = std.os.linux.errno(rc);
                if (err != .SUCCESS) return error.Unexpected;
                if (rc == 0) break;
                offset += rc;
            }
        }
    }
};

fn parseBackend(val: []const u8) ?journal.JournalBackend {
    if (std.mem.eql(u8, val, "auto")) return .auto;
    if (std.mem.eql(u8, val, "win") or std.mem.eql(u8, val, "win_usn")) return .win_usn;
    if (std.mem.eql(u8, val, "nix") or std.mem.eql(u8, val, "linux") or std.mem.eql(u8, val, "fanotify")) return .nix_fanotify;
    return null;
}

pub fn main(init: std.process.Init.Minimal) !void {
    var arena = std.heap.ArenaAllocator.init(std.heap.smp_allocator);
    defer arena.deinit();
    const args = try std.process.Args.toSlice(init.args, arena.allocator());

    var opts = journal.JournalOptions{};
    var volume_path: ?[]const u8 = null;
    var emit_test_packet = false;

    for (args[1..]) |arg| {
        if (std.mem.eql(u8, arg, "--version") or std.mem.eql(u8, arg, "-v")) {
            std.debug.print("libcd-journal v0.0.1 (native USN/fanotify monitor)\n", .{});
            return;
        }
        if (std.mem.eql(u8, arg, "--help") or std.mem.eql(u8, arg, "-h")) {
            std.debug.print("usage: libcd-journal <volume_path> [--backend=auto|win|nix] [--no-follow] [--start-usn=N] [--poll-ms=N] [--emit-test-packet]\n", .{});
            return;
        }
        if (std.mem.eql(u8, arg, "--self-test")) {
            const header = journal.LibcdEventHeader{
                .magic_bytes = 0xCDCD,
                .action_mask = @intFromEnum(journal.EventAction.modify),
                .name_len = 16,
                .file_id = 0x1122334455667788,
                .parent_id = 0x8877665544332211,
                .timestamp = 0x123456789ABCDEF0,
            };
            std.debug.print("[LIBCD_JOURNAL] self-test header size={d} magic=0x{X:0>4}\n", .{ @sizeOf(journal.LibcdEventHeader), header.magic_bytes });
            return;
        }
        if (std.mem.eql(u8, arg, "--emit-test-packet")) {
            emit_test_packet = true;
            continue;
        }
        if (std.mem.eql(u8, arg, "--no-follow")) {
            opts.follow = false;
            continue;
        }
        if (std.mem.startsWith(u8, arg, "--backend=")) {
            if (parseBackend(arg["--backend=".len..])) |b| {
                opts.backend = b;
                continue;
            }
            std.debug.print("[LIBCD_JOURNAL] unknown backend in `{s}`\n", .{arg});
            std.process.exit(2);
        }
        if (std.mem.startsWith(u8, arg, "--start-usn=")) {
            opts.start_usn = std.fmt.parseInt(i64, arg["--start-usn=".len..], 10) catch {
                std.debug.print("[LIBCD_JOURNAL] invalid --start-usn\n", .{});
                std.process.exit(2);
            };
            continue;
        }
        if (std.mem.startsWith(u8, arg, "--poll-ms=")) {
            opts.poll_interval_ms = std.fmt.parseInt(u32, arg["--poll-ms=".len..], 10) catch {
                std.debug.print("[LIBCD_JOURNAL] invalid --poll-ms\n", .{});
                std.process.exit(2);
            };
            continue;
        }
        if (!std.mem.startsWith(u8, arg, "-")) {
            volume_path = arg;
        }
    }

    const stdout = StdoutWriter{};
    if (emit_test_packet) {
        try journal.writeEventPacket(
            stdout,
            @intFromEnum(journal.EventAction.create) | @intFromEnum(journal.EventAction.modify),
            "test_node.txt",
            0x1122334455667788,
            0x8877665544332211,
            1700000000000,
        );
        return;
    }

    if (volume_path) |vol| {
        journal.streamJournal(vol, stdout, opts) catch |err| {
            std.debug.print("[LIBCD_JOURNAL] stream error on volume `{s}`: {s}\n", .{ vol, @errorName(err) });
            std.process.exit(1);
        };
        return;
    }

    std.debug.print("libcd-journal v0.0.1 (native USN/fanotify monitor). Use --help for options.\n", .{});
}
