const std = @import("std");
const builtin = @import("builtin");

pub const EventAction = enum(u16) {
    create = 0x01,
    modify = 0x02,
    delete = 0x04,
    rename = 0x08,
};

pub const JournalBackend = enum {
    auto,
    win_usn,
    nix_fanotify,
};

pub const JournalOptions = struct {
    backend: JournalBackend = .auto,
    start_usn: i64 = 0,
    follow: bool = true,
    poll_interval_ms: u32 = 250,
    reason_mask: u32 = 0xFFFFFFFF,
};

pub const LibcdEventHeader = packed struct {
    magic_bytes: u16 = 0xCDCD,
    action_mask: u16,
    name_len: u32,
    file_id: u64,
    parent_id: u64,
    timestamp: u64,
};

/// Writes a single `0xCDCD` binary packet (`LibcdEventHeader` + raw UTF-8 filename) to `writer`.
pub fn writeEventPacket(
    writer: anytype,
    action_mask: u16,
    name_bytes: []const u8,
    file_id: u64,
    parent_id: u64,
    timestamp_ms: u64,
) !void {
    if (@TypeOf(writer) == @TypeOf(null)) return;
    const header = LibcdEventHeader{
        .magic_bytes = 0xCDCD,
        .action_mask = action_mask,
        .name_len = @intCast(name_bytes.len),
        .file_id = file_id,
        .parent_id = parent_id,
        .timestamp = timestamp_ms,
    };
    try writer.writeAll(std.mem.asBytes(&header));
    if (name_bytes.len > 0) {
        try writer.writeAll(name_bytes);
    }
}

/// Unified cross-platform journal stream dispatcher (`auto`, `win_usn`, `nix_fanotify`).
pub fn streamJournal(volume_path: []const u8, writer: anytype, opts: JournalOptions) !void {
    const selected: JournalBackend = switch (opts.backend) {
        .auto => switch (builtin.os.tag) {
            .windows => .win_usn,
            .linux => .nix_fanotify,
            else => return error.UnsupportedPlatform,
        },
        else => opts.backend,
    };

    switch (selected) {
        .win_usn => {
            if (builtin.os.tag != .windows) return error.UnsupportedPlatform;
            return streamUsnJournalWithOptions(volume_path, writer, opts);
        },
        .nix_fanotify => {
            if (builtin.os.tag != .linux) return error.UnsupportedPlatform;
            return streamFanotifyJournal(volume_path, writer, opts);
        },
        .auto => unreachable,
    }
}

// ---------------------------------------------------------------------------
// Windows NTFS USN Journal
// ---------------------------------------------------------------------------

const windows = if (builtin.os.tag == .windows) std.os.windows else struct {
    pub const DWORD = u32;
    pub const WORD = u16;
    pub const BOOL = i32;
    pub const HANDLE = *anyopaque;
};

pub const GENERIC_READ: windows.DWORD = 0x80000000;
pub const FILE_SHARE_READ: windows.DWORD = 0x00000001;
pub const FILE_SHARE_WRITE: windows.DWORD = 0x00000002;
pub const OPEN_EXISTING: windows.DWORD = 3;
pub const FILE_FLAG_BACKUP_SEMANTICS: windows.DWORD = 0x02000000;
pub const INVALID_HANDLE_VALUE: windows.HANDLE = @ptrFromInt(@as(usize, @bitCast(@as(isize, -1))));
pub const FSCTL_QUERY_USN_JOURNAL: windows.DWORD = 0x000900F4;
pub const FSCTL_READ_USN_JOURNAL: windows.DWORD = 0x000900BB;

pub const USN_JOURNAL_DATA_V0 = extern struct {
    UsnJournalID: u64,
    FirstUsn: i64,
    NextUsn: i64,
    LowestValidUsn: i64,
    MaxUsn: i64,
    MaximumSize: u64,
    AllocationDelta: u64,
};

pub const READ_USN_JOURNAL_DATA_V0 = extern struct {
    StartUsn: i64,
    ReasonMask: windows.DWORD,
    ReturnOnlyOnClose: windows.DWORD,
    Timeout: u64,
    BytesToWaitFor: u64,
    UsnJournalID: u64,
};

pub const USN_RECORD_V2 = extern struct {
    RecordLength: windows.DWORD,
    MajorVersion: windows.WORD,
    MinorVersion: windows.WORD,
    FileReferenceNumber: u64,
    ParentFileReferenceNumber: u64,
    Usn: i64,
    TimeStamp: i64,
    Reason: windows.DWORD,
    SourceInfo: windows.DWORD,
    SecurityId: windows.DWORD,
    FileAttributes: windows.DWORD,
    FileNameLength: windows.WORD,
    FileNameOffset: windows.WORD,
};

