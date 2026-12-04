using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.NetworkInformation;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace MoneyXMateDesktop
{
    internal class LoginStartup
    {
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        readonly RegistryKey user;
        readonly string command;
        public LoginStartup(RegistryKey userHive, string executable)
        {
            user = userHive;
            command = "\"" + executable + "\" --tray";
        }
        public bool Enabled()
        {
            using (var key = user.OpenSubKey(RunKey)) {
                return key != null && String.Equals(key.GetValue("MoneyXMate") as string, command, StringComparison.OrdinalIgnoreCase);
            }
        }
        public void SetEnabled(bool enabled)
        {
            using (var key = user.CreateSubKey(RunKey)) {
                if (enabled) key.SetValue("MoneyXMate", command, RegistryValueKind.String);
                else if (String.Equals(key.GetValue("MoneyXMate") as string, command, StringComparison.OrdinalIgnoreCase))
                    key.DeleteValue("MoneyXMate", false);
            }
        }
    }
    internal class Tray : ApplicationContext
    {
        readonly LoginStartup login = new LoginStartup(Registry.CurrentUser, Application.ExecutablePath);
        readonly string root, url;
        readonly int port;
        readonly NotifyIcon icon;
        readonly ToolStripMenuItem startup, quit;
        readonly EventWaitHandle openSignal, exitSignal;
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
        Process child;
        string extracted;
        volatile bool busyReply;
        bool waitingToExit, starting;

        public Tray(string folder, int serverPort, string key, bool silent)
        {
            root = folder;
            port = serverPort;
            url = "http://127.0.0.1:" + port;
            openSignal = new EventWaitHandle(false, EventResetMode.AutoReset, key + "-open");
            exitSignal = new EventWaitHandle(false, EventResetMode.AutoReset, key + "-exit");
            var menu = new ContextMenuStrip();
            menu.Items.Add("ホームを開く", null, delegate { Launch(true); });
            startup = new ToolStripMenuItem("Windowsへのサインイン時に起動", null, delegate { ToggleStartup(); });
            menu.Items.Add(startup);
            menu.Items.Add(new ToolStripSeparator());
            quit = new ToolStripMenuItem("終了", null, delegate { Quit(); });
            menu.Items.Add(quit);
            menu.Opening += delegate {
                startup.Checked = login.Enabled();
                quit.Text = child == null ? "トレイを終了" : "MoneyXMateを終了";
            };
            icon = new NotifyIcon { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath),
                Text = "MoneyXMate", ContextMenuStrip = menu, Visible = true };
            icon.DoubleClick += delegate { Launch(true); };
            timer.Interval = 350;
            timer.Tick += delegate {
                if (busyReply) {
                    waitingToExit = false;
                    busyReply = false;
                    Notice("取り込みまたは保存の処理中です。完了後に「終了」を押してください。");
                }
                if (child != null && child.HasExited) {
                    bool expected = waitingToExit && child.ExitCode == 0;
                    ReleaseChild();
                    if (expected) { ExitThread(); return; }
                    waitingToExit = false;
                    Notice("アプリが停止しました。「ホームを開く」で起動できます。");
                }
                if (exitSignal.WaitOne(0)) Quit();
                else if (openSignal.WaitOne(0)) Launch(true);
            };
            timer.Start();
            Launch(!silent);
        }

        void ToggleStartup()
        {
            try {
                login.SetEnabled(!login.Enabled());
                startup.Checked = login.Enabled();
                Notice(startup.Checked ? "次回のサインインからトレイに起動します。" : "自動起動を解除しました。");
            } catch (Exception e) { Alert(e.Message); }
        }
        void Notice(string message) { icon.ShowBalloonTip(5000, "MoneyXMate", message, ToolTipIcon.Info); }
        static void Alert(string message) { MessageBox.Show(message, "MoneyXMate", MessageBoxButtons.OK, MessageBoxIcon.Information); }
        bool ReadHealth(out bool setup, out int pid)
        {
            setup = false; pid = 0;
            if (!Array.Exists(IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners(),
                ep => ep.Port == port && (ep.Address.Equals(IPAddress.Loopback) || ep.Address.Equals(IPAddress.Any)))) return false;
            string json;
            var request = (HttpWebRequest)WebRequest.Create(url + "/api/health");
            request.Proxy = null; request.Timeout = 1100; request.ReadWriteTimeout = 1100;
            request.AllowAutoRedirect = false;
            try {
                using (var response = request.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream())) json = reader.ReadToEnd();
            } catch (WebException e) {
                if (e.Status == WebExceptionStatus.ConnectFailure) return false;
                throw new IOException("ポート " + port + " のアプリを確認できません。", e);
            }
            var data = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(json);
            if (data == null || !data.ContainsKey("app") || (string)data["app"] != "MoneyXMate" ||
                !data.ContainsKey("workspace") || !SamePath(root, (string)data["workspace"]) ||
                !data.ContainsKey("database") || !SamePath(Path.Combine(root, @"work\ledger.sqlite"), (string)data["database"]))
                throw new IOException("別のフォルダーの帳簿または別のアプリがポート " + port + " を使用しています。そちらを終了してから開いてください。");
            setup = Convert.ToBoolean(data["setup_required"]); pid = Convert.ToInt32(data["pid"]);
            return true;
        }
        static bool SamePath(string a, string b)
        {
            return String.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
        }
        static void WaitLock(Mutex mutex)
        {
            try { if (!mutex.WaitOne(30000)) throw new IOException("別の起動処理が進行中です。少し待ってから開いてください。"); }
            catch (AbandonedMutexException) { }
        }
        void Launch(bool showBrowser)
        {
            if (starting || waitingToExit) return;
            starting = true;
            try {
                bool setup; int pid;
                using (var gate = new Mutex(false, @"Local\MoneyXMate-" + Key(root, port))) {
                    WaitLock(gate);
                    try {
                        if (!ReadHealth(out setup, out pid)) {
                            if (child != null && !child.HasExited) throw new IOException("起動を待っています。少し待ってから「ホームを開く」を選んでください。");
                            if (child != null) ReleaseChild();
                            StartServer();
                            var watch = Stopwatch.StartNew();
                            while (!ReadHealth(out setup, out pid)) {
                                if (child.HasExited || watch.Elapsed.TotalSeconds >= 45)
                                    throw new IOException("帳簿を開けませんでした。EXEの保存場所と書き込み権限を確認してください。");
                                Thread.Sleep(180);
                            }
                            if (child.Id != pid) throw new IOException("起動したアプリを確認できませんでした。");
                        }
                    } finally { gate.ReleaseMutex(); }
                }
                if (showBrowser) Process.Start(new ProcessStartInfo(url + (setup ? "/setup" : "/")) { UseShellExecute = true });
            } catch (Exception e) {
                if (child != null && child.HasExited) ReleaseChild();
                try {
                    var log = Directory.CreateDirectory(Path.Combine(root, @"work\logs"));
                    File.AppendAllText(Path.Combine(log.FullName, "desktop.log"), DateTimeOffset.Now + " " + e.Message + Environment.NewLine);
                } catch (IOException) { } catch (UnauthorizedAccessException) { }
                if (showBrowser) Alert(e.Message); else Notice(e.Message);
            } finally { starting = false; }
        }
        void StartServer()
        {
            extracted = Path.Combine(Path.GetTempPath(), "MoneyXMate-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(extracted);
            try {
                using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("MoneyXMate.Payload"))
                using (var zip = new ZipArchive(stream, ZipArchiveMode.Read)) {
                    foreach (var entry in zip.Entries) {
                        var target = Path.GetFullPath(Path.Combine(extracted, entry.FullName));
                        if (!target.StartsWith(extracted + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
                        Directory.CreateDirectory(Path.GetDirectoryName(target));
                        if (entry.Name.Length != 0) entry.ExtractToFile(target);
                    }
                }
                var info = new ProcessStartInfo(Path.Combine(extracted, @"runtime\node.exe"),
                    "--experimental-sqlite \"" + Path.Combine(extracted, @"src\server.mjs") + "\"") {
                    WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
                };
                info.EnvironmentVariables["LEDGER_DB"] = Path.Combine(root, @"work\ledger.sqlite");
                info.EnvironmentVariables["PORT"] = port.ToString();
                info.EnvironmentVariables["MONEYXMATE_TRAY_CONTROL"] = "1";
                child = Process.Start(info);
                child.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (e.Data == "MONEYXMATE_BUSY") busyReply = true; };
                child.BeginOutputReadLine();
                child.BeginErrorReadLine();
            } catch {
                if (child == null || child.HasExited) ReleaseChild();
                throw;
            }
        }
        void ReleaseChild()
        {
            if (child != null) { child.Dispose(); child = null; }
            if (extracted != null) {
                try { Directory.Delete(extracted, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
                extracted = null;
            }
        }
        void Quit()
        {
            if (child == null || child.HasExited) { ExitThread(); return; }
            if (waitingToExit) return;
            waitingToExit = true;
            try { child.StandardInput.WriteLine("quit"); child.StandardInput.Flush(); }
            catch (IOException) { if (!child.HasExited) waitingToExit = false; }
        }
        protected override void ExitThreadCore()
        {
            timer.Stop(); timer.Dispose();
            icon.Visible = false; icon.ContextMenuStrip.Dispose(); icon.Dispose();
            openSignal.Dispose(); exitSignal.Dispose();
            if (child == null || child.HasExited) ReleaseChild();
            else child.StandardInput.Close();
            base.ExitThreadCore();
        }
        static string Key(string root, int port)
        {
            using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(
                Encoding.UTF8.GetBytes(root.TrimEnd('\\').ToLowerInvariant() + ":" + port))).Replace("-", "").Substring(0,24);
        }
        [STAThread]
        static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            try {
                int port = Int32.Parse(Environment.GetEnvironmentVariable("MONEYXMATE_PORT") ?? "4317");
                if (port < 1024 || port > 65535) throw new ArgumentException("ポート番号を確認してください。");
                string folder = Path.GetDirectoryName(Application.ExecutablePath);
                string key = @"Local\MoneyXMate-Tray-" + Key(folder, port);
                bool silent = Array.IndexOf(args, "--tray") >= 0, stop = Array.IndexOf(args, "--exit") >= 0;
                bool first;
                using (var owner = new Mutex(true, key, out first)) {
                    if (!first || stop) {
                        if (!first && (!silent || stop)) {
                            for (int n = 0; n < 60; n++) {
                                EventWaitHandle handle;
                                if (EventWaitHandle.TryOpenExisting(key + (stop ? "-exit" : "-open"), out handle)) {
                                    using (handle) handle.Set();
                                    break;
                                }
                                Thread.Sleep(100);
                            }
                        }
                        return 0;
                    }
                    try { using (var tray = new Tray(folder, port, key, silent)) Application.Run(tray); }
                    finally { owner.ReleaseMutex(); }
                }
                return 0;
            } catch (Exception e) { Alert(e.Message); return 1; }
        }
    }
}
