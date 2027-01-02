using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;

public static class TintWorker {
    [DllImport("userenv.dll", CharSet=CharSet.Unicode)]
    static extern int CreateAppContainerProfile(string name,string display,string description,IntPtr caps,int count,out IntPtr sid);
    [DllImport("userenv.dll", CharSet=CharSet.Unicode)]
    static extern int DeleteAppContainerProfile(string name);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] limits, int size);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr bytes);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, int flags, IntPtr key, IntPtr value, IntPtr size, IntPtr old, IntPtr length);
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo { public IntPtr process, thread; public int pid, tid; }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcess(string exe, StringBuilder command, IntPtr pa, IntPtr ta, bool inherit,
        uint flags, string environment, string cwd, byte[] startup, out ProcessInfo info);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern int WaitForSingleObject(IntPtr handle, int milliseconds);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    static void Check(bool ok) {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    // One launcher per invocation. Attribute buffers live until this process exits.
    static void Attribute(IntPtr list, int key, IntPtr pointer, int size) {
        IntPtr data = Marshal.AllocHGlobal(size);
        Marshal.Copy(new byte[size], 0, data, size);
        Marshal.WriteIntPtr(data, pointer);
        Check(UpdateProcThreadAttribute(list,0,(IntPtr)key,data,(IntPtr)size,IntPtr.Zero,IntPtr.Zero));
    }
    public static void Run(string exe, string dir) {
        if (IntPtr.Size != 8) throw new PlatformNotSupportedException();
        bool created;
        using (var slot = new System.Threading.Mutex(false, "Local\\PlayDreams.TintWorker", out created)) {
            if (!created) throw new InvalidOperationException("Worker busy");
            RunOnce(exe,dir);
        }
    }
    static string Profile(string root) {
        var id = Path.GetFileName(root);
        return "PD.Tint."+Guid.ParseExact(id,"N").ToString("N");
    }
    public static void Recover(string root) {
        // An active launch holds ready exclusively. Removing it also fences late launches.
        File.Delete(Path.Combine(root,"ready"));
        Marshal.ThrowExceptionForHR(DeleteAppContainerProfile(Profile(root)));
    }
    static void RunOnce(string exe,string dir) {
        IntPtr sid;
        var root = Directory.GetParent(dir).FullName;
        var name = Profile(root);
        using (File.Open(Path.Combine(root,"ready"),FileMode.Open,FileAccess.Read,FileShare.None)) {
            Marshal.ThrowExceptionForHR(CreateAppContainerProfile(name,name,name,IntPtr.Zero,0,out sid));
            try { Launch(exe,dir,sid); }
            finally { Marshal.ThrowExceptionForHR(DeleteAppContainerProfile(name)); }
        }
    }
    // Bound the scan itself. Include inputs, output and Blender's temporary subdirectories.
    static void CheckStage(string dir) {
        long remaining = 64L << 20;
        int entries = 256;
        Scan(new DirectoryInfo(dir),0,ref remaining,ref entries);
    }
    static void Scan(DirectoryInfo folder,int depth,ref long remaining,ref int entries) {
        if (depth > 8 || (folder.Attributes & FileAttributes.ReparsePoint) != 0)
            throw new IOException("Unsafe worker directory");
        foreach (var item in folder.EnumerateFileSystemInfos()) {
            if (--entries < 0) throw new IOException("Worker entry limit exceeded");
            if ((item.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Unsafe worker entry");
            var child = item as DirectoryInfo;
            if (child != null) Scan(child,depth+1,ref remaining,ref entries);
            else if ((remaining -= ((FileInfo)item).Length) < 0)
                throw new IOException("Worker byte limit exceeded");
        }
    }
    static void Launch(string exe,string dir,IntPtr sid) {
        CheckStage(dir);
        var acl = Directory.GetAccessControl(dir);
        acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid), FileSystemRights.Modify,
            InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        Directory.SetAccessControl(dir,acl);
        IntPtr job = CreateJobObject(IntPtr.Zero,null);
        Check(job != IntPtr.Zero);
        try {
            // x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION. Kill on close, job memory, active process.
            var limits = new byte[144];
            BitConverter.GetBytes(0x2208).CopyTo(limits,16);
            BitConverter.GetBytes(1).CopyTo(limits,40);
            BitConverter.GetBytes(2147483648L).CopyTo(limits,120);
            Check(SetInformationJobObject(job,9,limits,limits.Length));
            IntPtr bytes = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref bytes);
            IntPtr list = Marshal.AllocHGlobal(bytes);
            Check(InitializeProcThreadAttributeList(list,2,0,ref bytes));
            Attribute(list,0x20009,sid,24); // SECURITY_CAPABILITIES, no capabilities
            Attribute(list,0x2000D,job,8);  // JOB_LIST, assigned before first instruction
            var startup = new byte[112]; // x64 STARTUPINFOEXW
            BitConverter.GetBytes(startup.Length).CopyTo(startup,0);
            BitConverter.GetBytes(list.ToInt64()).CopyTo(startup,104);
            var script = File.Exists(Path.Combine(dir,"render.py")) ? "render.py" : File.Exists(Path.Combine(dir,"edit_rig.py")) ? "edit_rig.py" : File.Exists(Path.Combine(dir,"split_parts.py")) ? "split_parts.py" : File.Exists(Path.Combine(dir,"export_fbx.py")) ? "export_fbx.py" : "bake_tint.py";
            var cmd = new StringBuilder("\""+exe+"\" --background --factory-startup --offline-mode --disable-autoexec --python-exit-code 1 --python check_worker.py --python "+script+" -- \""+dir+"\"");
            string env = "APPDATA="+dir+"\0LOCALAPPDATA="+dir+"\0SystemRoot="+Environment.GetEnvironmentVariable("SystemRoot")+"\0TEMP="+dir+"\0TMP="+dir+"\0USERPROFILE="+dir+"\0\0";
            ProcessInfo child;
            Check(CreateProcess(exe,cmd,IntPtr.Zero,IntPtr.Zero,false,0x08080400,env,dir,startup,out child));
            CloseHandle(child.thread);
            try {
                var timer = System.Diagnostics.Stopwatch.StartNew();
                var cancel = Path.Combine(Directory.GetParent(dir).FullName,"cancel");
                while (WaitForSingleObject(child.process,100)!=0) {
                    if (timer.ElapsedMilliseconds>=90000 || File.Exists(cancel)) throw new TimeoutException();
                    CheckStage(dir);
                }
                CheckStage(dir);
                uint code;
                Check(GetExitCodeProcess(child.process,out code));
                if (code!=0) throw new Exception("Worker exit "+code);
            } catch {
                CloseHandle(job);
                job = IntPtr.Zero;
                WaitForSingleObject(child.process,3000);
                throw;
            } finally { CloseHandle(child.process); }
        } finally { if (job!=IntPtr.Zero) CloseHandle(job); }
    }
}

