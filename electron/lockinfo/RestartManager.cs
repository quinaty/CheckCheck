using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public class RmLock
{
    [StructLayout(LayoutKind.Sequential)]
    struct RM_UNIQUE_PROCESS
    {
        public int dwProcessId;
        public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct RM_PROCESS_INFO
    {
        public RM_UNIQUE_PROCESS Process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
        public string strAppName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
        public string strServiceShortName;
        public int ApplicationType;
        public uint AppStatus;
        public uint TSSessionId;
        [MarshalAs(UnmanagedType.Bool)]
        public bool bRestartable;
    }

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmStartSession(out uint pSessionHandle, int dwSessionFlags, string strSessionKey);

    [DllImport("rstrtmgr.dll")]
    static extern int RmEndSession(uint pSessionHandle);

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmRegisterResources(uint pSessionHandle, uint nFiles, string[] rgsFilenames,
        uint nApplications, RM_UNIQUE_PROCESS[] rgApplications, uint nServices, string[] rgsServiceNames);

    [DllImport("rstrtmgr.dll")]
    static extern int RmGetList(uint dwSessionHandle, out uint pnProcInfoNeeded, ref uint pnProcInfo,
        [In, Out] RM_PROCESS_INFO[] rgAffectedApps, ref uint lpdwRebootReasons);

    // Returns "pid|appname" lines for every process that currently holds the file.
    public static string[] Who(string path)
    {
        uint handle;
        string key = Guid.NewGuid().ToString();
        if (RmStartSession(out handle, 0, key) != 0) return new string[0];

        try
        {
            string[] files = new string[] { path };
            if (RmRegisterResources(handle, (uint)files.Length, files, 0, null, 0, null) != 0)
                return new string[0];

            uint needed = 0;
            uint count = 0;
            uint reasons = 0;
            int res = RmGetList(handle, out needed, ref count, null, ref reasons);
            if (needed == 0) return new string[0];

            var infos = new RM_PROCESS_INFO[needed];
            count = needed;
            res = RmGetList(handle, out needed, ref count, infos, ref reasons);
            if (res != 0) return new string[0];

            var list = new List<string>();
            for (int i = 0; i < count; i++)
                list.Add(infos[i].Process.dwProcessId + "|" + infos[i].strAppName);
            return list.ToArray();
        }
        finally
        {
            RmEndSession(handle);
        }
    }

    // Diagnostic variant: returns the raw HRESULTs so we can see where it stops.
    public static string Dbg(string path)
    {
        uint handle;
        string key = Guid.NewGuid().ToString();
        int start = RmStartSession(out handle, 0, key);
        if (start != 0) return "RmStartSession=" + start;
        try
        {
            string[] files = new string[] { path };
            int reg = RmRegisterResources(handle, (uint)files.Length, files, 0, null, 0, null);
            uint needed = 0, count = 0, reasons = 0;
            int res1 = RmGetList(handle, out needed, ref count, null, ref reasons);
            if (needed == 0) return "reg=" + reg + " res1=" + res1 + " needed=0";
            var infos = new RM_PROCESS_INFO[needed];
            count = needed;
            int res2 = RmGetList(handle, out needed, ref count, infos, ref reasons);
            string names = "";
            for (int i = 0; i < count; i++) names += infos[i].Process.dwProcessId + ":" + infos[i].strAppName + ";";
            return "reg=" + reg + " res1=" + res1 + " res2=" + res2 + " count=" + count + " names=" + names;
        }
        finally
        {
            RmEndSession(handle);
        }
    }
}
