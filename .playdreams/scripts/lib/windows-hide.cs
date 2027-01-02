// Closes a file, or a folder and everything made in it later, to low-integrity programs: they may not
// read it (NR), write to it (NW) or run it (NX). The user's normal programs notice nothing. Windows'
// own icacls can only stop the writes. Used by windows-private-file.mjs.
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;

public static class PlayDreamsHide
{
    [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text, int revision, out IntPtr descriptor, IntPtr size);
    [DllImport("advapi32", SetLastError = true)] static extern bool GetSecurityDescriptorSacl(IntPtr descriptor, out bool present, out IntPtr list, out bool byDefault);
    [DllImport("advapi32", CharSet = CharSet.Unicode)] static extern int SetNamedSecurityInfo(string path, int kind, int what, IntPtr owner, IntPtr group, IntPtr access, IntPtr label);

    public static void Hide(string path, bool folder)
    {
        IntPtr descriptor, list;
        bool present, byDefault;
        if (!ConvertStringSecurityDescriptorToSecurityDescriptor("S:(ML;" + (folder ? "OICI" : "") + ";NWNRNX;;;ME)", 1, out descriptor, IntPtr.Zero)
            || !GetSecurityDescriptorSacl(descriptor, out present, out list, out byDefault))
            throw new Win32Exception();
        int error = SetNamedSecurityInfo(path, 1, 0x10, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, list);
        if (error == 5)
        {
            Own(path, folder);
            error = SetNamedSecurityInfo(path, 1, 0x10, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, list);
        }
        if (error != 0) throw new Win32Exception(error);
    }

    // The label needs more than Modify, which is all that a second drive gives. The owner may always
    // change the rights of what they own, so they get full control of it. Of anybody else's this throws.
    static void Own(string path, bool folder)
    {
        FileSystemSecurity rights = folder
            ? (FileSystemSecurity)Directory.GetAccessControl(path, AccessControlSections.Access)
            : File.GetAccessControl(path, AccessControlSections.Access);
        rights.AddAccessRule(new FileSystemAccessRule(WindowsIdentity.GetCurrent().User, FileSystemRights.FullControl,
            folder ? InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit : InheritanceFlags.None,
            PropagationFlags.None, AccessControlType.Allow));
        if (folder) Directory.SetAccessControl(path, (DirectorySecurity)rights);
        else File.SetAccessControl(path, (FileSecurity)rights);
    }
}