const win_api = if (builtin.os.tag == .windows) struct {
    extern "kernel32" fn CreateFileW(
        lpFileName: [*:0]const u16,
        dwDesiredAccess: windows.DWORD,
        dwShareMode: windows.DWORD,
        lpSecurityAttributes: ?*anyopaque,
        dwCreationDisposition: windows.DWORD,
        dwFlagsAndAttributes: windows.DWORD,
        hTemplateFile: ?windows.HANDLE,
    ) callconv(.winapi) windows.HANDLE;

    extern "kernel32" fn DeviceIoControl(
        hDevice: windows.HANDLE,
        dwIoControlCode: windows.DWORD,
        lpInBuffer: ?*const anyopaque,
        nInBufferSize: windows.DWORD,
        lpOutBuffer: ?*anyopaque,
        nOutBufferSize: windows.DWORD,
        lpBytesReturned: ?*windows.DWORD,
        lpOverlapped: ?*anyopaque,
    ) callconv(.winapi) windows.BOOL;

    extern "kernel32" fn Sleep(dwMilliseconds: windows.DWORD) callconv(.winapi) void;
} else struct {};

fn formatWinVolumePath(volume_path: []const u8, out_buf: *[64]u8) []const u8 {
    // Convert "C:" or "C:\" to "\\.\C:" for CreateFileW volume access
    if (volume_path.len >= 2 and volume_path[1] == ':' and (volume_path.len == 2 or (volume_path.len == 3 and (volume_path[2] == '\\' or volume_path[2] == '/')))) {
        out_buf[0] = '\\';
        out_buf[1] = '\\';
        out_buf[2] = '.';
        out_buf[3] = '\\';
        out_buf[4] = volume_path[0];
        out_buf[5] = ':';
        return out_buf[0..6];
    }
    return volume_path;
}

pub fn streamUsnJournal(volume_path: []const u8, writer: anytype) !void {
    return streamUsnJournalWithOptions(volume_path, writer, .{});
}

pub fn streamUsnJournalWithOptions(volume_path: []const u8, writer: anytype, opts: JournalOptions) !void {
    if (builtin.os.tag != .windows) return error.UnsupportedPlatform;

    var vol_buf: [64]u8 = undefined;
    const norm_path = formatWinVolumePath(volume_path, &vol_buf);
    const wpath = try std.unicode.utf8ToUtf16LeAllocZ(std.heap.smp_allocator, norm_path);
    defer std.heap.smp_allocator.free(wpath);

    const handle = win_api.CreateFileW(
        wpath.ptr,
        GENERIC_READ,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
        null,
        OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS,
        null,
    );
    if (handle == INVALID_HANDLE_VALUE) {
        return error.AccessDenied;
    }
    defer windows.CloseHandle(handle);

    var journal_data: USN_JOURNAL_DATA_V0 = undefined;
    var bytes_returned: windows.DWORD = 0;
    if (win_api.DeviceIoControl(
        handle,
        FSCTL_QUERY_USN_JOURNAL,
        null,
        0,
        &journal_data,
        @sizeOf(USN_JOURNAL_DATA_V0),
        &bytes_returned,
        null,
    ) == .FALSE) {
        return error.Unexpected;
    }

    var next_usn: i64 = if (opts.start_usn > 0) opts.start_usn else journal_data.NextUsn;
    var buffer: [65536]u8 align(8) = undefined;
    const epoch_offset_100ns: u64 = 116444736000000000;

    while (true) {
        var read_data = READ_USN_JOURNAL_DATA_V0{
            .StartUsn = next_usn,
            .ReasonMask = opts.reason_mask,
            .ReturnOnlyOnClose = 0,
            .Timeout = 0,
            .BytesToWaitFor = 0,
            .UsnJournalID = journal_data.UsnJournalID,
        };

        if (win_api.DeviceIoControl(
            handle,
            FSCTL_READ_USN_JOURNAL,
            &read_data,
            @sizeOf(READ_USN_JOURNAL_DATA_V0),
            &buffer,
            @as(windows.DWORD, buffer.len),
            &bytes_returned,
            null,
        ) == .FALSE) {
            break;
        }

        if (bytes_returned <= 8) {
            if (!opts.follow) break;
            win_api.Sleep(opts.poll_interval_ms);
            continue;
        }

        next_usn = @as(*const i64, @ptrCast(@alignCast(buffer[0..8].ptr))).*;
        var offset: usize = 8;
        while (offset + @sizeOf(USN_RECORD_V2) <= bytes_returned) {
            const record_ptr: [*]const u8 = buffer[offset..].ptr;
            const record: *const USN_RECORD_V2 = @ptrCast(@alignCast(record_ptr));
            if (record.RecordLength == 0) break;

            var action_mask: u16 = 0;
            if (record.Reason & 0x00000100 != 0) action_mask |= @intFromEnum(EventAction.create);
            if (record.Reason & (0x00000001 | 0x00000002 | 0x00000004 | 0x00008000 | 0x80000000) != 0) action_mask |= @intFromEnum(EventAction.modify);
            if (record.Reason & 0x00000200 != 0) action_mask |= @intFromEnum(EventAction.delete);
            if (record.Reason & (0x00001000 | 0x00002000) != 0) action_mask |= @intFromEnum(EventAction.rename);

            if (action_mask != 0 and record.FileNameLength > 0 and record.FileNameOffset + record.FileNameLength <= record.RecordLength) {
                const name_u16_ptr: [*]const u16 = @ptrCast(@alignCast(record_ptr + record.FileNameOffset));
                const name_u16_slice = name_u16_ptr[0 .. record.FileNameLength / 2];

                var utf8_buf: [1024]u8 = undefined;
                if (std.unicode.utf16LeToUtf8(&utf8_buf, name_u16_slice)) |name_len| {
                    const file_time: u64 = @bitCast(record.TimeStamp);
                    const timestamp_ms: u64 = if (file_time > epoch_offset_100ns) (file_time - epoch_offset_100ns) / 10000 else 0;

                    writeEventPacket(
                        writer,
                        action_mask,
                        utf8_buf[0..name_len],
                        record.FileReferenceNumber,
                        record.ParentFileReferenceNumber,
                        timestamp_ms,
                    ) catch break;
                } else |_| {}
            }

            offset += record.RecordLength;
        }

        if (!opts.follow) break;
    }
}

