using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;

internal static class HostLinkWatcher
{
    private const string StopName = @"Local\AntigravityContextWidgetLink.Stop";
    private const string WatchName = @"Local\AntigravityContextWidgetLink.Watcher";

    private static string ReadArgument(string[] args, string name)
    {
        string prefix = name + "=";
        string argument = Array.Find(args, delegate(string value) { return value.StartsWith(prefix, StringComparison.Ordinal); });
        return argument == null ? null : argument.Substring(prefix.Length);
    }

    private static string Quote(string value)
    {
        StringBuilder result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char character in value)
        {
            if (character == '\\') { slashes++; continue; }
            result.Append('\\', character == '"' ? slashes * 2 + 1 : slashes);
            result.Append(character);
            slashes = 0;
        }
        result.Append('\\', slashes * 2).Append('"');
        return result.ToString();
    }

    private static bool IsRunningInSession(string processName, int session)
    {
        Process[] instances = Process.GetProcessesByName(processName);
        try
        {
            foreach (Process process in instances)
            {
                try { if (process.SessionId == session) return true; }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception) { }
            }
            return false;
        }
        finally
        {
            foreach (Process process in instances) process.Dispose();
        }
    }

    private static bool WidgetIsRunning(string marker)
    {
        Mutex mutex;
        if (!Mutex.TryOpenExisting(marker, out mutex)) return false;
        mutex.Dispose();
        return true;
    }

    private static int Main(string[] args)
    {
        if (Array.IndexOf(args, "--self-test") >= 0)
        {
            // This helper has no main window and must still be discoverable.
            using (Process self = Process.GetCurrentProcess())
                if (!IsRunningInSession(self.ProcessName, self.SessionId)) return 1;
            Console.WriteLine("{\"type\":\"self-test\",\"ok\":true}");
            return 0;
        }
        if (Array.IndexOf(args, "--stop") >= 0)
        {
            EventWaitHandle signal;
            if (EventWaitHandle.TryOpenExisting(StopName, out signal))
            {
                using (signal) signal.Set();
                Mutex watcher;
                if (Mutex.TryOpenExisting(WatchName, out watcher))
                {
                    using (watcher)
                    {
                        try { if (watcher.WaitOne(5000)) watcher.ReleaseMutex(); }
                        catch (AbandonedMutexException) { watcher.ReleaseMutex(); }
                    }
                }
            }
            return 0;
        }

        string config = ReadArgument(args, "--config");
        if (String.IsNullOrEmpty(config) || !Path.IsPathRooted(config)) return 2;
        string[] lines;
        try { lines = File.ReadAllLines(config, Encoding.UTF8); }
        catch (IOException) { return 2; }
        catch (UnauthorizedAccessException) { return 2; }
        if (lines.Length != 4) return 2;
        string executable = lines[0];
        string project = lines[1];
        string data = lines[2];
        string marker = lines[3];
        if (String.IsNullOrEmpty(executable) || !Path.IsPathRooted(executable) || !File.Exists(executable) ||
            String.IsNullOrEmpty(data) || !Path.IsPathRooted(data) || String.IsNullOrEmpty(marker) ||
            (!String.IsNullOrEmpty(project) && (!Path.IsPathRooted(project) || !Directory.Exists(project)))) return 2;

        bool created;
        using (Mutex singleton = new Mutex(true, WatchName, out created))
        {
            if (!created) return 0;
            using (EventWaitHandle stop = new EventWaitHandle(false, EventResetMode.ManualReset, StopName))
            {
                int session;
                using (Process watcher = Process.GetCurrentProcess()) session = watcher.SessionId;
                bool handled = false;
                do
                {
                    if (!IsRunningInSession("Antigravity", session))
                    {
                        handled = false;
                        continue;
                    }
                    if (handled) continue;
                    try
                    {
                        if (!WidgetIsRunning(marker))
                        {
                            ProcessStartInfo start = new ProcessStartInfo(executable);
                            start.UseShellExecute = false;
                            start.CreateNoWindow = true;
                            start.WorkingDirectory = String.IsNullOrEmpty(project) ? Path.GetDirectoryName(executable) : project;
                            start.Arguments = (String.IsNullOrEmpty(project) ? "" : Quote(project) + " ") +
                                Quote("--data-dir=" + data) + " --host-link";
                            start.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
                            using (Process widget = Process.Start(start)) { }
                        }
                        handled = true;
                    }
                    catch (System.ComponentModel.Win32Exception) { /* Retry on the next poll. */ }
                } while (!stop.WaitOne(2000) && File.Exists(config));
            }
            singleton.ReleaseMutex();
        }
        return 0;
    }
}
