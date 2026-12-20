using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Management;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace GGGatewayLauncher
{
    static class Program
    {
#if TACO_POT
        private const int UiPort = 18099;
        private const string MutexName = "TacoPotSingleInstanceMutex";
        private const string ActivateEventName = "TacoPotActivateEvent";
        private const string AppTitle = "塔可小锅饭";
        private const string IconFileName = "taco-icon.ico";
        private const string LogoPngFileName = "taco-icon-192.png";
        private const string EditionName = "TACO_POT";
#else
        private const int UiPort = 18089;
        private const string MutexName = "GGGatewayLiteSingleInstanceMutex";
        private const string ActivateEventName = "GGGatewayLiteActivateEvent";
        private const string AppTitle = "GG Gateway";
        private const string IconFileName = "icon.ico";
        private const string LogoPngFileName = "app-icon-192.png";
        private const string EditionName = "PERSONAL";
#endif

        private const int SW_SHOW = 5;
        private const int SW_RESTORE = 9;
        private const uint WM_CLOSE = 0x0010;
        private const uint WM_SETICON = 0x0080;
        private const int ICON_SMALL = 0;
        private const int ICON_BIG = 1;
        private const uint IMAGE_ICON = 1;
        private const uint LR_LOADFROMFILE = 0x0010;

        private static readonly object _uiLock = new object();
        private static readonly object _backendLock = new object();
        private static Process _nodeProc;
        private static Process _uiProc;
        private static uint _trackedUiPid = 0;
        private static volatile bool _uiWindowObserved = false;
        private static Control _uiInvoker;
        private static NotifyIcon _tray;
        private static string _baseDir;
        private static string _uiProfileDir;
        private static IntPtr _hIconSmall = IntPtr.Zero;
        private static IntPtr _hIconBig = IntPtr.Zero;
        private static DateTime _lastLaunchUtc = DateTime.MinValue;
        private static volatile bool _exiting = false;
        private static EventWaitHandle _activateEvent;

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool BringWindowToTop(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowTextLength(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll")]
        private static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr LoadImage(IntPtr hInst, string lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);

        [STAThread]
        static void Main()
        {
            bool createdNew;
            using (var mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    SignalExistingInstance();
                    return;
                }

                EnablePerMonitorDpi();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                _baseDir = AppDomain.CurrentDomain.BaseDirectory;
                _uiProfileDir = Path.GetFullPath(Path.Combine(_baseDir, "data", "ui-profile"));

                if (!StartBackend())
                {
                    MessageBox.Show(
                        "未能启动 " + AppTitle + " 后端服务，请确认程序目录中的 runtime 组件完整，或本机已安装 Node.js 22+。",
                        AppTitle,
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return;
                }

                _uiInvoker = new Control();
                GC.KeepAlive(_uiInvoker.Handle);

                StartBackendWatchdog();
                StartActivationListener();
                SetupTray();
                OpenOrFocusUiWindow();
                StartUiWindowMonitor();
                Application.Run();
                ShutdownAll();
            }
        }

        static void SignalExistingInstance()
        {
            try
            {
                using (var ev = EventWaitHandle.OpenExisting(ActivateEventName))
                {
                    ev.Set();
                }
            }
            catch { }
        }

        static void StartActivationListener()
        {
            try
            {
                _activateEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ActivateEventName);
                var t = new Thread(() =>
                {
                    while (!_exiting)
                    {
                        try
                        {
                            if (_activateEvent.WaitOne(500) && !_exiting)
                            {
                                OpenOrFocusUiWindow();
                            }
                        }
                        catch
                        {
                            break;
                        }
                    }
                })
                {
                    IsBackground = true
                };
                t.Start();
            }
            catch { }
        }

        static void StartBackendWatchdog()
        {
            var recentRestarts = new Queue<DateTime>();
            var t = new Thread(() =>
            {
                while (!_exiting)
                {
                    try
                    {
                        Thread.Sleep(1000);
                        if (_exiting) return;

                        bool dead = false;
                        lock (_backendLock)
                        {
                            if (_nodeProc == null || _nodeProc.HasExited)
                            {
                                dead = true;
                            }
                        }

                        if (!dead || _exiting) continue;

                        DateTime now = DateTime.UtcNow;
                        while (recentRestarts.Count > 0 && (now - recentRestarts.Peek()).TotalSeconds > 60)
                        {
                            recentRestarts.Dequeue();
                        }
                        if (recentRestarts.Count >= 5)
                        {
                            Thread.Sleep(5000);
                            continue;
                        }
                        recentRestarts.Enqueue(now);

                        Thread.Sleep(600);
                        if (_exiting) return;

                        lock (_backendLock)
                        {
                            if (!_exiting && (_nodeProc == null || _nodeProc.HasExited))
                            {
                                StartBackend();
                            }
                        }
                    }
                    catch
                    {
                        Thread.Sleep(2000);
                    }
                }
            })
            {
                IsBackground = true
            };
            t.Start();
        }

        static bool StartBackend()
        {
            string entry = Path.Combine(_baseDir, "app", "lite", "server.js");
            if (!File.Exists(entry)) return false;

            string nodeExe = FindNode();
            if (string.IsNullOrEmpty(nodeExe)) return false;

            // Clean up any orphaned server.js left over from an abnormal previous termination
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + UiPort + "/api/shutdown");
                req.Proxy = null;
                req.Method = "POST";
                req.Timeout = 300;
                req.ContentLength = 0;
                using (req.GetResponse()) { }
                Thread.Sleep(300);
            }
            catch { }

            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = "\"" + entry + "\"",
                WorkingDirectory = _baseDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            psi.EnvironmentVariables["GG_UI_PORT"] = UiPort.ToString();
            psi.EnvironmentVariables["GG_EDITION"] = EditionName;

            _nodeProc = Process.Start(psi);

            for (int i = 0; i < 50; i++)
            {
                if (_nodeProc == null || _nodeProc.HasExited) return false;
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + UiPort + "/api/getSnapshot");
                    req.Proxy = null;
                    req.Method = "POST";
                    req.Timeout = 400;
                    req.ContentLength = 0;
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    {
                        if (resp.StatusCode == HttpStatusCode.OK) return true;
                    }
                }
                catch { }
                Thread.Sleep(150);
            }
            return true;
        }

        static string FindNode()
        {
            string bundledExe = Path.Combine(_baseDir, "runtime", "node.exe");
            if (File.Exists(bundledExe)) return bundledExe;

            string bundledCab = Path.Combine(_baseDir, "runtime", "node.cab");
            if (File.Exists(bundledCab))
            {
                string extracted = EnsureCabRuntimeExtracted(bundledCab);
                if (!string.IsNullOrEmpty(extracted) && File.Exists(extracted))
                {
                    return extracted;
                }
            }

            string bundledGz = Path.Combine(_baseDir, "runtime", "node.gz");
            if (File.Exists(bundledGz))
            {
                string extracted = EnsureBundledRuntimeExtracted(bundledGz);
                if (!string.IsNullOrEmpty(extracted) && File.Exists(extracted))
                {
                    return extracted;
                }
            }

            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string dir in pathEnv.Split(';'))
            {
                try
                {
                    string candidate = Path.Combine(dir.Trim(), "node.exe");
                    if (File.Exists(candidate)) return candidate;
                }
                catch { }
            }
            return "node.exe";
        }

        static string[] RuntimeCacheCandidates()
        {
            var list = new List<string>();
            string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (!string.IsNullOrEmpty(localApp))
            {
                list.Add(Path.Combine(localApp, "GGGateway", "runtime"));
            }
            string tempDir = Path.GetTempPath();
            if (!string.IsNullOrEmpty(tempDir))
            {
                list.Add(Path.Combine(tempDir, "GGGateway-runtime"));
            }
            if (!string.IsNullOrEmpty(_baseDir))
            {
                list.Add(Path.Combine(_baseDir, "data", "runtime-cache"));
            }
            return list.ToArray();
        }

        // Node runtime shipped as an LZX cabinet (~25% smaller than gzip); extracted once with the
        // built-in Windows expand.exe into %LOCALAPPDATA%\GGGateway\runtime (with Temp/data fallback) and reused afterwards.
        static string EnsureCabRuntimeExtracted(string cabPath)
        {
            try
            {
                var cabInfo = new FileInfo(cabPath);
                if (!cabInfo.Exists || cabInfo.Length < 1024) return null;

                string fileName = "node-cab-" + cabInfo.Length + ".exe";
                string[] candidates = RuntimeCacheCandidates();

                // Fast path: check all candidate cache directories first so warm launches never re-run expand.exe
                foreach (string cacheRoot in candidates)
                {
                    try
                    {
                        string existingExe = Path.Combine(cacheRoot, fileName);
                        string existingOk = existingExe + ".ok";
                        if (File.Exists(existingExe) && File.Exists(existingOk) && new FileInfo(existingExe).Length > 1024 * 1024)
                        {
                            return existingExe;
                        }
                    }
                    catch { }
                }

                foreach (string cacheRoot in candidates)
                {
                    try
                    {
                        Directory.CreateDirectory(cacheRoot);
                    }
                    catch
                    {
                        continue;
                    }

                    string targetExe = Path.Combine(cacheRoot, fileName);
                    string okMarker = targetExe + ".ok";

                    // Clean up stale runtimes from older versions
                    try
                    {
                        foreach (var old in Directory.GetFiles(cacheRoot, "node-*.exe"))
                        {
                            if (!string.Equals(old, targetExe, StringComparison.OrdinalIgnoreCase))
                            {
                                try { File.Delete(old); File.Delete(old + ".ok"); } catch { }
                            }
                        }
                    }
                    catch { }

                    string tmpExe = targetExe + "." + Process.GetCurrentProcess().Id + ".tmp";
                    try
                    {
                        string expandExe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "expand.exe");
                        if (!File.Exists(expandExe)) expandExe = "expand.exe";
                        var psi = new ProcessStartInfo
                        {
                            FileName = expandExe,
                            Arguments = "\"" + cabPath + "\" \"" + tmpExe + "\"",
                            UseShellExecute = false,
                            CreateNoWindow = true,
                            WindowStyle = ProcessWindowStyle.Hidden
                        };
                        using (var p = Process.Start(psi))
                        {
                            if (!p.WaitForExit(120000)) { try { p.Kill(); } catch { } continue; }
                            if (p.ExitCode != 0) { try { if (File.Exists(tmpExe)) File.Delete(tmpExe); } catch { } continue; }
                        }
                        if (!File.Exists(tmpExe) || new FileInfo(tmpExe).Length < 1024 * 1024)
                        {
                            try { if (File.Exists(tmpExe)) File.Delete(tmpExe); } catch { }
                            continue;
                        }
                        try
                        {
                            if (File.Exists(targetExe)) File.Delete(targetExe);
                            File.Move(tmpExe, targetExe);
                        }
                        catch
                        {
                            try { if (File.Exists(tmpExe)) File.Delete(tmpExe); } catch { }
                        }
                        if (File.Exists(targetExe))
                        {
                            File.WriteAllText(okMarker, "ok");
                            return targetExe;
                        }
                    }
                    catch
                    {
                        try { if (File.Exists(tmpExe)) File.Delete(tmpExe); } catch { }
                    }
                }
                return null;
            }
            catch
            {
                return null;
            }
        }

        // Drop regenerable caches from the isolated UI window profile (only when no UI window is open).
        static void PruneUiProfile()
        {
            try
            {
                if (!Directory.Exists(_uiProfileDir)) return;
                var keepRoot = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
                {
                    "Default", "Local State", "First Run", "Last Version", "Last Browser", ".icon-v3"
                };
                foreach (var entry in Directory.GetFileSystemEntries(_uiProfileDir))
                {
                    string name = Path.GetFileName(entry);
                    if (keepRoot.Contains(name)) continue;
                    try
                    {
                        if (Directory.Exists(entry)) Directory.Delete(entry, true); else File.Delete(entry);
                    }
                    catch { }
                }
                string def = Path.Combine(_uiProfileDir, "Default");
                string[] drop = {
                    "Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache", "Service Worker",
                    "Extensions", "History", "History-journal", "Visited Links", "Top Sites", "Top Sites-journal",
                    "load_statistics.db", "load_statistics.db-wal", "load_statistics.db-shm", "EdgeCoupons",
                    "Shared Dictionary", "blob_storage", "shared_proto_db", "DualEngine", "SiteList.xml",
                    "Collections", "Nurturing", "Segmentation Platform", "EntityExtraction",
                    "settings_diagnostic.log", "settings_diagnostic.log.old"
                };
                foreach (var n in drop)
                {
                    string p = Path.Combine(def, n);
                    try
                    {
                        if (Directory.Exists(p)) Directory.Delete(p, true);
                        else if (File.Exists(p)) File.Delete(p);
                    }
                    catch { }
                }
            }
            catch { }
        }

        static string EnsureBundledRuntimeExtracted(string gzPath)
        {
            try
            {
                var gzInfo = new FileInfo(gzPath);
                if (!gzInfo.Exists || gzInfo.Length < 18) return null;

                long expectedLen = 0;
                using (var fs = new FileStream(gzPath, FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    fs.Seek(-4, SeekOrigin.End);
                    byte[] trailer = new byte[4];
                    if (fs.Read(trailer, 0, 4) == 4)
                    {
                        expectedLen = BitConverter.ToUInt32(trailer, 0);
                    }
                }

                string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string cacheRoot = !string.IsNullOrEmpty(localApp)
                    ? Path.Combine(localApp, "GGGateway", "runtime")
                    : Path.Combine(Path.GetTempPath(), "GGGateway-runtime");
                Directory.CreateDirectory(cacheRoot);

                string targetExe = Path.Combine(cacheRoot, "node-rt-" + gzInfo.Length + "-" + expectedLen + ".exe");
                if (File.Exists(targetExe))
                {
                    var cur = new FileInfo(targetExe);
                    if (expectedLen == 0 ? cur.Length > 1024 * 1024 : cur.Length == expectedLen)
                    {
                        return targetExe;
                    }
                }

                string tmpExe = targetExe + "." + Process.GetCurrentProcess().Id + ".tmp";
                try
                {
                    using (var inFs = new FileStream(gzPath, FileMode.Open, FileAccess.Read, FileShare.Read))
                    using (var gzStream = new GZipStream(inFs, CompressionMode.Decompress))
                    using (var outFs = new FileStream(tmpExe, FileMode.Create, FileAccess.Write, FileShare.None))
                    {
                        gzStream.CopyTo(outFs);
                    }

                    var tmpInfo = new FileInfo(tmpExe);
                    if (expectedLen > 0 && tmpInfo.Length != expectedLen)
                    {
                        try { File.Delete(tmpExe); } catch { }
                        return null;
                    }

                    try
                    {
                        if (File.Exists(targetExe)) File.Delete(targetExe);
                        File.Move(tmpExe, targetExe);
                    }
                    catch
                    {
                        // Another instance may have finished moving targetExe concurrently
                        try { if (File.Exists(tmpExe)) File.Delete(tmpExe); } catch { }
                    }

                    return File.Exists(targetExe) ? targetExe : null;
                }
                catch
                {
                    try { if (File.Exists(tmpExe)) File.Delete(tmpExe); } catch { }
                    return null;
                }
            }
            catch
            {
                return null;
            }
        }

        static string FindEdgeOrChrome()
        {
            string[] candidates = new[]
            {
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\Edge\Application\msedge.exe"),
                @"C:\Program Files\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
            };
            foreach (var p in candidates)
            {
                if (File.Exists(p)) return p;
            }
            return null;
        }

        static HashSet<uint> GetUiProfilePids(bool includeWmiScan)
        {
            var pids = new HashSet<uint>();
            try
            {
                if (_uiProc != null && !_uiProc.HasExited)
                {
                    pids.Add((uint)_uiProc.Id);
                }
            }
            catch { }

            if (!includeWmiScan) return pids;

            try
            {
                string needle = _uiProfileDir.TrimEnd('\\');
                using (var searcher = new ManagementObjectSearcher(
                    "SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'msedge.exe' OR Name = 'chrome.exe'"))
                using (var results = searcher.Get())
                {
                    foreach (ManagementObject obj in results)
                    {
                        try
                        {
                            string cmd = obj["CommandLine"] as string;
                            if (!string.IsNullOrEmpty(cmd) &&
                                cmd.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                object pidObj = obj["ProcessId"];
                                if (pidObj != null) pids.Add(Convert.ToUInt32(pidObj));
                            }
                        }
                        catch { }
                    }
                }
            }
            catch { }
            return pids;
        }

        static List<IntPtr> FindUiWindows(HashSet<uint> pids)
        {
            var handles = new List<IntPtr>();
            if (pids == null || pids.Count == 0) return handles;

            EnumWindows((hWnd, lParam) =>
            {
                if (!IsWindowVisible(hWnd)) return true;

                uint pid;
                GetWindowThreadProcessId(hWnd, out pid);
                if (!pids.Contains(pid)) return true;

                var cls = new StringBuilder(64);
                GetClassName(hWnd, cls, cls.Capacity);
                string clsName = cls.ToString();
                if (!clsName.StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal)) return true;

                int len = GetWindowTextLength(hWnd);
                if (len <= 0) return true;

                handles.Add(hWnd);
                return true;
            }, IntPtr.Zero);

            return handles;
        }

        static void BringWindowToFront(IntPtr hWnd)
        {
            try
            {
                if (IsIconic(hWnd))
                {
                    ShowWindow(hWnd, SW_RESTORE);
                }
                else
                {
                    ShowWindow(hWnd, SW_SHOW);
                }

                IntPtr fg = GetForegroundWindow();
                uint fgPid;
                uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
                uint curThread = GetCurrentThreadId();
                uint targetPid;
                uint targetThread = GetWindowThreadProcessId(hWnd, out targetPid);

                bool attachedFg = false;
                bool attachedTarget = false;
                try
                {
                    if (fgThread != 0 && fgThread != curThread)
                        attachedFg = AttachThreadInput(curThread, fgThread, true);
                    if (targetThread != 0 && targetThread != curThread)
                        attachedTarget = AttachThreadInput(curThread, targetThread, true);

                    BringWindowToTop(hWnd);
                    SetForegroundWindow(hWnd);
                }
                finally
                {
                    if (attachedTarget) AttachThreadInput(curThread, targetThread, false);
                    if (attachedFg) AttachThreadInput(curThread, fgThread, false);
                }
            }
            catch { }
        }

        static void OpenOrFocusUiWindow()
        {
            lock (_uiLock)
            {
                if (_exiting) return;

                // Fast path: check currently tracked browser process first
                var fastPids = GetUiProfilePids(false);
                var existing = FindUiWindows(fastPids);
                if (existing.Count == 0)
                {
                    // Fallback: check any existing msedge/chrome window using our isolated ui-profile
                    var allPids = GetUiProfilePids(true);
                    existing = FindUiWindows(allPids);
                }

                if (existing.Count > 0)
                {
                    uint existingPid;
                    GetWindowThreadProcessId(existing[0], out existingPid);
                    if (existingPid > 0) _trackedUiPid = existingPid;
                    _uiWindowObserved = true;
                    ApplyWindowIcon(existing[0]);
                    BringWindowToFront(existing[0]);
                    return;
                }

                // Prevent duplicate launches when user clicks rapidly while Edge is still creating its window
                if ((DateTime.UtcNow - _lastLaunchUtc).TotalMilliseconds < 1800)
                {
                    return;
                }

                _lastLaunchUtc = DateTime.UtcNow;
                string url = "http://127.0.0.1:" + UiPort;
                string browser = FindEdgeOrChrome();
                if (!string.IsNullOrEmpty(browser))
                {
                    Directory.CreateDirectory(_uiProfileDir);
                    if (GetUiProfilePids(true).Count == 0) PruneUiProfile();
                    PurgeStaleFaviconCacheOnce();
                    _uiProc = Process.Start(new ProcessStartInfo
                    {
                        FileName = browser,
                        Arguments = "--app=" + url + " --window-size=1180,780 --user-data-dir=\"" + _uiProfileDir + "\" --no-first-run --no-default-browser-check --disable-background-mode --disable-component-update --disable-extensions --disable-sync --disable-background-networking --disable-default-apps --disable-breakpad --disk-cache-size=8388608 --disable-features=msEdgeShopping,EdgeWallet,msEntityExtraction,OptimizationHints,OptimizationGuideModelDownloading,Translate",
                        UseShellExecute = false
                    });
                    StartWindowIconEnforcer();
                }
                else
                {
                    Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
                }
            }
        }

        static bool ShouldMinimizeToTray()
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + UiPort + "/api/uiConfig");
                req.Proxy = null;
                req.Method = "POST";
                req.Timeout = 500;
                req.ContentLength = 0;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    string body = sr.ReadToEnd();
                    if (body.IndexOf("\"minimizeToTray\":false", StringComparison.OrdinalIgnoreCase) >= 0)
                        return false;
                    if (body.IndexOf("\"minimizeToTray\":true", StringComparison.OrdinalIgnoreCase) >= 0)
                        return true;
                }
            }
            catch { }

            try
            {
                string prefsPath = Path.Combine(_baseDir, "data", "preferences.json");
                if (File.Exists(prefsPath))
                {
                    string text = File.ReadAllText(prefsPath, Encoding.UTF8);
                    string compact = text.Replace(" ", "").Replace("\t", "").Replace("\r", "").Replace("\n", "");
                    if (compact.IndexOf("\"minimizeToTray\":false", StringComparison.OrdinalIgnoreCase) >= 0)
                        return false;
                }
            }
            catch { }

            return true;
        }

        static void RequestExitOnUiThread()
        {
            if (_exiting) return;
            _exiting = true;
            try
            {
                if (_uiInvoker != null && _uiInvoker.IsHandleCreated)
                {
                    _uiInvoker.BeginInvoke((MethodInvoker)(() =>
                    {
                        try
                        {
                            if (_tray != null)
                            {
                                _tray.Visible = false;
                                _tray.Dispose();
                                _tray = null;
                            }
                        }
                        catch { }
                        Application.Exit();
                    }));
                    return;
                }
            }
            catch { }
            Application.Exit();
        }

        static void StartUiWindowMonitor()
        {
            var t = new Thread(() =>
            {
                while (!_exiting)
                {
                    try
                    {
                        Thread.Sleep(350);
                        if (_exiting) return;

                        double msSinceLaunch = (DateTime.UtcNow - _lastLaunchUtc).TotalMilliseconds;
                        if (msSinceLaunch < 1500) continue;

                        var fastPids = GetUiProfilePids(false);
                        uint cachedPid = _trackedUiPid;
                        if (cachedPid > 0) fastPids.Add(cachedPid);

                        var wins = FindUiWindows(fastPids);
                        if (wins.Count > 0)
                        {
                            uint pid;
                            GetWindowThreadProcessId(wins[0], out pid);
                            if (pid > 0) _trackedUiPid = pid;
                            _uiWindowObserved = true;
                            continue;
                        }

                        if (!_uiWindowObserved)
                        {
                            // While Edge is still starting up (or handed off to another PID), probe via WMI briefly
                            if (msSinceLaunch <= 20000)
                            {
                                var allWins = FindUiWindows(GetUiProfilePids(true));
                                if (allWins.Count > 0)
                                {
                                    uint pid;
                                    GetWindowThreadProcessId(allWins[0], out pid);
                                    if (pid > 0) _trackedUiPid = pid;
                                    _uiWindowObserved = true;
                                }
                            }
                            continue;
                        }

                        // Window was previously observed and fast check found 0 -> double-check with WMI
                        var confirmWins = FindUiWindows(GetUiProfilePids(true));
                        if (confirmWins.Count > 0)
                        {
                            uint pid;
                            GetWindowThreadProcessId(confirmWins[0], out pid);
                            if (pid > 0) _trackedUiPid = pid;
                            continue;
                        }

                        // Confirmed: user closed the main UI window
                        _uiWindowObserved = false;
                        _trackedUiPid = 0;

                        if (!_exiting && !ShouldMinimizeToTray())
                        {
                            RequestExitOnUiThread();
                            return;
                        }
                    }
                    catch
                    {
                        Thread.Sleep(500);
                    }
                }
            })
            {
                IsBackground = true
            };
            t.Start();
        }

        static void PurgeStaleFaviconCacheOnce()
        {
            try
            {
                string stamp = Path.Combine(_uiProfileDir, ".icon-v3");
                if (File.Exists(stamp)) return;

                string defDir = Path.Combine(_uiProfileDir, "Default");
                if (Directory.Exists(defDir))
                {
                    string[] staleFiles = new[] { "Favicons", "Favicons-journal" };
                    foreach (var f in staleFiles)
                    {
                        string fp = Path.Combine(defDir, f);
                        try { if (File.Exists(fp)) File.Delete(fp); } catch { }
                    }
                    string webAppsDir = Path.Combine(defDir, "Web Applications");
                    try { if (Directory.Exists(webAppsDir)) Directory.Delete(webAppsDir, true); } catch { }
                }
                File.WriteAllText(stamp, "v3");
            }
            catch { }
        }

        static void EnsureNativeIconsLoaded()
        {
            if (_hIconBig != IntPtr.Zero && _hIconSmall != IntPtr.Zero) return;
            try
            {
                string icoPath = Path.Combine(_baseDir, "resources", IconFileName);
                if (!File.Exists(icoPath)) icoPath = Path.Combine(_baseDir, "resources", "icon.ico");
                if (File.Exists(icoPath))
                {
                    if (_hIconSmall == IntPtr.Zero)
                        _hIconSmall = LoadImage(IntPtr.Zero, icoPath, IMAGE_ICON, 32, 32, LR_LOADFROMFILE);
                    if (_hIconBig == IntPtr.Zero)
                        _hIconBig = LoadImage(IntPtr.Zero, icoPath, IMAGE_ICON, 256, 256, LR_LOADFROMFILE);
                    if (_hIconBig == IntPtr.Zero)
                        _hIconBig = LoadImage(IntPtr.Zero, icoPath, IMAGE_ICON, 48, 48, LR_LOADFROMFILE);
                }

                if (_hIconSmall == IntPtr.Zero || _hIconBig == IntPtr.Zero)
                {
                    string pngPath = Path.Combine(_baseDir, "resources", "AppIcon.png");
                    if (File.Exists(pngPath))
                    {
                        using (var bmp = new Bitmap(pngPath))
                        {
                            if (_hIconSmall == IntPtr.Zero)
                            {
                                using (var s = new Bitmap(bmp, new Size(32, 32))) _hIconSmall = s.GetHicon();
                            }
                            if (_hIconBig == IntPtr.Zero)
                            {
                                using (var b = new Bitmap(bmp, new Size(128, 128))) _hIconBig = b.GetHicon();
                            }
                        }
                    }
                }
            }
            catch { }
        }

        static void ApplyWindowIcon(IntPtr hWnd)
        {
            if (hWnd == IntPtr.Zero) return;
            try
            {
                EnsureNativeIconsLoaded();
                if (_hIconSmall != IntPtr.Zero)
                    SendMessage(hWnd, WM_SETICON, (IntPtr)ICON_SMALL, _hIconSmall);
                if (_hIconBig != IntPtr.Zero)
                    SendMessage(hWnd, WM_SETICON, (IntPtr)ICON_BIG, _hIconBig);
            }
            catch { }
        }

        static void StartWindowIconEnforcer()
        {
            var t = new Thread(() =>
            {
                int[] delays = new[] { 250, 400, 650, 1000, 1500 };
                foreach (int d in delays)
                {
                    if (_exiting) return;
                    Thread.Sleep(d);
                    if (_exiting) return;
                    try
                    {
                        var pids = GetUiProfilePids(false);
                        var wins = FindUiWindows(pids);
                        if (wins.Count == 0) wins = FindUiWindows(GetUiProfilePids(true));
                        foreach (var h in wins) ApplyWindowIcon(h);
                    }
                    catch { }
                }
            })
            {
                IsBackground = true
            };
            t.Start();
        }

        // ---------------- Tray popup (Obsidian Acrylic frosted glass + crisp native text) ----------------

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [StructLayout(LayoutKind.Sequential)]
        private struct DWM_MARGINS
        {
            public int Left, Right, Top, Bottom;
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref DWM_MARGINS margins);

        [StructLayout(LayoutKind.Sequential)]
        private struct AccentPolicy
        {
            public int AccentState;
            public int AccentFlags;
            public uint GradientColor;
            public int AnimationId;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WindowCompositionAttributeData
        {
            public int Attribute;
            public IntPtr Data;
            public int SizeOfData;
        }

        [DllImport("user32.dll")]
        private static extern int SetWindowCompositionAttribute(IntPtr hwnd, ref WindowCompositionAttributeData data);

        [DllImport("user32.dll")]
        private static extern IntPtr SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [StructLayout(LayoutKind.Sequential)]
        private struct BITMAPINFOHEADER
        {
            public uint biSize;
            public int biWidth;
            public int biHeight;
            public ushort biPlanes;
            public ushort biBitCount;
            public uint biCompression;
            public uint biSizeImage;
            public int biXPelsPerMeter;
            public int biYPelsPerMeter;
            public uint biClrUsed;
            public uint biClrImportant;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BITMAPINFO
        {
            public BITMAPINFOHEADER bmiHeader;
            public uint bmiColors;
        }

        [DllImport("gdi32.dll")]
        private static extern IntPtr CreateCompatibleDC(IntPtr hdc);

        [DllImport("gdi32.dll")]
        private static extern bool DeleteDC(IntPtr hdc);

        [DllImport("gdi32.dll")]
        private static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFO pbmi, uint iUsage, out IntPtr ppvBits, IntPtr hSection, uint dwOffset);

        [DllImport("gdi32.dll")]
        private static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);

        [DllImport("gdi32.dll")]
        private static extern bool DeleteObject(IntPtr hObject);

        [DllImport("gdi32.dll")]
        private static extern bool BitBlt(IntPtr hdcDest, int nXDest, int nYDest, int nWidth, int nHeight, IntPtr hdcSrc, int nXSrc, int nYSrc, uint dwRop);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        private const uint SRCCOPY = 0x00CC0020;

        private static readonly Color MenuText = Color.FromArgb(245, 247, 252);
        private static readonly Color MenuMuted = Color.FromArgb(168, 176, 192);
        private static readonly Color MenuDim = Color.FromArgb(96, 102, 116);
        private static readonly Color MenuDanger = Color.FromArgb(251, 113, 133);
        private static readonly Color MenuOk = Color.FromArgb(52, 211, 153);
        private static readonly Color MenuWarn = Color.FromArgb(251, 191, 36);

        private static float _uiDpi = 96f;
        private static float _uiScale = 1f;
        private static string _trayPhase = "UNKNOWN";
        private static string _trayBaseUrl = "http://127.0.0.1:18080";
        private static string _trayPublicUrl = "";
        private static string _trayStatusText = "正在获取状态…";
        private static Color _trayStatusColor = Color.FromArgb(168, 176, 192);