// ---------------------------------------------------------------------------
// Linux VFS fanotify Stream
// ---------------------------------------------------------------------------

const linux_fan = struct {
    const FAN_CLASS_NOTIF: u32 = 0x00000000;
    const FAN_CLOEXEC: u32 = 0x00000001;
    const FAN_NONBLOCK: u32 = 0x00000002;
    const FAN_REPORT_FID: u32 = 0x00000200;
    const FAN_REPORT_DIR_FID: u32 = 0x00000400;
    const FAN_REPORT_NAME: u32 = 0x00000800;

    const FAN_MARK_ADD: u32 = 0x00000001;
    const FAN_MARK_FILESYSTEM: u32 = 0x00000100;

    const FAN_MODIFY: u64 = 0x00000002;
    const FAN_CLOSE_WRITE: u64 = 0x00000008;
    const FAN_ATTRIB: u64 = 0x00000004;
    const FAN_CREATE: u64 = 0x00000100;
    const FAN_DELETE: u64 = 0x00000200;
    const FAN_MOVED_FROM: u64 = 0x00000040;
    const FAN_MOVED_TO: u64 = 0x00000080;

    const FAN_EVENT_INFO_TYPE_FID: u8 = 1;
    const FAN_EVENT_INFO_TYPE_DFID_NAME: u8 = 2;

    const AT_FDCWD: i32 = -100;
    const O_RDONLY: u32 = 0;

    const FanotifyEventMetadata = extern struct {
        event_len: u32,
        vers: u8,
        reserved: u8,
        metadata_len: u16,
        mask: u64,
        fd: i32,
        pid: i32,
    };

    const FanotifyEventInfoHeader = extern struct {
        info_type: u8,
        pad: u8,
        len: u16,
    };

    const FileHandle = extern struct {
        handle_bytes: u32,
        handle_type: i32,
    };
};

