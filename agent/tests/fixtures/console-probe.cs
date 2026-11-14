using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;

public static class ConsoleProbe
{
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public short Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    public struct BufferInfo
    {
        public short SizeX, SizeY, CursorX, CursorY;
        public ushort Attributes;
        public Rect Window;
        public short MaxX, MaxY;
    }
    [DllImport("kernel32.dll")]
    public static extern IntPtr GetStdHandle(int kind);
    [DllImport("kernel32.dll")]
    public static extern bool GetConsoleMode(IntPtr handle, out uint mode);
    [DllImport("kernel32.dll")]
    public static extern bool GetConsoleScreenBufferInfo(IntPtr handle, out BufferInfo info);
    [DllImport("kernel32.dll")]
    public static extern bool SetConsoleWindowInfo(IntPtr handle, bool absolute, ref Rect window);
    [DllImport("kernel32.dll")]
    public static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool owned);

    public static int Main(string[] args)
    {
        if (args[0] == "--exit") return int.Parse(args[1]);
        if (args[0] == "--child") { Thread.Sleep(Timeout.Infinite); return 0; }
        uint mode;
        BufferInfo info;
        bool owned;
        IntPtr output = GetStdHandle(-11);
        bool console = GetConsoleMode(output, out mode);
        bool buffer = GetConsoleScreenBufferInfo(output, out info);
        bool resize = buffer && SetConsoleWindowInfo(output, true, ref info.Window);
        bool job = IsProcessInJob(Process.GetCurrentProcess().Handle, IntPtr.Zero, out owned) && owned;
        Process child = Process.Start(new ProcessStartInfo {
            FileName = Process.GetCurrentProcess().MainModule.FileName,
            Arguments = "--child", UseShellExecute = false
        });
        File.WriteAllLines(args[0] + ".tmp", new[] {
            Process.GetCurrentProcess().Id.ToString(), child.Id.ToString(),
            console.ToString(), resize.ToString(), job.ToString()
        }.Concat(args.Skip(1)));
        File.Move(args[0] + ".tmp", args[0]);
        Thread.Sleep(Timeout.Infinite);
        return 0;
    }
}
