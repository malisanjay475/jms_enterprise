using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Text;

// The installed iVMS Lite SDK is x86. Keep it outside the x64 Electron process.
class HikStream {
    const string SDK = "HCNetSDK.dll";
    delegate void Callback(int handle, uint type, IntPtr data, int size, IntPtr context);
    [DllImport(SDK)] static extern bool NET_DVR_Init();
    [DllImport(SDK)] static extern int NET_DVR_Login_V30(string host, ushort port, string user, string password, [Out] byte[] info);
    [DllImport(SDK)] static extern int NET_DVR_RealPlay_V40(int id, int[] preview, Callback callback, IntPtr context);
    [DllImport(SDK)] static extern uint NET_DVR_GetLastError();
    [DllImport(SDK)] static extern bool NET_DVR_StopRealPlay(int handle);
    [DllImport(SDK)] static extern bool NET_DVR_Logout(int id);
    [DllImport(SDK)] static extern bool NET_DVR_Cleanup();
    static readonly Stream output = Console.OpenStandardOutput();
    static readonly Callback callback = Write;
    static readonly ManualResetEvent done = new ManualResetEvent(false);
    static void Write(int handle, uint type, IntPtr data, int size, IntPtr context) {
        if ((type != 1 && type != 2) || size <= 0) return;
        try {
            var bytes = new byte[size];
            Marshal.Copy(data, bytes, 0, size);
            output.Write(bytes, 0, size);
        } catch (IOException) { done.Set(); }
    }
    static int Fail(string step) {
        Console.Error.WriteLine("Hikvision " + step + " error " + NET_DVR_GetLastError());
        return 1;
    }
    static int Main(string[] args) {
        Console.InputEncoding = new UTF8Encoding(false);
        int id = -1, live = -1;
        if (!NET_DVR_Init()) return Fail("initialization");
        try {
            var info = new byte[1024];
            id = NET_DVR_Login_V30(args[0], ushort.Parse(args[1]), Console.ReadLine(), Console.ReadLine(), info);
            if (id < 0) return Fail("login");
            // x86 NET_DVR_PREVIEWINFO: channel, stream type, TCP, null HWND, blocking.
            var preview = new int[128];
            int channel = int.Parse(args[2]);
            // NET_DVR_DEVICEINFO_V30: digital-only NVRs may number inputs from 33.
            if (info[52] == 0 && info[66] > 1 && channel < info[66])
                channel += info[66] - 1;
            preview[0] = channel;
            preview[1] = int.Parse(args[3]);
            preview[4] = 1;
            live = NET_DVR_RealPlay_V40(id, preview, callback, IntPtr.Zero);
            if (live < 0) return Fail("preview");
            ThreadPool.QueueUserWorkItem(delegate { Console.ReadLine(); done.Set(); });
            done.WaitOne();
            return 0;
        } finally {
            if (live >= 0) NET_DVR_StopRealPlay(live);
            if (id >= 0) NET_DVR_Logout(id);
            NET_DVR_Cleanup();
        }
    }
}