#if TACO_POT
        private static Color _trayAccent = Color.FromArgb(245, 158, 11);
#else
        private static Color _trayAccent = Color.FromArgb(96, 165, 250);
#endif
        private static Bitmap _trayLogo;
        private static TrayPopupForm _trayPopup;

        private static Font _fontItem;
        private static Font _fontItemBold;
        private static Font _fontTitle;
        private static Font _fontSmall;
        private static Font _fontMono;

        static int Px(float v) { return (int)Math.Round(v * _uiScale); }

        static void EnablePerMonitorDpi()
        {
            try
            {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
                if (SetProcessDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero) return;
            }
            catch { }
            try { SetProcessDPIAware(); } catch { }
        }

        static Color ParseHexColor(string hex, Color fallback)
        {
            try
            {
                if (!string.IsNullOrEmpty(hex) && hex.Length == 7 && hex[0] == '#')
                {
                    int r = Convert.ToInt32(hex.Substring(1, 2), 16);
                    int g = Convert.ToInt32(hex.Substring(3, 2), 16);
                    int b = Convert.ToInt32(hex.Substring(5, 2), 16);
                    return Color.FromArgb(255, r, g, b);
                }
            }
            catch { }
            return fallback;
        }

        // Renders pixel-sharp Windows native hinted text (TextRenderer) cleanly into a 32-bit premultiplied ARGB bitmap.
        static void DrawCrispText(Bitmap dstBmp, string text, Font font, Rectangle rect, Color color, TextFormatFlags flags)
        {
            if (string.IsNullOrEmpty(text) || rect.Width <= 0 || rect.Height <= 0) return;
            int w = rect.Width;
            int h = rect.Height;
            using (var tmp = new Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
            {
                tmp.SetResolution(dstBmp.HorizontalResolution, dstBmp.VerticalResolution);
                using (var tg = Graphics.FromImage(tmp))
                {
                    tg.Clear(Color.Black);
                    TextRenderer.DrawText(tg, text, font, new Rectangle(0, 0, w, h), Color.White, Color.Black, flags);
                }
                var clip = Rectangle.Intersect(rect, new Rectangle(0, 0, dstBmp.Width, dstBmp.Height));
                if (clip.Width <= 0 || clip.Height <= 0) return;
                int offX = clip.X - rect.X;
                int offY = clip.Y - rect.Y;
                var srcData = tmp.LockBits(new Rectangle(offX, offY, clip.Width, clip.Height), System.Drawing.Imaging.ImageLockMode.ReadOnly, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
                var dstData = dstBmp.LockBits(clip, System.Drawing.Imaging.ImageLockMode.ReadWrite, System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
                try
                {
                    int sr = color.R, sg = color.G, sb = color.B, sa = color.A;
                    byte[] srcRow = new byte[clip.Width * 4];
                    byte[] dstRow = new byte[clip.Width * 4];
                    for (int y = 0; y < clip.Height; y++)
                    {
                        IntPtr sp = IntPtr.Add(srcData.Scan0, y * srcData.Stride);
                        IntPtr dp = IntPtr.Add(dstData.Scan0, y * dstData.Stride);
                        Marshal.Copy(sp, srcRow, 0, srcRow.Length);
                        Marshal.Copy(dp, dstRow, 0, dstRow.Length);
                        for (int x = 0; x < clip.Width; x++)
                        {
                            int idx = x * 4;
                            int cov = (srcRow[idx + 2] * 77 + srcRow[idx + 1] * 150 + srcRow[idx] * 29) >> 8;
                            if (cov == 0) continue;
                            int a = (cov * sa) / 255;
                            int invA = 255 - a;
                            dstRow[idx]     = (byte)Math.Min(255, (sb * a + dstRow[idx]     * invA + 127) / 255);
                            dstRow[idx + 1] = (byte)Math.Min(255, (sg * a + dstRow[idx + 1] * invA + 127) / 255);
                            dstRow[idx + 2] = (byte)Math.Min(255, (sr * a + dstRow[idx + 2] * invA + 127) / 255);
                            dstRow[idx + 3] = (byte)Math.Min(255, a + (dstRow[idx + 3] * invA + 127) / 255);
                        }
                        Marshal.Copy(dstRow, 0, dp, dstRow.Length);
                    }
                }
                finally
                {
                    tmp.UnlockBits(srcData);
                    dstBmp.UnlockBits(dstData);
                }
            }
        }

        // Crisp hand-crafted geometric vector icons centered inside rect
        static void DrawVectorIcon(Graphics g, string iconKind, RectangleF box, Color color)
        {
            float cx = (float)Math.Round(box.X + box.Width / 2f);
            float cy = (float)Math.Round(box.Y + box.Height / 2f);
            float s = 14f * _uiScale;
            float stroke = Math.Max(1.25f, 1.35f * _uiScale);

            using (var pen = new Pen(color, stroke))
            using (var brush = new SolidBrush(color))
            {
                pen.StartCap = System.Drawing.Drawing2D.LineCap.Round;
                pen.EndCap = System.Drawing.Drawing2D.LineCap.Round;
                pen.LineJoin = System.Drawing.Drawing2D.LineJoin.Round;

                switch (iconKind)
                {
                    case "window":
                    {
                        float x = cx - s * 0.50f, y = cy - s * 0.43f, w = s, h = s * 0.86f;
                        using (var p = RoundRectF(x, y, w, h, 2.4f * _uiScale)) g.DrawPath(pen, p);
                        g.DrawLine(pen, x + 0.8f * _uiScale, y + h * 0.35f, x + w - 0.8f * _uiScale, y + h * 0.35f);
                        break;
                    }
                    case "stop":
                    {
                        float r = s * 0.47f;
                        g.DrawEllipse(pen, cx - r, cy - r, r * 2f, r * 2f);
                        float sq = s * 0.36f;
                        using (var p = RoundRectF(cx - sq / 2f, cy - sq / 2f, sq, sq, 1.1f * _uiScale)) g.FillPath(brush, p);
                        break;
                    }
                    case "play":
                    {
                        float r = s * 0.47f;
                        g.DrawEllipse(pen, cx - r, cy - r, r * 2f, r * 2f);
                        float ox = cx - s * 0.12f;
                        var pts = new[]
                        {
                            new PointF(ox, cy - s * 0.23f),
                            new PointF(ox + s * 0.36f, cy),
                            new PointF(ox, cy + s * 0.23f)
                        };
                        g.FillPolygon(brush, pts);
                        break;
                    }
                    case "copy":
                    {
                        float w = s * 0.56f, h = s * 0.64f;
                        float bx = cx - s * 0.43f, by = cy - s * 0.43f;
                        float fx = cx - s * 0.13f, fy = cy - s * 0.21f;
                        float r = 1.8f * _uiScale;
                        using (var p = RoundRectF(fx, fy, w, h, r)) g.DrawPath(pen, p);
                        // Continuous single path for back sheet L-corner (zero joint gaps)
                        using (var back = new System.Drawing.Drawing2D.GraphicsPath())
                        {
                            back.AddLine(bx, by + h - r * 0.7f, bx, by + r);
                            back.AddArc(bx, by, r * 2f, r * 2f, 180f, 90f);
                            back.AddLine(bx + r, by, bx + w - r * 0.7f, by);
                            g.DrawPath(pen, back);
                        }
                        break;
                    }
                    case "folder":
                    {
                        float x = cx - s * 0.50f, y = cy - s * 0.39f, w = s, h = s * 0.78f;
                        float r = 1.8f * _uiScale;
                        float tabW = w * 0.38f, tabH = h * 0.23f;
                        using (var fp = new System.Drawing.Drawing2D.GraphicsPath())
                        {
                            fp.AddArc(x, y, r * 2f, r * 2f, 180f, 90f);
                            fp.AddLine(x + r, y, x + tabW, y);
                            fp.AddLine(x + tabW, y, x + tabW + tabH, y + tabH);
                            fp.AddLine(x + tabW + tabH, y + tabH, x + w - r, y + tabH);
                            fp.AddArc(x + w - r * 2f, y + tabH, r * 2f, r * 2f, 270f, 90f);
                            fp.AddLine(x + w, y + tabH + r, x + w, y + h - r);
                            fp.AddArc(x + w - r * 2f, y + h - r * 2f, r * 2f, r * 2f, 0f, 90f);
                            fp.AddLine(x + w - r, y + h, x + r, y + h);
                            fp.AddArc(x, y + h - r * 2f, r * 2f, r * 2f, 90f, 90f);
                            fp.CloseFigure();
                            g.DrawPath(pen, fp);
                        }
                        break;
                    }
                    case "power":
                    {
                        float r = s * 0.43f;
                        g.DrawArc(pen, cx - r, cy - r + 0.5f * _uiScale, r * 2f, r * 2f, -52f, 284f);
                        g.DrawLine(pen, cx, cy - r - 0.8f * _uiScale, cx, cy - 0.5f * _uiScale);
                        break;
                    }
                }
            }
        }

        private sealed class TrayRow
        {
            public string Kind = "item"; // header | sep | item
            public string Id = "";
            public string Text = "";
            public string IconKind = "";
            public Color IconColor = Color.Empty;
            public string Hint = "";
            public bool Enabled = true;
            public bool Bold = false;
            public bool Danger = false;
            public Action OnClick;
            public Rectangle Bounds;
        }

        private sealed class TrayPopupForm : Form
        {
            const TextFormatFlags LeftTextFlags =
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter |
                TextFormatFlags.SingleLine | TextFormatFlags.NoPadding | TextFormatFlags.EndEllipsis;
            const TextFormatFlags CenterTextFlags =
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter |
                TextFormatFlags.SingleLine | TextFormatFlags.NoPadding;

            private readonly List<TrayRow> _rows = new List<TrayRow>();
            private int _hoverIndex = -1;
            private bool _win11Rounded = false;
            private bool _glassApplied = false;

            public TrayPopupForm()
            {
                FormBorderStyle = FormBorderStyle.None;
                ShowInTaskbar = false;
                StartPosition = FormStartPosition.Manual;
                TopMost = true;
                KeyPreview = true;
                BackColor = Color.Black;
                SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.Opaque, true);
                BuildRows();
            }

            protected override CreateParams CreateParams
            {
                get
                {
                    var cp = base.CreateParams;
                    cp.ExStyle |= 0x00000080; // WS_EX_TOOLWINDOW
                    return cp;
                }
            }

            private void BuildRows()
            {
                _rows.Clear();
                _rows.Add(new TrayRow { Kind = "header", Id = "header", Text = AppTitle, OnClick = () => OpenOrFocusUiWindow() });
                _rows.Add(new TrayRow { Kind = "sep" });
                _rows.Add(new TrayRow { Kind = "item", Id = "show", Text = "显示主窗口", IconKind = "window", Bold = true, OnClick = () => OpenOrFocusUiWindow() });
                _rows.Add(new TrayRow
                {
                    Kind = "item",
                    Id = "toggle",
                    Text = "启动服务",
                    IconKind = "play",
                    IconColor = MenuOk,
                    OnClick = () =>
                    {
                        string action = (_trayPhase == "RUNNING" || _trayPhase == "STARTING") ? "stop" : "start";
                        ThreadPool.QueueUserWorkItem(_ =>
                        {
                            try
                            {
                                PostBackend(action, 60000);
                                ShowTrayTip(action == "start" ? "本地服务已启动" : "本地服务已停止");
                            }
                            catch (Exception ex)
                            {
                                ShowTrayTip("操作失败：" + ex.Message);
                            }
                        });
                    }
                });
                _rows.Add(new TrayRow
                {
                    Kind = "item",
                    Id = "copy",
                    Text = "复制 API 地址",
                    IconKind = "copy",
                    OnClick = () =>
                    {
                        try
                        {
                            string baseU = !string.IsNullOrEmpty(_trayPublicUrl) ? _trayPublicUrl : _trayBaseUrl;
                            string url = baseU.TrimEnd('/') + "/v1";
                            Clipboard.SetText(url);
                            ShowTrayTip("已复制：" + url);
                        }
                        catch { }
                    }
                });
                _rows.Add(new TrayRow
                {
                    Kind = "item",
                    Id = "folder",
                    Text = "打开数据目录",
                    IconKind = "folder",
                    OnClick = () =>
                    {
                        try
                        {
                            string dir = Path.Combine(_baseDir, "data");
                            Directory.CreateDirectory(dir);
                            Process.Start(new ProcessStartInfo { FileName = dir, UseShellExecute = true });
                        }
                        catch { }
                    }
                });
                _rows.Add(new TrayRow { Kind = "sep" });
                _rows.Add(new TrayRow
                {
                    Kind = "item",
                    Id = "exit",
                    Text = "退出 " + AppTitle,
                    IconKind = "power",
                    IconColor = MenuDanger,
                    Danger = true,
                    OnClick = () =>
                    {
                        _exiting = true;
                        try
                        {
                            if (_tray != null)
                            {
                                _tray.Visible = false;
                                _tray.Dispose();
                                _tray = null;
                            }
                        }
                        catch { }
                        Application.Exit();
                    }
                });

                int w = Px(264);
                int y = Px(10);
                foreach (var r in _rows)
                {
                    int h = r.Kind == "header" ? Px(60) : (r.Kind == "sep" ? Px(13) : Px(38));
                    r.Bounds = new Rectangle(0, y, w, h);
                    y += h;
                }
                y += Px(8);
                ClientSize = new Size(w, y);
            }

            public void SyncDynamicState()
            {
                string port = "";
                var pm = System.Text.RegularExpressions.Regex.Match(_trayBaseUrl, ":(\\d+)$");
                if (pm.Success) port = pm.Groups[1].Value;

                var showRow = _rows.Find(x => x.Id == "show");
                var toggleRow = _rows.Find(x => x.Id == "toggle");
                var copyRow = _rows.Find(x => x.Id == "copy");
                if (showRow != null) showRow.IconColor = Color.Empty;
                if (copyRow != null)
                {
                    if (!string.IsNullOrEmpty(_trayPublicUrl))
                    {
                        copyRow.Text = "复制公网 API 地址";
                        copyRow.Hint = "HTTPS";
                    }
                    else
                    {
                        copyRow.Text = "复制 API 地址";
                        copyRow.Hint = port.Length > 0 ? ":" + port : "";
                    }
                }

                switch (_trayPhase)
                {
                    case "RUNNING":
                        _trayStatusText = "运行中" + (port.Length > 0 ? " · 端口 " + port : "");
                        _trayStatusColor = MenuOk;
                        if (toggleRow != null) { toggleRow.Text = "停止服务"; toggleRow.IconKind = "stop"; toggleRow.IconColor = MenuDanger; toggleRow.Enabled = true; }
                        if (copyRow != null) copyRow.Enabled = true;
                        break;
                    case "STARTING":
                        _trayStatusText = "正在启动…";
                        _trayStatusColor = MenuWarn;
                        if (toggleRow != null) { toggleRow.Text = "停止启动"; toggleRow.IconKind = "stop"; toggleRow.IconColor = MenuDanger; toggleRow.Enabled = true; }
                        if (copyRow != null) copyRow.Enabled = true;
                        break;
                    case "STOPPED":
                        _trayStatusText = "服务已停止";
                        _trayStatusColor = MenuMuted;
                        if (toggleRow != null) { toggleRow.Text = "启动服务"; toggleRow.IconKind = "play"; toggleRow.IconColor = MenuOk; toggleRow.Enabled = true; }
                        if (copyRow != null) copyRow.Enabled = true;
                        break;
                    default:
                        _trayStatusText = "后台未响应";
                        _trayStatusColor = MenuDanger;
                        if (toggleRow != null) { toggleRow.Text = "启动服务"; toggleRow.IconKind = "play"; toggleRow.IconColor = MenuOk; toggleRow.Enabled = false; }
                        if (copyRow != null) copyRow.Enabled = false;
                        break;
                }
            }

            public void ApplyGlassEffect()
            {
                if (!IsHandleCreated) return;
                try
                {
                    var margins = new DWM_MARGINS { Left = -1, Right = -1, Top = -1, Bottom = -1 };
                    DwmExtendFrameIntoClientArea(Handle, ref margins);

                    int darkMode = 1;
                    DwmSetWindowAttribute(Handle, 20, ref darkMode, sizeof(int));

                    int round = 2; // DWMWCP_ROUND
                    _win11Rounded = DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int)) == 0;

                    if (_win11Rounded)
                    {
                        Color bc = BlendColor(Color.FromArgb(32, 35, 44), _trayAccent, 0.28f);
                        int borderRef = bc.R | (bc.G << 8) | (bc.B << 16);
                        DwmSetWindowAttribute(Handle, 34, ref borderRef, sizeof(int));
                    }

                    // Windows 11 22H2+ native Acrylic frosted glass
                    int backdrop = 3; // DWMSBT_TRANSIENTWINDOW (Acrylic)
                    bool win11Acrylic = DwmSetWindowAttribute(Handle, 38, ref backdrop, sizeof(int)) == 0;
                    if (!win11Acrylic)
                    {
                        // Windows 10 (1803+) / older Win11 deep obsidian Acrylic fallback
                        var accent = new AccentPolicy
                        {
                            AccentState = 4, // ACCENT_ENABLE_ACRYLICBLURBEHIND
                            AccentFlags = 2,
                            GradientColor = 0xE2050609, // AABBGGRR deep obsidian black tint
                            AnimationId = 0
                        };
                        int sz = Marshal.SizeOf(accent);
                        IntPtr ptr = Marshal.AllocHGlobal(sz);
                        try
                        {
                            Marshal.StructureToPtr(accent, ptr, false);
                            var data = new WindowCompositionAttributeData
                            {
                                Attribute = 19,
                                Data = ptr,
                                SizeOfData = sz
                            };
                            SetWindowCompositionAttribute(Handle, ref data);
                        }
                        finally
                        {
                            Marshal.FreeHGlobal(ptr);
                        }
                    }
                    _glassApplied = true;
                }
                catch
                {
                    _glassApplied = false;
                }
            }

            public void SetHoverForPreview(int idx)
            {
                _hoverIndex = idx;
                Invalidate();
            }

            public void PopupAt(Point anchor)
            {
                _hoverIndex = -1;
                SyncDynamicState();
                if (!IsHandleCreated) CreateHandle();
                ApplyGlassEffect();

                Rectangle wa = Screen.FromPoint(anchor).WorkingArea;
                int margin = Px(10);
                int x = anchor.X - Width / 2;
                int y = anchor.Y - Height - margin;
                if (x + Width > wa.Right - margin) x = wa.Right - Width - margin;
                if (x < wa.Left + margin) x = wa.Left + margin;
                if (y < wa.Top + margin) y = Math.Min(wa.Bottom - Height - margin, anchor.Y + margin);
                if (y + Height > wa.Bottom - margin) y = wa.Bottom - Height - margin;

                Location = new Point(x, y);
                Show();
                Activate();
                SetForegroundWindow(Handle);
                Invalidate();
            }

            protected override void OnHandleCreated(EventArgs e)
            {
                base.OnHandleCreated(e);
                ApplyGlassEffect();
            }

            protected override void OnDeactivate(EventArgs e)
            {
                base.OnDeactivate(e);
                Hide();
            }

            protected override void OnMouseMove(MouseEventArgs e)
            {
                base.OnMouseMove(e);
                int next = HitTest(e.Location);
                if (next != _hoverIndex)
                {
                    _hoverIndex = next;
                    Cursor = (next >= 0 && _rows[next].Enabled && _rows[next].Kind != "sep") ? Cursors.Hand : Cursors.Default;
                    Invalidate();
                }
            }

            protected override void OnMouseLeave(EventArgs e)
            {
                base.OnMouseLeave(e);
                if (_hoverIndex != -1)
                {
                    _hoverIndex = -1;
                    Cursor = Cursors.Default;
                    Invalidate();
                }
            }

            protected override void OnMouseUp(MouseEventArgs e)
            {
                base.OnMouseUp(e);
                if (e.Button != MouseButtons.Left) return;
                TriggerRow(HitTest(e.Location));
            }

            protected override void OnKeyDown(KeyEventArgs e)
            {
                base.OnKeyDown(e);
                if (e.KeyCode == Keys.Escape)
                {
                    Hide();
                    e.Handled = true;
                }
                else if (e.KeyCode == Keys.Down || e.KeyCode == Keys.Up)
                {
                    int dir = e.KeyCode == Keys.Down ? 1 : -1;
                    int cur = _hoverIndex;
                    for (int step = 0; step < _rows.Count; step++)
                    {
                        cur = (cur + dir + _rows.Count) % _rows.Count;
                        if (_rows[cur].Kind == "item" && _rows[cur].Enabled)
                        {
                            _hoverIndex = cur;
                            Invalidate();
                            break;
                        }
                    }
                    e.Handled = true;
                }
                else if (e.KeyCode == Keys.Enter && _hoverIndex >= 0)
                {
                    TriggerRow(_hoverIndex);
                    e.Handled = true;
                }
            }

            private int HitTest(Point pt)
            {
                for (int i = 0; i < _rows.Count; i++)
                {
                    if (_rows[i].Kind != "sep" && _rows[i].Bounds.Contains(pt)) return i;
                }
                return -1;
            }

            private void TriggerRow(int idx)
            {
                if (idx < 0 || idx >= _rows.Count) return;
                var row = _rows[idx];
                if (!row.Enabled || row.OnClick == null) return;
                Action cb = row.OnClick;
                Hide();
                cb();
            }

            public Bitmap RenderToBitmap()
            {
                int w = Math.Max(1, ClientSize.Width);
                int h = Math.Max(1, ClientSize.Height);
                var bmp = new Bitmap(w, h, System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
                bmp.SetResolution(_uiDpi, _uiDpi);

                // Pass 1: Draw all frosted-glass layers, cards, separators, glow, and crisp vector icons via GDI+
                using (var g = Graphics.FromImage(bmp))
                {
                    g.CompositingMode = System.Drawing.Drawing2D.CompositingMode.SourceCopy;
                    // Deep obsidian smoked glass: rich ink-black #040508 at ~89% opacity over live Windows Acrylic
                    int glassAlpha = _glassApplied ? 228 : 248;
                    using (var baseBrush = new SolidBrush(Color.FromArgb(glassAlpha, 4, 5, 8)))
                    {
                        g.FillRectangle(baseBrush, 0, 0, w, h);
                    }

                    g.CompositingMode = System.Drawing.Drawing2D.CompositingMode.SourceOver;
                    g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                    g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;

                    // Ultra-subtle top glass sheen fading out quickly so lower body remains velvety obsidian black
                    int sheenH = Math.Max(1, (int)(h * 0.42f));
                    using (var sheen = new System.Drawing.Drawing2D.LinearGradientBrush(
                        new Rectangle(0, 0, w, sheenH),
                        Color.FromArgb(11, 255, 255, 255),
                        Color.FromArgb(0, 0, 0, 0),
                        90f))
                    {
                        g.FillRectangle(sheen, 0, 0, w, sheenH);
                    }

                    // Delicate luminous accent hairline shimmer along the very top edge
                    using (var accentTop = new System.Drawing.Drawing2D.LinearGradientBrush(
                        new Rectangle(0, 0, w, 2),
                        Color.FromArgb(0, _trayAccent),
                        Color.FromArgb(175, _trayAccent),
                        0f))
                    {
                        var cb = new System.Drawing.Drawing2D.ColorBlend(3);
                        cb.Positions = new[] { 0f, 0.5f, 1f };
                        cb.Colors = new[] { Color.FromArgb(0, _trayAccent), Color.FromArgb(180, _trayAccent), Color.FromArgb(0, _trayAccent) };
                        accentTop.InterpolationColors = cb;
                        g.FillRectangle(accentTop, 0, 0, w, Math.Max(1, Px(1.5f)));
                    }

                    for (int i = 0; i < _rows.Count; i++)
                    {
                        var row = _rows[i];
                        var b = row.Bounds;
                        bool hovered = (i == _hoverIndex && row.Enabled);

                        if (row.Kind == "sep")
                        {
                            int y = b.Top + b.Height / 2;
                            int sepX = Px(14);
                            int sepW = Math.Max(4, w - sepX * 2);
                            using (var sepBrush = new System.Drawing.Drawing2D.LinearGradientBrush(
                                new Rectangle(sepX, y, sepW, 1),
                                Color.FromArgb(0, 255, 255, 255),
                                Color.FromArgb(0, 255, 255, 255),
                                0f))
                            {
                                var cb = new System.Drawing.Drawing2D.ColorBlend(3);
                                cb.Positions = new[] { 0f, 0.5f, 1f };
                                cb.Colors = new[]
                                {
                                    Color.FromArgb(0, 255, 255, 255),
                                    Color.FromArgb(30, 255, 255, 255),
                                    Color.FromArgb(0, 255, 255, 255)
                                };
                                sepBrush.InterpolationColors = cb;
                                g.FillRectangle(sepBrush, sepX, y, sepW, 1);
                            }
                            continue;
                        }

                        if (row.Kind == "header")
                        {
                            var cardRect = new Rectangle(Px(10), b.Top, w - Px(20), b.Height);
                            using (var cp = RoundRect(cardRect, Px(10)))
                            using (var cb = new System.Drawing.Drawing2D.LinearGradientBrush(
                                cardRect,
                                Color.FromArgb(hovered ? 26 : 16, 255, 255, 255),
                                Color.FromArgb(hovered ? 12 : 6, 255, 255, 255),
                                90f))
                            using (var rimBrush = new System.Drawing.Drawing2D.LinearGradientBrush(
                                cardRect,
                                Color.FromArgb(hovered ? 54 : 32, BlendColor(Color.White, _trayAccent, 0.22f)),
                                Color.FromArgb(hovered ? 24 : 12, 255, 255, 255),
                                90f))
                            using (var cpen = new Pen(rimBrush, 1f))
                            {
                                g.FillPath(cb, cp);
                                g.DrawPath(cpen, cp);
                            }

                            int logo = Px(34);
                            int lx = cardRect.Left + Px(12);
                            int ly = cardRect.Top + (cardRect.Height - logo) / 2;
                            if (_trayLogo != null)
                            {
                                var logoRect = new Rectangle(lx, ly, logo, logo);
                                var saved = g.Save();
                                using (var lp = RoundRect(logoRect, Px(8)))
                                {
                                    g.SetClip(lp);
                                    g.DrawImage(_trayLogo, logoRect);
                                }
                                g.Restore(saved);
                                using (var lp = RoundRectF(lx + 0.5f, ly + 0.5f, logo - 1f, logo - 1f, Px(8)))
                                using (var lpen = new Pen(Color.FromArgb(38, 255, 255, 255), 1f))
                                {
                                    g.DrawPath(lpen, lp);
                                }
                            }

                            int tx = lx + logo + Px(12);
                            int topH = Px(20);
                            int subH = Px(17);
                            int blockTop = cardRect.Top + (cardRect.Height - (topH + subH + Px(2))) / 2;
                            int sy = blockTop + topH + Px(2);

                            int dot = Px(7);
                            float dotY = sy + (subH - dot) / 2f - 0.8f * _uiScale;
                            using (var halo = new SolidBrush(Color.FromArgb(60, _trayStatusColor)))
                                g.FillEllipse(halo, tx - Px(2.5f), dotY - Px(2.5f), dot + Px(5), dot + Px(5));
                            using (var db = new SolidBrush(_trayStatusColor))
                                g.FillEllipse(db, tx, dotY, dot, dot);

                            // Subtle right chevron cue on hover
                            if (hovered)
                            {
                                float chx = cardRect.Right - Px(14);
                                float chy = cardRect.Top + cardRect.Height / 2f;
                                using (var cpen = new Pen(MenuMuted, Math.Max(1.3f, 1.4f * _uiScale)))
                                {
                                    cpen.StartCap = System.Drawing.Drawing2D.LineCap.Round;
                                    cpen.EndCap = System.Drawing.Drawing2D.LineCap.Round;
                                    g.DrawLine(cpen, chx - Px(3), chy - Px(4), chx + Px(1), chy);
                                    g.DrawLine(cpen, chx + Px(1), chy, chx - Px(3), chy + Px(4));
                                }
                            }
                            continue;
                        }

                        // Menu item hover surface: beveled crystal dark glass pill + inset luminous Fluent accent bar
                        if (hovered)
                        {
                            var pr = new Rectangle(Px(10), b.Top + Px(2), w - Px(20), b.Height - Px(4));
                            Color barColor = row.Danger ? MenuDanger : _trayAccent;
                            Color leftTint = row.Danger
                                ? Color.FromArgb(52, 244, 63, 94)
                                : Color.FromArgb(32, BlendColor(Color.White, _trayAccent, 0.36f));
                            Color rightTint = row.Danger
                                ? Color.FromArgb(24, 244, 63, 94)
                                : Color.FromArgb(15, 255, 255, 255);
                            Color rimTop = row.Danger
                                ? Color.FromArgb(95, 251, 113, 133)
                                : Color.FromArgb(46, BlendColor(Color.White, _trayAccent, 0.25f));
                            Color rimBot = row.Danger
                                ? Color.FromArgb(40, 251, 113, 133)
                                : Color.FromArgb(16, 255, 255, 255);

                            using (var path = RoundRect(pr, Px(8)))
                            using (var fb = new System.Drawing.Drawing2D.LinearGradientBrush(pr, leftTint, rightTint, 0f))
                            using (var rimBrush = new System.Drawing.Drawing2D.LinearGradientBrush(pr, rimTop, rimBot, 90f))
                            using (var sp = new Pen(rimBrush, 1f))
                            {
                                g.FillPath(fb, path);
                                g.DrawPath(sp, path);
                            }

                            // Inset luminous Fluent accent pill indicator (cleanly inside the rounded border)
                            int barW = Math.Max(2, Px(3));
                            int barH = Px(16);
                            int barX = pr.Left + Px(4);
                            int barY = pr.Top + (pr.Height - barH) / 2;
                            var glowRect = new Rectangle(barX - Px(2), barY - Px(2), barW + Px(4), barH + Px(4));
                            using (var gp = RoundRect(glowRect, Math.Max(2, Px(3))))
                            using (var gb = new SolidBrush(Color.FromArgb(42, barColor)))
                            {
                                g.FillPath(gb, gp);
                            }
                            var barRect = new Rectangle(barX, barY, barW, barH);
                            using (var bp = RoundRect(barRect, Math.Max(1, Px(1.5f))))
                            using (var bb = new SolidBrush(barColor))
                            {
                                g.FillPath(bb, bp);
                            }
                        }

                        Color iconColor = !row.Enabled
                            ? MenuDim
                            : (row.IconColor.IsEmpty ? (hovered ? _trayAccent : MenuMuted) : row.IconColor);

                        if (!string.IsNullOrEmpty(row.IconKind))
                        {
                            var iconBox = new RectangleF(Px(20), b.Top, Px(22), b.Height);
                            DrawVectorIcon(g, row.IconKind, iconBox, iconColor);
                        }

                        // Subtle glass port badge on "复制 API 地址"
                        if (!string.IsNullOrEmpty(row.Hint))
                        {
                            Size hintSz = TextRenderer.MeasureText(row.Hint, _fontMono, Size.Empty, CenterTextFlags);
                            int pillW = hintSz.Width + Px(14);
                            int pillH = Px(20);
                            int pillX = w - Px(18) - pillW;
                            int pillY = b.Top + (b.Height - pillH) / 2;
                            var pillRect = new Rectangle(pillX, pillY, pillW, pillH);
                            Color pillBg = hovered
                                ? Color.FromArgb(30, BlendColor(Color.White, _trayAccent, 0.30f))
                                : Color.FromArgb(14, 255, 255, 255);
                            Color pillRim = hovered
                                ? Color.FromArgb(72, BlendColor(Color.White, _trayAccent, 0.45f))
                                : Color.FromArgb(30, BlendColor(Color.White, _trayAccent, 0.30f));
                            using (var pp = RoundRect(pillRect, Px(6)))
                            using (var pb = new SolidBrush(pillBg))
                            using (var ppen = new Pen(pillRim, 1f))
                            {
                                g.FillPath(pb, pp);
                                g.DrawPath(ppen, pp);
                            }
                        }
                    }

                    if (!_win11Rounded)
                    {
                        using (var bp = new Pen(Color.FromArgb(48, 255, 255, 255)))
                            g.DrawRectangle(bp, 0, 0, w - 1, h - 1);
                    }
                }

                // Pass 2: Composite razor-sharp Windows native-hinted text into the 32-bit ARGB buffer
                for (int i = 0; i < _rows.Count; i++)
                {
                    var row = _rows[i];
                    var b = row.Bounds;
                    bool hovered = (i == _hoverIndex && row.Enabled);

                    if (row.Kind == "header")
                    {
                        var cardRect = new Rectangle(Px(10), b.Top, w - Px(20), b.Height);
                        int logo = Px(34);
                        int tx = cardRect.Left + Px(12) + logo + Px(12);
                        int topH = Px(20);
                        int subH = Px(17);
                        int blockTop = cardRect.Top + (cardRect.Height - (topH + subH + Px(2))) / 2;
                        int sy = blockTop + topH + Px(2);
                        int dot = Px(7);

                        DrawCrispText(bmp, AppTitle, _fontTitle, new Rectangle(tx, blockTop, cardRect.Right - tx - Px(16), topH), MenuText, LeftTextFlags);
                        DrawCrispText(bmp, _trayStatusText, _fontSmall, new Rectangle(tx + dot + Px(8), sy, cardRect.Right - (tx + dot + Px(8)) - Px(12), subH), MenuMuted, LeftTextFlags);
                        continue;
                    }

                    if (row.Kind != "item") continue;

                    Color textColor = !row.Enabled
                        ? MenuDim
                        : (row.Danger && hovered ? Color.FromArgb(254, 205, 211) : MenuText);

                    int textX = Px(50);
                    int rightEdge = w - Px(18);
                    if (!string.IsNullOrEmpty(row.Hint))
                    {
                        Size hintSz = TextRenderer.MeasureText(row.Hint, _fontMono, Size.Empty, CenterTextFlags);
                        int pillW = hintSz.Width + Px(14);
                        int pillH = Px(20);
                        int pillX = w - Px(18) - pillW;
                        int pillY = b.Top + (b.Height - pillH) / 2;
                        Color hintColor = !row.Enabled
                            ? MenuDim
                            : (hovered ? MenuText : BlendColor(MenuMuted, _trayAccent, 0.30f));
                        DrawCrispText(bmp, row.Hint, _fontMono, new Rectangle(pillX, pillY, pillW, pillH), hintColor, CenterTextFlags);
                        rightEdge = pillX - Px(8);
                    }

                    DrawCrispText(
                        bmp,
                        row.Text,
                        row.Bold ? _fontItemBold : _fontItem,
                        new Rectangle(textX, b.Top, Math.Max(10, rightEdge - textX), b.Height),
                        textColor,
                        LeftTextFlags
                    );
                }

                return bmp;
            }

            protected override void OnPaintBackground(PaintEventArgs e)
            {
                // Handled in OnPaint via exact 32-bit DIB BitBlt so DWM Acrylic alpha stays intact
            }

            protected override void OnPaint(PaintEventArgs e)
            {
                using (var bmp = RenderToBitmap())
                {
                    int w = bmp.Width;
                    int h = bmp.Height;
                    IntPtr dstHdc = e.Graphics.GetHdc();
                    IntPtr memDc = CreateCompatibleDC(dstHdc);
                    IntPtr hDib = IntPtr.Zero;
                    IntPtr oldObj = IntPtr.Zero;
                    try
                    {
                        var bmi = new BITMAPINFO();
                        bmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
                        bmi.bmiHeader.biWidth = w;
                        bmi.bmiHeader.biHeight = -h;
                        bmi.bmiHeader.biPlanes = 1;
                        bmi.bmiHeader.biBitCount = 32;
                        bmi.bmiHeader.biCompression = 0;

                        IntPtr bits;
                        hDib = CreateDIBSection(dstHdc, ref bmi, 0, out bits, IntPtr.Zero, 0);
                        if (hDib != IntPtr.Zero && bits != IntPtr.Zero)
                        {
                            var rect = new Rectangle(0, 0, w, h);
                            var data = bmp.LockBits(rect, System.Drawing.Imaging.ImageLockMode.ReadOnly, System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
                            try
                            {
                                int totalBytes = Math.Abs(data.Stride) * h;
                                byte[] tmp = new byte[totalBytes];
                                Marshal.Copy(data.Scan0, tmp, 0, totalBytes);
                                Marshal.Copy(tmp, 0, bits, totalBytes);
                            }
                            finally
                            {
                                bmp.UnlockBits(data);
                            }
                            oldObj = SelectObject(memDc, hDib);
                            BitBlt(dstHdc, 0, 0, w, h, memDc, 0, 0, SRCCOPY);
                        }
                    }
                    finally
                    {
                        if (oldObj != IntPtr.Zero) SelectObject(memDc, oldObj);
                        if (hDib != IntPtr.Zero) DeleteObject(hDib);
                        if (memDc != IntPtr.Zero) DeleteDC(memDc);
                        e.Graphics.ReleaseHdc(dstHdc);
                    }
                }
            }
        }

        static Color BlendColor(Color a, Color b, float t)
        {
            int r = (int)Math.Round(a.R + (b.R - a.R) * t);
            int g = (int)Math.Round(a.G + (b.G - a.G) * t);
            int bl = (int)Math.Round(a.B + (b.B - a.B) * t);
            return Color.FromArgb(255, Math.Max(0, Math.Min(255, r)), Math.Max(0, Math.Min(255, g)), Math.Max(0, Math.Min(255, bl)));
        }

        static System.Drawing.Drawing2D.GraphicsPath RoundRect(Rectangle r, int radius)
        {
            return RoundRectF(r.X, r.Y, r.Width, r.Height, radius);
        }

        static System.Drawing.Drawing2D.GraphicsPath RoundRectF(float x, float y, float w, float h, float radius)
        {
            var path = new System.Drawing.Drawing2D.GraphicsPath();
            float r = Math.Max(1f, Math.Min(radius, Math.Min(w, h) / 2f));
            float d = r * 2f;
            path.AddArc(x, y, d, d, 180, 90);
            path.AddArc(x + w - d, y, d, d, 270, 90);
            path.AddArc(x + w - d, y + h - d, d, d, 0, 90);
            path.AddArc(x, y + h - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        static string PostBackend(string action, int timeoutMs)
        {
            var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + UiPort + "/api/" + action);
            req.Proxy = null;
            req.Method = "POST";
            req.Timeout = timeoutMs;
            req.ReadWriteTimeout = timeoutMs;
            req.ContentType = "application/json";
            byte[] body = Encoding.UTF8.GetBytes("{}");
            req.ContentLength = body.Length;
            using (var s = req.GetRequestStream()) s.Write(body, 0, body.Length);
            using (var resp = (HttpWebResponse)req.GetResponse())
            using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
            {
                return sr.ReadToEnd();
            }
        }

        static void RefreshTrayState()
        {
            try
            {
                string json = PostBackend("getSnapshot", 600);
                var m = System.Text.RegularExpressions.Regex.Match(json, "\"phase\"\\s*:\\s*\"([A-Z_]+)\"");
                _trayPhase = m.Success ? m.Groups[1].Value : "UNKNOWN";
                var u = System.Text.RegularExpressions.Regex.Match(json, "\"baseUrl\"\\s*:\\s*\"([^\"]+)\"");
                if (u.Success) _trayBaseUrl = u.Groups[1].Value;

                try
                {
                    string uiJson = PostBackend("uiConfig", 400);
                    var ac = System.Text.RegularExpressions.Regex.Match(uiJson, "\"accent\"\\s*:\\s*\"(#[0-9a-fA-F]{6})\"");
                    if (ac.Success) _trayAccent = ParseHexColor(ac.Groups[1].Value, _trayAccent);
                    var pu = System.Text.RegularExpressions.Regex.Match(uiJson, "\"publicUrl\"\\s*:\\s*\"([^\"]*)\"");
                    _trayPublicUrl = pu.Success ? pu.Groups[1].Value : "";
                }
                catch { }
            }
            catch
            {
                _trayPhase = "OFFLINE";
            }
        }

        static void InitTrayResources()
        {
            try
            {
                using (var g = Graphics.FromHwnd(IntPtr.Zero))
                {
                    _uiDpi = Math.Max(96f, g.DpiX);
                    _uiScale = _uiDpi / 96f;
                }
            }
            catch
            {
                _uiDpi = 96f;
                _uiScale = 1f;
            }

            string uiFamily = "Microsoft YaHei UI";
            _fontItem = new Font(uiFamily, 9.25f, FontStyle.Regular, GraphicsUnit.Point);
            _fontItemBold = new Font(uiFamily, 9.25f, FontStyle.Bold, GraphicsUnit.Point);
            _fontTitle = new Font(uiFamily, 10.25f, FontStyle.Bold, GraphicsUnit.Point);
            _fontSmall = new Font(uiFamily, 8.25f, FontStyle.Regular, GraphicsUnit.Point);
            _fontMono = new Font("Consolas", 8.25f, FontStyle.Regular, GraphicsUnit.Point);

            try
            {
                string pngPath = Path.Combine(_baseDir, "web", LogoPngFileName);
                if (!File.Exists(pngPath)) pngPath = Path.Combine(_baseDir, "web", "app-icon-192.png");
                if (File.Exists(pngPath))
                {
                    using (var src = new Bitmap(pngPath)) _trayLogo = new Bitmap(src);
                }
                else
                {
                    string icoPath = Path.Combine(_baseDir, "resources", IconFileName);
                    if (!File.Exists(icoPath)) icoPath = Path.Combine(_baseDir, "resources", "icon.ico");
                    if (File.Exists(icoPath))
                    {
                        using (var ico = new Icon(icoPath, new Size(32, 32))) _trayLogo = ico.ToBitmap();
                    }
                    else if (_hIconSmall != IntPtr.Zero)
                    {
                        _trayLogo = Icon.FromHandle(_hIconSmall).ToBitmap();
                    }
                }
            }
            catch { }
        }

        static void SetupTray()
        {
            EnsureNativeIconsLoaded();
            InitTrayResources();

            Icon trayIcon = SystemIcons.Application;
            try
            {
                string icoPath = Path.Combine(_baseDir, "resources", IconFileName);
                if (!File.Exists(icoPath)) icoPath = Path.Combine(_baseDir, "resources", "icon.ico");
                if (File.Exists(icoPath))
                {
                    trayIcon = new Icon(icoPath, SystemInformation.SmallIconSize);
                }
                else if (_hIconSmall != IntPtr.Zero)
                {
                    trayIcon = Icon.FromHandle(_hIconSmall);
                }
            }
            catch { }

            _trayPopup = new TrayPopupForm();

            _tray = new NotifyIcon
            {
                Icon = trayIcon,
                Text = AppTitle,
                Visible = true
            };
            _tray.MouseUp += (s, e) =>
            {
                if (e.Button == MouseButtons.Left)
                {
                    try { if (_trayPopup != null && _trayPopup.Visible) _trayPopup.Hide(); } catch { }
                    OpenOrFocusUiWindow();
                }
                else if (e.Button == MouseButtons.Right)
                {
                    RefreshTrayState();
                    _trayPopup.PopupAt(Cursor.Position);
                }
            };
        }

        static void ShowTrayTip(string text)
        {
            try
            {
                Action show = () =>
                {
                    if (_tray != null) _tray.ShowBalloonTip(2500, AppTitle, text, ToolTipIcon.None);
                };
                if (_uiInvoker != null && _uiInvoker.IsHandleCreated && _uiInvoker.InvokeRequired)
                    _uiInvoker.BeginInvoke(show);
                else
                    show();
            }
            catch { }
        }

        static void CloseUiWindows()
        {
            var pids = GetUiProfilePids(true);
            var windows = FindUiWindows(pids);
            foreach (var hWnd in windows)
            {
                try { PostMessage(hWnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero); } catch { }
            }

            // Wait briefly for Edge --app window to close gracefully via SSE shutdown / WM_CLOSE
            DateTime deadline = DateTime.UtcNow.AddMilliseconds(900);
            while (DateTime.UtcNow < deadline)
            {
                var remaining = GetUiProfilePids(true);
                if (remaining.Count == 0) return;
                Thread.Sleep(80);
            }

            // Force-close ONLY processes belonging to our isolated ui-profile directory (never user's normal browser)
            foreach (uint pid in GetUiProfilePids(true))
            {
                try
                {
                    using (var proc = Process.GetProcessById((int)pid))
                    {
                        if (!proc.HasExited) proc.Kill();
                    }
                }
                catch { }
            }
        }

        static void ShutdownAll()
        {
            _exiting = true;
            try { if (_activateEvent != null) { _activateEvent.Set(); _activateEvent.Dispose(); } } catch { }

            try
            {
                if (_trayPopup != null)
                {
                    _trayPopup.Hide();
                    _trayPopup.Dispose();
                    _trayPopup = null;
                }
            }
            catch { }

            try
            {
                if (_tray != null)
                {
                    _tray.Visible = false;
                    _tray.Dispose();
                    _tray = null;
                }
            }
            catch { }

            // 1. Ask backend to broadcast SSE shutdown (closes UI via window.close()) and stop gateway/signers
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + UiPort + "/api/shutdown");
                req.Proxy = null;
                req.Method = "POST";
                req.Timeout = 1000;
                req.ContentLength = 0;
                using (req.GetResponse()) { }
            }
            catch { }

            // 2. Ensure our isolated ui-profile window(s) are closed cleanly
            CloseUiWindows();

            // 3. Ensure Node backend process has terminated
            lock (_backendLock)
            {
                try
                {
                    if (_nodeProc != null && !_nodeProc.HasExited)
                    {
                        if (!_nodeProc.WaitForExit(800)) _nodeProc.Kill();
                    }
                }
                catch { }
            }

            try
            {
                if (_uiInvoker != null)
                {
                    _uiInvoker.Dispose();
                    _uiInvoker = null;
                }
            }
            catch { }
        }
    }
}
