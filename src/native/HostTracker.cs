using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

internal static class HostTracker
{
    private const int ExtendedFrameBounds = 9;
    private const int WindowOwner = -8;
    private const int RootAncestor = 2;
    private const uint NextWindow = 2;
    private const uint OwnerWindow = 4;
    private const int Cloaked = 14;
    private const int Style = -16;
    private const int ExtendedStyle = -20;
    private const uint ForegroundEvent = 0x0003;
    private const uint MoveSizeStart = 0x000A;
    private const uint MinimizeEnd = 0x0017;
    private const uint ReorderEvent = 0x8004;
    private const uint FocusEvent = 0x8005;
    private const uint SelectionEnd = 0x8009;
    private const uint LocationEvent = 0x800B;
    private const uint NameEvent = 0x800C;
    private const uint SkipOwnProcess = 0x0002;

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorInfo { public int Size; public Rect Monitor, Work; public uint Flags; }

    private delegate bool EnumWindow(IntPtr window, IntPtr parameter);
    private delegate void WinEvent(IntPtr hook, uint eventId, IntPtr window, int obj, int child, uint thread, uint time);

    [StructLayout(LayoutKind.Sequential)]
    private struct Message
    {
        public IntPtr Window;
        public uint Id;
        public UIntPtr WParam;
        public IntPtr LParam;
        public uint Time;
        public int X, Y;
        public uint Private;
    }

    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern IntPtr GetTopWindow(IntPtr parent);
    [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, int flag);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindow callback, IntPtr param);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint minimum, uint maximum, IntPtr module, WinEvent callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32.dll")] private static extern bool PeekMessage(out Message message, IntPtr window, uint min, uint max, uint remove);
    [DllImport("user32.dll")] private static extern IntPtr DispatchMessage(ref Message message);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
    private static extern IntPtr SetWindowLong64(IntPtr window, int index, IntPtr value);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW", SetLastError = true)]
    private static extern IntPtr SetWindowLong32(IntPtr window, int index, IntPtr value);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect bounds, int size);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] private static extern int DwmWindowFlag(IntPtr window, int attribute, out int flag, int size);

    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    private static readonly Stopwatch Clock = Stopwatch.StartNew();
    private static readonly AutoResetEvent UiWake = new AutoResetEvent(false);
    private static readonly object Shared = new object();
    private static readonly WinEvent HookCallback = OnWinEvent;
    private static readonly AutomationFocusChangedEventHandler FocusCallback = delegate { UiWake.Set(); };
    private static volatile bool stopping;
    private static bool dirty = true;
    private static IntPtr host;
    private static IntPtr requestedHost;
    private static bool requestedActive;
    private static Hint[] hints = new Hint[0];
    private static IntPtr hintHost;
    private static string conversationPage;
    private static long pageSampleTime;
    private static long probeStarted = -1;
    private static string probeStatus = "waiting";
    private static IntPtr widget;
    private static IntPtr requestedOwner;
    private static IntPtr appliedWidget;
    private static IntPtr appliedOwner;
    private static bool ownerPending;
    private static bool ownerOk = true;
    private static uint widgetPid;

    private sealed class Hint
    {
        public string text { get; set; }
        public string kind { get; set; }
    }

    private static string Argument(string[] args, string name)
    {
        string value = Array.Find(args, delegate(string arg) { return arg.StartsWith(name + "=", StringComparison.Ordinal); });
            return value == null ? null : value.Substring(name.Length + 1);
    }

    private static uint ProcessOf(IntPtr window)
    {
        uint process;
        GetWindowThreadProcessId(window, out process);
        return process;
    }

    private static bool IsHost(IntPtr window)
    {
        return window != IntPtr.Zero && IsWindow(window) && IsWindowVisible(window) &&
            GetWindow(window, OwnerWindow) == IntPtr.Zero && IsHostProcess((int)ProcessOf(window));
    }

    private static string ProcessName(int processId)
    {
        try
        {
            using (Process process = Process.GetProcessById(processId)) return process.ProcessName;
        }
        catch (ArgumentException) { return ""; }
        catch (InvalidOperationException) { return ""; }
        catch (System.ComponentModel.Win32Exception) { return ""; }
    }

    private static bool IsHostProcess(int processId)
    {
        return String.Equals(ProcessName(processId), "Antigravity", StringComparison.OrdinalIgnoreCase);
    }

    private static IntPtr OwnerRoot(IntPtr window)
    {
        for (int depth = 0; window != IntPtr.Zero && depth < 16; depth++)
        {
            IntPtr parent = GetWindow(window, OwnerWindow);
            if (parent == IntPtr.Zero || parent == window) break;
            window = parent;
        }
        return window;
    }

    private static bool HasApplicationStyles(int style, int extendedStyle)
    {
        const int caption = 0x00C00000;
        const int resizeFrame = 0x00040000;
        const int appWindow = 0x00040000;
        const int toolWindow = 0x00000080;
        const int noActivate = 0x08000000;
        if ((extendedStyle & (toolWindow | noActivate)) != 0) return false;
        return (extendedStyle & appWindow) != 0 || (style & caption) == caption || (style & resizeFrame) != 0;
    }

    private static bool IsApplicationWindow(IntPtr window)
    {
        if (window == GetShellWindow()) return false;
        int extendedStyle = GetWindowLong(window, ExtendedStyle);
        if ((extendedStyle & (0x08000000 | 0x00000080)) != 0) return false;
        if (HasApplicationStyles(GetWindowLong(window, Style), extendedStyle)) return true;

        // Fullscreen applications may omit normal frame and taskbar styles.
        Rect bounds;
        IntPtr monitor = MonitorFromWindow(window, 2);
        MonitorInfo info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
        if (monitor == IntPtr.Zero || !GetWindowRect(window, out bounds) || !GetMonitorInfo(monitor, ref info)) return false;
        Rect area = info.Monitor;
        return bounds.Left <= area.Left + 2 && bounds.Top <= area.Top + 2 &&
            bounds.Right >= area.Right - 2 && bounds.Bottom >= area.Bottom - 2;
    }

    private static bool IsCloaked(IntPtr window)
    {
        int cloaked;
        return DwmWindowFlag(window, Cloaked, out cloaked, sizeof(int)) == 0 && cloaked != 0;
    }

    private static IntPtr FrontApplication()
    {
        // Taskbar and utility windows can take focus without replacing the top application.
        int visited = 0;
        for (IntPtr candidate = GetTopWindow(IntPtr.Zero); candidate != IntPtr.Zero && visited++ < 1024;
             candidate = GetWindow(candidate, NextWindow))
        {
            if (!IsWindowVisible(candidate) || IsIconic(candidate) || GetWindow(candidate, OwnerWindow) != IntPtr.Zero) continue;
            if (IsApplicationWindow(candidate) &&
                !IsCloaked(candidate)) return candidate;
        }
        return IntPtr.Zero;
    }

    private static IntPtr FindHost()
    {
        IntPtr found = IntPtr.Zero;
        long largest = -1;
        EnumWindows(delegate(IntPtr window, IntPtr parameter)
        {
            if (!IsHost(window) || GetWindowText(window, new StringBuilder(8), 8) == 0) return true;
            Rect rect;
            long area = GetWindowRect(window, out rect) && !IsIconic(window) ?
                (long)(rect.Right - rect.Left) * (rect.Bottom - rect.Top) : 0;
            if (area > largest) { found = window; largest = area; }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    private static void OnWinEvent(IntPtr hook, uint eventId, IntPtr window, int obj, int child, uint thread, uint time)
    {
        IntPtr root = window == IntPtr.Zero ? IntPtr.Zero : GetAncestor(window, RootAncestor);
        if (eventId == ForegroundEvent || eventId == ReorderEvent || (host != IntPtr.Zero && (window == host || root == host)))
        {
            dirty = true;
            if (eventId == ForegroundEvent || (eventId >= FocusEvent && eventId <= SelectionEnd) || eventId == NameEvent)
                UiWake.Set();
        }
    }

    private static void ReadCommands()
    {
        try
        {
            string line;
            while ((line = Console.ReadLine()) != null)
            {
                string[] fields = line.Split(' ');
                long target, owner;
                if (fields.Length != 3 || fields[0] != "owner" ||
                    !Int64.TryParse(fields[1], NumberStyles.None, CultureInfo.InvariantCulture, out target) ||
                    !Int64.TryParse(fields[2], NumberStyles.None, CultureInfo.InvariantCulture, out owner)) continue;
                if (IntPtr.Size == 4 && (target > UInt32.MaxValue || owner > UInt32.MaxValue)) continue;
                lock (Shared)
                {
                    widget = new IntPtr(unchecked((long)(IntPtr.Size == 4 ? (int)target : target)));
                    requestedOwner = new IntPtr(unchecked((long)(IntPtr.Size == 4 ? (int)owner : owner)));
                    ownerPending = true;
                }
            }
        }
        catch (System.IO.IOException) { }
        stopping = true;
    }

    private static void ApplyOwnership()
    {
        lock (Shared)
        {
            if (!ownerPending) return;
            ownerPending = false;
            if (widget == IntPtr.Zero || ProcessOf(widget) != widgetPid) { ownerOk = false; return; }
            if (requestedOwner != IntPtr.Zero && !IsHost(requestedOwner)) { ownerOk = false; return; }
            if (widget == appliedWidget && requestedOwner == appliedOwner && ownerOk) return;
            ownerOk = SetOwner(widget, requestedOwner);
            if (ownerOk) { appliedWidget = widget; appliedOwner = requestedOwner; }
        }
    }

    [DllImport("kernel32.dll")] private static extern void SetLastError(uint error);

    private static bool SetOwner(IntPtr window, IntPtr owner)
    {
        SetLastError(0);
        IntPtr previous = IntPtr.Size == 8 ? SetWindowLong64(window, WindowOwner, owner) : SetWindowLong32(window, WindowOwner, owner);
        return previous != IntPtr.Zero || Marshal.GetLastWin32Error() == 0;
    }

    private static void AddHint(List<Hint> result, string name, string kind)
    {
        if (String.IsNullOrWhiteSpace(name)) return;
        name = name.Trim();
        if (name.Length > 240) return;
        if (!result.Exists(delegate(Hint item) { return item.kind == kind && item.text == name; }))
            result.Add(new Hint { text = name, kind = kind });
    }

    private static bool OverBudget(long started)
    {
        return Clock.ElapsedMilliseconds - started >= 350;
    }

    // Read only the route of the host's visible local document. A navigation button
    // named "New Conversation" also exists inside ordinary conversations.
    private static string ReadConversationPage(AutomationElement document)
    {
        Uri url;
        if (document.Current.IsOffscreen ||
            !Uri.TryCreate(document.GetCurrentPropertyValue(ValuePattern.ValueProperty) as string, UriKind.Absolute, out url) ||
            url.Scheme != "https" || !url.IsLoopback) return null;
        string route = url.AbsolutePath.TrimEnd('/');
        Guid id;
        if (route.StartsWith("/c/", StringComparison.OrdinalIgnoreCase) && Guid.TryParseExact(route.Substring(3), "D", out id))
            return id.ToString("D");
        if (route.Length == 0 && url.Fragment.Length == 0)
        {
            var composer = document.FindFirst(TreeScope.Descendants, new AndCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ComboBox),
                new PropertyCondition(AutomationElement.NameProperty, "Message input"),
                new PropertyCondition(AutomationElement.IsOffscreenProperty, false)));
            if (composer != null) return "new";
        }
        return "";
    }

    private static Hint[] CollectHints(IntPtr window, bool foreground, long started, out string page)
    {
        page = null;
        List<Hint> result = new List<Hint>();
        AutomationElement root = AutomationElement.FromHandle(window);
        int processId = (int)ProcessOf(window);
        TreeWalker walker = TreeWalker.ControlViewWalker;
        if (foreground)
        {
            AutomationElement focused = AutomationElement.FocusedElement;
            if (focused != null && (focused.Current.ProcessId == processId || IsHostProcess(focused.Current.ProcessId)))
            {
                for (int level = 0; level <= 4 && focused != null && !OverBudget(started) && !root.Equals(focused); level++)
                {
                    AddHint(result, focused.Current.Name, level == 0 ? "focus" : "ancestor");
                    focused = walker.GetParent(focused);
                }
            }
        }
        Rect rect;
        if (!GetWindowRect(window, out rect)) return result.ToArray();
        int top = rect.Top;

        CacheRequest cache = new CacheRequest();
        cache.Add(AutomationElement.NameProperty);
        cache.Add(AutomationElement.ProcessIdProperty);
        cache.Add(AutomationElement.BoundingRectangleProperty);
        cache.Add(AutomationElement.ControlTypeProperty);
        cache.Add(SelectionItemPattern.IsSelectedProperty);
        Queue<AutomationElement> queue = new Queue<AutomationElement>();
        queue.Enqueue(root.GetUpdatedCache(cache));
        int visited = 0;
        while (queue.Count > 0 && visited++ < 175 && result.Count < 32 && !OverBudget(started))
        {
            AutomationElement item = queue.Dequeue();
            try
            {
                AutomationElement.AutomationElementInformation info = item.Cached;
                if (info.ProcessId != processId && !IsHostProcess(info.ProcessId)) continue;
                System.Windows.Rect bounds = info.BoundingRectangle;
                if (!bounds.IsEmpty && bounds.Bottom < top) continue;
                ControlType type = info.ControlType;
                if (type == ControlType.Document && page == null) page = ReadConversationPage(item);
                object selected = item.GetCachedPropertyValue(SelectionItemPattern.IsSelectedProperty, true);
                if (selected is bool && (bool)selected) AddHint(result, info.Name, "selected");
                if (!bounds.IsEmpty && bounds.Top >= top - 2 && bounds.Top <= top + 110 &&
                    bounds.Height >= 5 && bounds.Height <= 72 &&
                    (type == ControlType.Text || type == ControlType.Button || type == ControlType.TabItem ||
                     type == ControlType.TitleBar || type == ControlType.Header || type == ControlType.HeaderItem))
                    AddHint(result, info.Name, "header");

                if (type == ControlType.Edit || type == ControlType.Menu) continue;
                AutomationElement child = walker.GetFirstChild(item, cache);
                int siblings = 0;
                while (child != null && siblings++ < 24 && queue.Count < 110 && !OverBudget(started))
                {
                    queue.Enqueue(child);
                    child = walker.GetNextSibling(child, cache);
                }
            }
            catch (ElementNotAvailableException) { }
        }
        return result.ToArray();
    }

    private static void Probe()
    {
        bool focusRegistrationAttempted = false;
        while (!stopping)
        {
            UiWake.WaitOne(1500);
            IntPtr target;
            bool active;
            long started;
            lock (Shared)
            {
                target = requestedHost;
                active = requestedActive;
                if (target == IntPtr.Zero) continue;
                started = probeStarted = Clock.ElapsedMilliseconds;
            }
            Hint[] next = new Hint[0];
            string page = null;
            string status = "ready";
            try
            {
                if (!focusRegistrationAttempted)
                {
                    focusRegistrationAttempted = true;
                    try { Automation.AddAutomationFocusChangedEventHandler(FocusCallback); }
                    catch (InvalidOperationException) { }
                    catch (COMException) { }
                    // UIA provider initialization happens once. Give the first collection its own time budget.
                    lock (Shared) started = probeStarted = Clock.ElapsedMilliseconds;
                }
                next = CollectHints(target, active, started, out page);
            }
            catch (Exception error)
            {
                if (error is OutOfMemoryException || error is StackOverflowException) throw;
                status = "unavailable";
            }
            lock (Shared)
            {
                if (target == requestedHost)
                {
                    if (page != null || hintHost != target)
                    {
                        conversationPage = page;
                        pageSampleTime = Clock.ElapsedMilliseconds;
                    }
                    hintHost = target;
                    hints = next;
                    probeStatus = status;
                }
                probeStarted = -1;
            }
        }
    }

    private static void Emit()
    {
        IntPtr foreground = GetForegroundWindow();
        IntPtr active = GetAncestor(foreground, RootAncestor);
        if (active == IntPtr.Zero) active = foreground;
        IntPtr owner = OwnerRoot(active);
        IntPtr activeHost = IsHost(active) ? active : IsHost(owner) ? owner : IntPtr.Zero;
        if (activeHost != IntPtr.Zero) host = activeHost;
        else if (!IsHost(host)) host = FindHost();

        Rect bounds = new Rect();
        bool minimized = host != IntPtr.Zero && IsIconic(host);
        bool usable = host != IntPtr.Zero && !minimized && !IsCloaked(host) &&
            (DwmGetWindowAttribute(host, ExtendedFrameBounds, out bounds, Marshal.SizeOf(typeof(Rect))) == 0 ||
             GetWindowRect(host, out bounds)) && bounds.Right > bounds.Left && bounds.Bottom > bounds.Top;
        StringBuilder caption = new StringBuilder(241);
        if (host != IntPtr.Zero) GetWindowText(host, caption, caption.Capacity);

        Hint[] visibleHints;
        string page;
        string uia;
        bool hostForeground = activeHost != IntPtr.Zero;
        bool foregroundSwitch = !hostForeground && owner != IntPtr.Zero &&
            IsApplicationWindow(owner);
        IntPtr frontApplication = IntPtr.Zero;
        if (usable && !hostForeground)
            frontApplication = foregroundSwitch ? owner : FrontApplication();
        bool hostInContext = usable && (hostForeground || frontApplication == host);
        // The settings window and its owned dialogs share the widget main process.
        bool settingsInContext = frontApplication != IntPtr.Zero && widgetPid != 0 && ProcessOf(frontApplication) == widgetPid;
        lock (Shared)
        {
            if (host != requestedHost || hostForeground != requestedActive)
            {
                requestedHost = host;
                requestedActive = hostForeground;
                UiWake.Set();
            }
            bool overdue = probeStarted >= 0 && Clock.ElapsedMilliseconds - probeStarted > 800;
            visibleHints = !overdue && hintHost == host ? hints : new Hint[0];
            page = host != IntPtr.Zero && hintHost == host ? conversationPage : null;
            // Once the document is known, a stalled probe must not indefinitely
            // advertise its last route or substitute another chat's log.
            if (!String.IsNullOrEmpty(page) && Clock.ElapsedMilliseconds - pageSampleTime > 4500) page = "pending";
            uia = host == IntPtr.Zero ? "waiting" : overdue ? "timeout" : hintHost == host ? probeStatus : "probing";
        }

        object rect = usable ? (object)new { x = bounds.Left, y = bounds.Top, width = bounds.Right - bounds.Left, height = bounds.Bottom - bounds.Top } : null;
        Console.WriteLine(Json.Serialize(new {
            type = "heartbeat", hwnd = host.ToInt64().ToString(CultureInfo.InvariantCulture),
            foreground = hostForeground, foregroundSwitch = foregroundSwitch, hostInContext = hostInContext,
            settingsInContext = settingsInContext,
            minimized = minimized, bounds = rect, title = caption.ToString(), uiHints = visibleHints, page = page,
            uia = uia, owner = appliedOwner.ToInt64().ToString(CultureInfo.InvariantCulture), ownerOk = ownerOk
        }));
    }

    private static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        if (Array.IndexOf(args, "--self-test") >= 0)
        {
            bool ok = !HasApplicationStyles(unchecked((int)0x96000000), 0x88) &&
                !HasApplicationStyles(0x14020000, 0x00200000) &&
                HasApplicationStyles(0x15C70000, 0x00200100) &&
                HasApplicationStyles(0x15070000, 0x00240100);
            Console.WriteLine(Json.Serialize(new { type = "self-test", ok = ok }));
            return ok ? 0 : 1;
        }

        bool observe = Array.IndexOf(args, "--observe") >= 0;
        UInt32.TryParse(Argument(args, "--widget-pid"), out widgetPid);
        try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); }
        catch (EntryPointNotFoundException) { SetProcessDPIAware(); }

        string marker = Argument(args, "--marker");
        using (Mutex lifetime = observe || String.IsNullOrEmpty(marker) ? null : new Mutex(false, marker))
        {
            Thread worker = new Thread(Probe) { IsBackground = true, Name = "Antigravity UI Automation" };
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();

            // Closing the parent's pipe also shuts down an orphaned tracker.
            new Thread(ReadCommands) { IsBackground = true }.Start();

            IntPtr[] hooks = {
                SetWinEventHook(ForegroundEvent, ForegroundEvent, IntPtr.Zero, HookCallback, 0, 0, SkipOwnProcess),
                SetWinEventHook(MoveSizeStart, MinimizeEnd, IntPtr.Zero, HookCallback, 0, 0, SkipOwnProcess),
                SetWinEventHook(ReorderEvent, SelectionEnd, IntPtr.Zero, HookCallback, 0, 0, SkipOwnProcess),
                SetWinEventHook(LocationEvent, NameEvent, IntPtr.Zero, HookCallback, 0, 0, SkipOwnProcess)
            };

            long emittedAt = -1000;
            try
            {
                while (!stopping)
                {
                    Message message;
                    while (PeekMessage(out message, IntPtr.Zero, 0, 0, 1)) DispatchMessage(ref message);
                    if (!observe) ApplyOwnership();
                    long elapsed = Clock.ElapsedMilliseconds - emittedAt;
                    if (elapsed >= 750 || (dirty && elapsed >= 40))
                    {
                        dirty = false;
                        emittedAt = Clock.ElapsedMilliseconds;
                        Emit();
                    }
                    Thread.Sleep(35);
                }
            }
            catch (System.IO.IOException) { }
            finally
            {
                foreach (IntPtr hook in hooks) if (hook != IntPtr.Zero) UnhookWinEvent(hook);
                if (!observe && appliedWidget != IntPtr.Zero && ProcessOf(appliedWidget) == widgetPid)
                    SetOwner(appliedWidget, IntPtr.Zero);
            }
        }
        return 0;
    }
}
