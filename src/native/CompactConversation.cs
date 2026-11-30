using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;

internal static class CompactConversation
{
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flag);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr arg, IntPtr data, uint flags, uint ms, out IntPtr result);
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr window, ref Point point);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    static readonly TreeScope Below = TreeScope.Descendants;

    static AutomationElement Named(AutomationElement parent, ControlType type, string name)
    {
        var matches = parent.FindAll(Below, new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, type),
            new PropertyCondition(AutomationElement.NameProperty, name)));
        return matches.Count == 1 ? matches[0] : null;
    }

    static bool Matches(AutomationElement doc, Guid id)
    {
        Uri url;
        var raw = doc.GetCurrentPropertyValue(ValuePattern.ValueProperty) as string;
        return Uri.TryCreate(raw, UriKind.Absolute, out url) && url.Scheme == "https" &&
            url.IsLoopback && String.Equals(url.AbsolutePath, "/c/" + id, StringComparison.OrdinalIgnoreCase);
    }

    static bool Active(IntPtr hwnd)
    {
        return !IsIconic(hwnd) && GetAncestor(GetForegroundWindow(), 2) == hwnd;
    }

    static bool ClickControl(IntPtr hwnd, AutomationElement option)
    {
        object scroll;
        if (option.Current.IsOffscreen && option.TryGetCurrentPattern(ScrollItemPattern.Pattern, out scroll))
            ((ScrollItemPattern)scroll).ScrollIntoView();
        System.Windows.Point location;
        if (!option.TryGetClickablePoint(out location)) return false;
        var under = AutomationElement.FromPoint(location);
        while (under != null && !Automation.Compare(under, option)) under = TreeWalker.RawViewWalker.GetParent(under);
        if (under == null || !Active(hwnd)) return false;
        var pt = new Point { X = (int)location.X, Y = (int)location.Y };
        IntPtr target = WindowFromPoint(pt);
        if (GetAncestor(target, 2) != hwnd || !ScreenToClient(target, ref pt)) return false;
        var pos = new IntPtr((pt.X & 65535) | (pt.Y << 16));
        IntPtr result;
        return SendMessageTimeout(target, 0x0201, new IntPtr(1), pos, 2, 700, out result) != IntPtr.Zero &&
            SendMessageTimeout(target, 0x0202, IntPtr.Zero, pos, 2, 700, out result) != IntPtr.Zero;
    }

    static bool IsCompactCommand(AutomationElement editor, ValuePattern value)
    {
        string draft = value.Current.Value.Trim();
        if (draft == "/compact") return true;
        if (draft != "compact") return false;
        var text = Named(editor, ControlType.Text, "compact");
        var chip = text == null ? null : TreeWalker.RawViewWalker.GetParent(text);
        return chip != null && Array.IndexOf(chip.Current.ClassName.Split(' '), "inline-pill") >= 0;
    }

    static int Submit(IntPtr hwnd, Guid id)
    {
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        using (var process = Process.GetProcessById((int)pid))
            if (!String.Equals(process.ProcessName, "Antigravity", StringComparison.OrdinalIgnoreCase)) return 2;
        if (!Active(hwnd)) return 2;
        var root = AutomationElement.FromHandle(hwnd);
        var documents = root.FindAll(Below, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
        AutomationElement doc = null;
        foreach (AutomationElement candidate in documents)
            if (Matches(candidate, id)) { if (doc != null) return 2; doc = candidate; }
        if (doc == null) return 2;
        var editor = Named(doc, ControlType.ComboBox, "Message input");
        if (editor == null || !editor.Current.IsEnabled || editor.Current.IsOffscreen) return 3;
        var value = (ValuePattern)editor.GetCurrentPattern(ValuePattern.Pattern);
        if (value.Current.IsReadOnly) return 3;
        if (!String.IsNullOrWhiteSpace(value.Current.Value) || Named(doc, ControlType.Text, "Ask anything, @ to mention, / for actions") == null ||
            Named(doc, ControlType.Button, "Send message") != null) return 3;
        editor.SetFocus();
        if (!Active(hwnd) || !Matches(doc, id) || !String.IsNullOrWhiteSpace(value.Current.Value) ||
            !Automation.Compare(AutomationElement.FocusedElement, editor)) return 3;
        // Route only the menu opener to this window. Never paste into the system-wide focus.
        IntPtr result;
        if (SendMessageTimeout(hwnd, 0x0102, new IntPtr('/'), new IntPtr(1), 2, 700, out result) == IntPtr.Zero) return 4;
        var timer = Stopwatch.StartNew();
        while (timer.ElapsedMilliseconds < 3000)
        {
            if (!Active(hwnd) || !Matches(doc, id)) return 2;
            var menu = Named(doc, ControlType.List, "Mentions");
            if (menu != null && value.Current.Value.TrimEnd() == "/")
            {
                foreach (AutomationElement option in menu.FindAll(Below, new PropertyCondition(
                    AutomationElement.ControlTypeProperty, ControlType.ListItem)))
                {
                    if (!option.Current.Name.StartsWith("compact Compact the conversation now", StringComparison.Ordinal)) continue;
                    if (!Active(hwnd) || !Matches(doc, id) || value.Current.Value.TrimEnd() != "/") return 4;
                    if (!ClickControl(hwnd, option)) return 4;
                    // Some host versions run the action immediately, others leave the command for submission.
                    for (int attempt = 0; attempt < 15; attempt++)
                    {
                        Thread.Sleep(90);
                        if (!Matches(doc, id)) return 4;
                        string draft = value.Current.Value.Trim();
                        if (draft.Length == 0) return 0;
                        if (!IsCompactCommand(editor, value)) continue;
                        var send = Named(doc, ControlType.Button, "Send message");
                        if (send == null || !send.Current.IsEnabled) continue;
                        if (!Active(hwnd) || !Matches(doc, id) || !IsCompactCommand(editor, value)) return 4;
                        return ClickControl(hwnd, send) ? 0 : 4;
                    }
                    return 4;
                }
            }
            Thread.Sleep(60);
        }
        return 4;
    }

    [MTAThread]
    static int Main(string[] args)
    {
        long hwnd;
        Guid id;
        if (args.Length != 2 || !Int64.TryParse(args[0], out hwnd) || hwnd <= 0 || !Guid.TryParseExact(args[1], "D", out id)) return 2;
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); return Submit(new IntPtr(hwnd), id); }
        catch (Exception error)
        {
            if (error is OutOfMemoryException || error is StackOverflowException) throw;
            return 4;
        }
    }
}
