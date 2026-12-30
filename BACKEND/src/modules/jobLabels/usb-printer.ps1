# Talks to a label printer on a USB cable of this PC, for usbPrinter.js.
# Commands come in as lines, one answer line each:
#   list               -> ok [{"id":"VID_0471&PID_8A00#001","name":"RETSOL RT-240"}]
#   open <id>          -> ok | err <text>
#   status <ms>        -> st <byte> | none | err <text>     (asks <ESC>!?)
#   send <base64>      -> ok | err <text>
#   close              -> ok
# Windows' print queue is not used: it cannot tell if the printer is out of labels.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

public static class JmsUsbPrinter {
  const string GUID = "{28d78fad-5a12-11d1-ae5b-0000f803a8c2}"; // USB printers
  const string CLASSES = @"SYSTEM\CurrentControlSet\Control\DeviceClasses\" + GUID;
  const string ENUM = @"SYSTEM\CurrentControlSet\Enum\";

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr sec, uint create, uint flags, IntPtr tpl);

  static FileStream dev;
  static Mutex mine;
  static readonly object gate = new object();
  static int last = -1;
  static Exception lost;

  static string PathOf(string id) { return @"\\?\USB#" + id + "#" + GUID; }

  static string Text(RegistryKey k, string name) {
    var s = k == null ? null : k.GetValue(name) as string;
    if (string.IsNullOrEmpty(s)) return "";
    return s.Substring(s.LastIndexOf(';') + 1);
  }

  // The printer's own name is on its USBPRINT child, which starts with the parent's prefix.
  static string NameOf(string id) {
    string prefix;
    using (var usb = Registry.LocalMachine.OpenSubKey(ENUM + @"USB\" + id.Replace('#', '\\'))) {
      prefix = usb == null ? null : usb.GetValue("ParentIdPrefix") as string;
    }
    if (string.IsNullOrEmpty(prefix)) return "USB printer";
    using (var root = Registry.LocalMachine.OpenSubKey(ENUM + "USBPRINT")) {
      if (root == null) return "USB printer";
      foreach (var model in root.GetSubKeyNames()) using (var m = root.OpenSubKey(model)) {
        foreach (var inst in m.GetSubKeyNames()) {
          if (!inst.StartsWith(prefix + "&", StringComparison.OrdinalIgnoreCase)) continue;
          using (var k = m.OpenSubKey(inst)) {
            var n = Text(k, "FriendlyName");
            if (n == "") n = Text(k, "DeviceDesc");
            return n == "" ? model : n;
          }
        }
      }
    }
    return "USB printer";
  }

  static string Json(string s) {
    var b = new StringBuilder("\"");
    foreach (var c in s) { if (c == '"' || c == '\\') b.Append('\\').Append(c); else if (c >= ' ' && c <= '~') b.Append(c); }
    return b.Append('"').ToString();
  }

  // Only printers that are plugged in and on: Windows also remembers old ones.
  static string List() {
    var found = new List<string>();
    using (var root = Registry.LocalMachine.OpenSubKey(CLASSES)) {
      if (root != null) foreach (var key in root.GetSubKeyNames()) {
        var m = Regex.Match(key, @"^##\?#USB#(.+)#\{", RegexOptions.IgnoreCase);
        if (!m.Success) continue;
        var id = m.Groups[1].Value;
        using (var h = CreateFile(PathOf(id), 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) {
          if (h.IsInvalid) continue;
        }
        found.Add("{\"id\":" + Json(id) + ",\"name\":" + Json(NameOf(id)) + "}");
      }
    }
    return "ok [" + string.Join(",", found) + "]";
  }

  static void Close() {
    if (dev != null) { try { dev.Dispose(); } catch { } dev = null; }
    if (mine != null) { try { mine.ReleaseMutex(); } catch { } mine.Dispose(); mine = null; }
  }

  static string Open(string id) {
    Close();
    // one process at a time, or a status question could land inside another job
    var m = new Mutex(false, @"Global\JMS-USB-" + Regex.Replace(id, @"[^\w]", "_"));
    bool got;
    try { got = m.WaitOne(3000); } catch (AbandonedMutexException) { got = true; }
    if (!got) { m.Dispose(); return "err It is printing something else"; }
    mine = m;
    var h = CreateFile(PathOf(id), 0xC0000000, 3, IntPtr.Zero, 3, 0x40000000, IntPtr.Zero);
    if (h.IsInvalid) {
      var code = Marshal.GetLastWin32Error();
      Close();
      return "err Windows error " + code;
    }
    var f = new FileStream(h, FileAccess.ReadWrite, 1, true);
    lock (gate) { last = -1; lost = null; }
    dev = f;
    var t = new Thread(() => {
      var b = new byte[256];
      try {
        for (;;) {
          var n = f.ReadAsync(b, 0, b.Length).Result;
          if (n > 0) lock (gate) { last = b[n - 1]; Monitor.PulseAll(gate); }
          else Thread.Sleep(30);
        }
      } catch (Exception e) { lock (gate) { if (dev == f) lost = e; Monitor.PulseAll(gate); } }
    });
    t.IsBackground = true;
    t.Start();
    return "ok";
  }

  static string Write(byte[] data, int ms) {
    if (dev == null) return "err Not open";
    // small pieces: the printer takes no more while its memory is full
    for (var at = 0; at < data.Length; at += 16384) {
      if (!dev.WriteAsync(data, at, Math.Min(16384, data.Length - at)).Wait(ms)) return "err The printer takes no more data";
    }
    return null;
  }

  static string Status(int ms) {
    lock (gate) { if (lost != null) return "err Connection lost"; last = -1; }
    var bad = Write(new byte[] { 0x1b, 0x21, 0x3f }, ms);
    if (bad != null) return "none";
    var end = DateTime.UtcNow.AddMilliseconds(ms);
    lock (gate) {
      while (last < 0 && lost == null) {
        var left = (int)(end - DateTime.UtcNow).TotalMilliseconds;
        if (left <= 0) return "none";
        Monitor.Wait(gate, left);
      }
      return last >= 0 ? "st " + last : "err Connection lost";
    }
  }

  static string Do(string line) {
    var i = line.IndexOf(' ');
    var cmd = i < 0 ? line : line.Substring(0, i);
    var arg = i < 0 ? "" : line.Substring(i + 1);
    switch (cmd) {
      case "list": return List();
      case "open": return Open(arg);
      case "status": return Status(int.Parse(arg));
      case "send": return Write(Convert.FromBase64String(arg), 120000) ?? "ok";
      case "close": Close(); return "ok";
      default: return "err Unknown command";
    }
  }

  public static void Run() {
    var input = new StreamReader(Console.OpenStandardInput(), Encoding.ASCII, false, 65536);
    var output = new StreamWriter(Console.OpenStandardOutput(), new ASCIIEncoding()) { AutoFlush = true, NewLine = "\n" };
    string line;
    while ((line = input.ReadLine()) != null) {
      string answer;
      try { answer = Do(line.Trim()); }
      catch (Exception e) { answer = "err " + Regex.Replace(e.GetBaseException().Message, @"\s+", " "); }
      output.WriteLine(answer);
    }
    Close();
  }
}
'@
[JmsUsbPrinter]::Run()
