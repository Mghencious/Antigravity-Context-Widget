param(
    [long]$Widget,
    [int]$HitX,
    [int]$HitY,
    [ValidateSet('Read', 'ShowInactive', 'Click', 'Drag', 'SelectGear', 'FrontAt')][string]$Action = 'Read',
    [int]$DragX = 0,
    [int]$EndX = 0,
    [int]$EndY = 0
)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class WidgetHitTest
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
    [DllImport("user32.dll")] private static extern IntPtr ChildWindowFromPointEx(IntPtr parent, Point point, uint flags);
    [DllImport("user32.dll")] private static extern int MapWindowPoints(IntPtr from, IntPtr to, ref Point point, uint count);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint mode);
    [DllImport("user32.dll")] private static extern int GetWindowRgn(IntPtr window, IntPtr region);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);
    [DllImport("gdi32.dll")] private static extern bool PtInRegion(IntPtr region, int x, int y);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr region);

    private static long At(Rect rect, double scale, int x, int y)
    {
        return GetAncestor(WindowFromPoint(new Point {
            X = rect.Left + (int)Math.Round(x * scale),
            Y = rect.Top + (int)Math.Round(y * scale)
        }), 2).ToInt64();
    }

    public static long FrontAt(long window, int x, int y)
    {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        Rect rect;
        if (!GetWindowRect(new IntPtr(window), out rect)) throw new InvalidOperationException("Window unavailable");
        return At(rect, GetDpiForWindow(new IntPtr(window)) / 96.0, x, y);
    }

    public static string Click(long widget, int x, int y)
    {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        IntPtr window = new IntPtr(widget);
        double scale = GetDpiForWindow(window) / 96.0;
        Point point = new Point { X = (int)Math.Round(x * scale), Y = (int)Math.Round(y * scale) };
        // Resolve inside this fixture even when another desktop app covers it.
        IntPtr target = ChildWindowFromPointEx(window, point, 3); // skip hidden and disabled children
        StringBuilder name = new StringBuilder(96);
        GetClassName(target, name, name.Capacity);
        if (target == IntPtr.Zero) throw new InvalidOperationException("Click is outside the fixture");
        MapWindowPoints(window, target, ref point, 1);
        IntPtr position = new IntPtr((point.X & 0xffff) | (point.Y << 16));
        if (!PostMessage(target, 0x200, IntPtr.Zero, position) ||
            !PostMessage(target, 0x201, new IntPtr(1), position) ||
            !PostMessage(target, 0x202, IntPtr.Zero, position))
            throw new InvalidOperationException("Could not deliver native mouse messages");
        return name.ToString();
    }

    public static void Drag(long widget, int x, int y, int delta)
    {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        Rect rect;
        Point previous;
        if (!GetWindowRect(new IntPtr(widget), out rect) || !GetCursorPos(out previous))
            throw new InvalidOperationException("Cannot locate fixture");
        double scale = GetDpiForWindow(new IntPtr(widget)) / 96.0;
        int start = rect.Left + (int)Math.Round(x * scale);
        int top = rect.Top + (int)Math.Round(y * scale);
        try {
            SetCursorPos(start, top);
            System.Threading.Thread.Sleep(120);
            if (At(rect, scale, x, y) != widget) throw new InvalidOperationException("Drag target is covered");
            mouse_event(2, 0, 0, 0, UIntPtr.Zero);
            try {
                for (int i = 1; i <= 12; i++) {
                    System.Threading.Thread.Sleep(35);
                    SetCursorPos(start + (int)Math.Round(delta * scale * i / 12), top);
                }
                System.Threading.Thread.Sleep(650);
            } finally { mouse_event(4, 0, 0, 0, UIntPtr.Zero); }
        } finally { SetCursorPos(previous.X, previous.Y); }
    }

    public static string Read(long widget, int x, int y)
    {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        IntPtr window = new IntPtr(widget);
        Rect rect;
        if (!GetWindowRect(window, out rect)) throw new InvalidOperationException("Widget window unavailable");
        double scale = GetDpiForWindow(window) / 96.0;
        IntPtr region = CreateRectRgn(0, 0, 0, 0);
        try
        {
            if (GetWindowRgn(window, region) == 0) throw new InvalidOperationException("Window has no native hit region");
            bool includesHit = PtInRegion(region, (int)Math.Round(x * scale), (int)Math.Round(y * scale));
            bool includesGap = PtInRegion(region, (int)Math.Round(scale), (int)Math.Round(scale));
            return At(rect, scale, x, y).ToString() + ',' + At(rect, scale, 1, 1).ToString() + ',' + includesHit + ',' + includesGap;
        }
        finally { DeleteObject(region); }
    }

    public static void SelectGear(long widget, int x, int y, int endX, int endY)
    {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        Rect rect;
        Point previous;
        if (!GetWindowRect(new IntPtr(widget), out rect) || !GetCursorPos(out previous))
            throw new InvalidOperationException("Cannot locate fixture");
        double scale = GetDpiForWindow(new IntPtr(widget)) / 96.0;
        try {
            for (int i = 0; i <= 8; i++) {
                int px = x + (endX - x) * i / 8, py = y + (endY - y) * i / 8;
                SetCursorPos(rect.Left + (int)Math.Round(px * scale), rect.Top + (int)Math.Round(py * scale));
                System.Threading.Thread.Sleep(i == 0 ? 200 : 35);
                if (At(rect, scale, px, py) != widget)
                    throw new InvalidOperationException("Transparent hover path lost the pointer at step " + i +
                        " (expected " + widget + ", hit/region " + Read(widget, px, py) + ")");
            }
            Click(widget, endX, endY);
        } finally { SetCursorPos(previous.X, previous.Y); }
    }
}
"@

switch ($Action) {
    'Read' { [WidgetHitTest]::Read($Widget, $HitX, $HitY) }
    'ShowInactive' { [void][WidgetHitTest]::ShowWindowAsync([IntPtr]$Widget, 8) }
    'Click' { [WidgetHitTest]::Click($Widget, $HitX, $HitY) }
    'FrontAt' { [WidgetHitTest]::FrontAt($Widget, $HitX, $HitY) }
    'Drag' { [WidgetHitTest]::Drag($Widget, $HitX, $HitY, $DragX) }
    'SelectGear' { [WidgetHitTest]::SelectGear($Widget, $HitX, $HitY, $EndX, $EndY) }
}
