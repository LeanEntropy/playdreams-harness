// The Windows part of godot-protected-start.mjs: one program at low integrity (Windows refuses its
// writes to normal files), on a desktop that is never shown, in a job that closes as one. Needs no
// administrator rights. It is built once per computer, by godot-protected-start.ps1.
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PlayDreamsProtectedStart
{
    [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public int size; public IntPtr descriptor; public int inherit; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct StartupInfo
    {
        public int size; public string reserved, desktop, title;
        public int x, y, width, height, columns, rows, fill, flags;
        public short show, reserved2; public IntPtr reserved3, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public int pid, tid; }
    [StructLayout(LayoutKind.Sequential)] struct Label { public IntPtr sid; public int attributes; }
    [StructLayout(LayoutKind.Sequential)] struct JobLimits
    {
        public long processTime, jobTime; public uint flags; public UIntPtr minSet, maxSet;
        public uint processes; public UIntPtr affinity; public uint priority, scheduling;
        public ulong io1, io2, io3, io4, io5, io6; public UIntPtr memory1, memory2, memory3, memory4;
    }
    [StructLayout(LayoutKind.Sequential)] struct JobCount { public long a, b, c, d; public uint faults, total, active, terminated; }

    [DllImport("advapi32", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32", SetLastError = true)] static extern bool DuplicateTokenEx(IntPtr token, uint access, IntPtr attributes, int level, int type, out IntPtr copy);
    [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertStringSidToSid(string text, out IntPtr sid);
    [DllImport("advapi32", SetLastError = true)] static extern bool SetTokenInformation(IntPtr token, int kind, ref Label label, int size);
    [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text, int revision, out IntPtr descriptor, IntPtr size);
    [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessAsUser(IntPtr token, string program, StringBuilder command, IntPtr a, IntPtr b, bool inherit, uint flags, IntPtr environment, string folder, ref StartupInfo startup, out ProcessInfo made);
    [DllImport("user32", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, uint access, ref SecurityAttributes attributes);
    [DllImport("kernel32", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int size);
    [DllImport("kernel32", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref uint limits, int size);
    [DllImport("kernel32", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out JobCount count, int size, IntPtr used);
    [DllImport("kernel32", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32")] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32")] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32")] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32")] static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32", SetLastError = true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32")] static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool all, uint ms);
    [DllImport("kernel32")] static extern uint SetErrorMode(uint mode);

    // No clipboard, system settings, screen mode, other desktops or sign-out for the program.
    const uint UiLimits = 0x2 | 0x4 | 0x8 | 0x10 | 0x40 | 0x80;
    const uint Tokens = 0x8B, KillOnClose = 0x2000, Suspended = 0x4, NoWindow = 0x08000000, Synchronize = 0x100000;

    static void Check(bool ok, string step)
    {
        if (!ok) throw new Exception(step + ": " + new Win32Exception(Marshal.GetLastWin32Error()).Message);
    }

    static uint Active(IntPtr job)
    {
        JobCount count;
        Check(QueryInformationJobObject(job, 1, out count, Marshal.SizeOf(typeof(JobCount)), IntPtr.Zero), "count");
        return count.active;
    }

    /// Runs until the program ends or `parent` does. 0: it ended by itself with code 0; 10: any other
    /// end; 9: some of its processes were still there 5 seconds after they were closed.
    public static int Run(string command, int parent)
    {
        SetErrorMode(3); // no crash dialogs, so that a crash is noticed at once
        IntPtr studio = OpenProcess(Synchronize, false, parent), token, low, sid, descriptor;
        Check(studio != IntPtr.Zero, "studio");
        Check(OpenProcessToken(Process.GetCurrentProcess().Handle, Tokens, out token), "token");
        Check(DuplicateTokenEx(token, Tokens, IntPtr.Zero, 2, 1, out low), "token copy");
        Check(ConvertStringSidToSid("S-1-16-4096", out sid), "low integrity");
        var label = new Label { sid = sid, attributes = 0x20 };
        Check(SetTokenInformation(low, 25, ref label, Marshal.SizeOf(typeof(Label)) + 12), "low integrity");

        var user = System.Security.Principal.WindowsIdentity.GetCurrent().User.Value;
        Check(ConvertStringSecurityDescriptorToSecurityDescriptor("D:(A;;GA;;;" + user + ")S:(ML;;NW;;;LW)", 1, out descriptor, IntPtr.Zero), "desktop rights");
        var rights = new SecurityAttributes { size = Marshal.SizeOf(typeof(SecurityAttributes)), descriptor = descriptor };
        var name = "pdpreview" + Process.GetCurrentProcess().Id;
        Check(CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, ref rights) != IntPtr.Zero, "desktop");

        var startup = new StartupInfo { desktop = name, flags = 0x100, input = GetStdHandle(-10), output = GetStdHandle(-11), error = GetStdHandle(-12) };
        startup.size = Marshal.SizeOf(typeof(StartupInfo));
        foreach (var pipe in new[] { startup.input, startup.output, startup.error }) Check(SetHandleInformation(pipe, 1, 1), "pipes");

        var job = CreateJobObject(IntPtr.Zero, null);
        Check(job != IntPtr.Zero, "job");
        var limits = new JobLimits { flags = KillOnClose };
        Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(JobLimits))), "job");
        uint ui = UiLimits;
        Check(SetInformationJobObject(job, 4, ref ui, 4), "job");
        ProcessInfo made;
        Check(CreateProcessAsUser(low, null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true, NoWindow | Suspended, IntPtr.Zero, null, ref startup, out made), "start");
        if (!AssignProcessToJobObject(job, made.process))
        {
            var error = Marshal.GetLastWin32Error();
            TerminateProcess(made.process, 1);
            throw new Exception("job: " + new Win32Exception(error).Message);
        }
        // Before the program runs, so that the first line is certainly ours.
        Console.Out.WriteLine("[HELPER] {\"pid\":" + made.pid + "}");
        Console.Out.Flush();
        ResumeThread(made.thread);

        WaitForMultipleObjects(2, new[] { studio, made.process }, false, 0xFFFFFFFF);
        uint code;
        GetExitCodeProcess(made.process, out code);
        TerminateJobObject(job, 1);
        for (int i = 0; i < 500 && Active(job) > 0; i++) Thread.Sleep(10);
        return Active(job) > 0 ? 9 : code == 0 ? 0 : 10;
    }
}