pub fn streamFanotifyJournal(mount_path: []const u8, writer: anytype, opts: JournalOptions) !void {
    if (builtin.os.tag != .linux) return error.UnsupportedPlatform;

    const flags = linux_fan.FAN_CLASS_NOTIF |
        linux_fan.FAN_CLOEXEC |
        linux_fan.FAN_NONBLOCK |
        linux_fan.FAN_REPORT_FID |
        linux_fan.FAN_REPORT_DIR_FID |
        linux_fan.FAN_REPORT_NAME;

    const fan_rc = std.os.linux.syscall2(.fanotify_init, flags, linux_fan.O_RDONLY);
    const fan_err = std.os.linux.errno(fan_rc);
    if (fan_err != .SUCCESS) {
        return if (fan_err == .PERM or fan_err == .ACCES) error.AccessDenied else error.Unexpected;
    }
    const fan_fd: std.os.linux.fd_t = @intCast(fan_rc);
    defer _ = std.os.linux.close(fan_fd);

    const path_z = try std.heap.smp_allocator.dupeZ(u8, mount_path);
    defer std.heap.smp_allocator.free(path_z);

    const mask: u64 = linux_fan.FAN_CREATE |
        linux_fan.FAN_DELETE |
        linux_fan.FAN_MODIFY |
        linux_fan.FAN_CLOSE_WRITE |
        linux_fan.FAN_ATTRIB |
        linux_fan.FAN_MOVED_FROM |
        linux_fan.FAN_MOVED_TO;

    const mark_rc = std.os.linux.syscall5(
        .fanotify_mark,
        @as(usize, @bitCast(@as(isize, fan_fd))),
        linux_fan.FAN_MARK_ADD | linux_fan.FAN_MARK_FILESYSTEM,
        @as(usize, @truncate(mask)),
        @as(usize, @bitCast(@as(isize, linux_fan.AT_FDCWD))),
        @intFromPtr(path_z.ptr),
    );
    const mark_err = std.os.linux.errno(mark_rc);
    if (mark_err != .SUCCESS) {
        return if (mark_err == .PERM or mark_err == .ACCES) error.AccessDenied else error.FileNotFound;
    }

    var buf: [65536]u8 align(8) = undefined;
    while (true) {
        const read_rc = std.os.linux.read(fan_fd, &buf, buf.len);
        const read_err = std.os.linux.errno(read_rc);
        if (read_err == .AGAIN) {
            if (!opts.follow) break;
            std.Thread.sleep(@as(u64, opts.poll_interval_ms) * std.time.ns_per_ms);
            continue;
        }
        if (read_err != .SUCCESS or read_rc == 0) break;

        var offset: usize = 0;
        while (offset + @sizeOf(linux_fan.FanotifyEventMetadata) <= read_rc) {
            const meta: *const linux_fan.FanotifyEventMetadata = @ptrCast(@alignCast(buf[offset..].ptr));
            if (meta.event_len == 0 or offset + meta.event_len > read_rc) break;

            var action_mask: u16 = 0;
            if (meta.mask & linux_fan.FAN_CREATE != 0) action_mask |= @intFromEnum(EventAction.create);
            if (meta.mask & (linux_fan.FAN_MODIFY | linux_fan.FAN_CLOSE_WRITE | linux_fan.FAN_ATTRIB) != 0) action_mask |= @intFromEnum(EventAction.modify);
            if (meta.mask & linux_fan.FAN_DELETE != 0) action_mask |= @intFromEnum(EventAction.delete);
            if (meta.mask & (linux_fan.FAN_MOVED_FROM | linux_fan.FAN_MOVED_TO) != 0) action_mask |= @intFromEnum(EventAction.rename);

            if (action_mask != 0) {
                var name_slice: []const u8 = "";
                var file_id: u64 = 0;
                var info_off: usize = offset + meta.metadata_len;

                while (info_off + @sizeOf(linux_fan.FanotifyEventInfoHeader) <= offset + meta.event_len) {
                    const hdr: *const linux_fan.FanotifyEventInfoHeader = @ptrCast(@alignCast(buf[info_off..].ptr));
                    if (hdr.len < @sizeOf(linux_fan.FanotifyEventInfoHeader) or info_off + hdr.len > offset + meta.event_len) break;

                    // fsid (8 bytes) + file_handle (8 bytes) = 16 bytes after 4-byte info header
                    const handle_off = info_off + 4 + 8;
                    if (handle_off + @sizeOf(linux_fan.FileHandle) <= info_off + hdr.len) {
                        const fh: *const linux_fan.FileHandle = @ptrCast(@alignCast(buf[handle_off..].ptr));
                        const f_bytes_off = handle_off + @sizeOf(linux_fan.FileHandle);
                        if (f_bytes_off + 8 <= info_off + hdr.len) {
                            file_id = @as(*const u64, @ptrCast(@alignCast(buf[f_bytes_off..].ptr))).*;
                        }
                        if (hdr.info_type == linux_fan.FAN_EVENT_INFO_TYPE_DFID_NAME) {
                            const name_off = f_bytes_off + fh.handle_bytes;
                            if (name_off < info_off + hdr.len) {
                                const raw_name = buf[name_off .. info_off + hdr.len];
                                name_slice = std.mem.sliceTo(raw_name, 0);
                            }
                        }
                    }
                    info_off += hdr.len;
                }

                const ts_ms: u64 = @intCast(@max(@as(i64, 0), std.time.milliTimestamp()));
                writeEventPacket(writer, action_mask, name_slice, file_id, 0, ts_ms) catch break;
            }

            offset += meta.event_len;
        }

        if (!opts.follow) break;
    }
}
