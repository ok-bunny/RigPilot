using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace RigPilot.Registration
{
    internal static class RegistrationInstaller
    {
        // Keep retry journals on the fixed local disk, not next to the downloaded application.
        static readonly string ProgramData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        static readonly string Target = Path.Combine(ProgramData, "RigPilotAgentPortable");
        static readonly string Work = Path.Combine(ProgramData, "RigPilotRegistration");
        static readonly string Package = Path.Combine(Work, "package");
        static readonly string Data = Path.Combine(Package, "data");
        static readonly SecurityIdentifier Admin = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
        static readonly SecurityIdentifier SystemAccount = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        static readonly SecurityIdentifier CurrentAccount = WindowsIdentity.GetCurrent().User;
        static readonly SecurityIdentifier TrustedInstaller =
            new SecurityIdentifier("S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464");
        const FileSystemRights RenameOrReassign = FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles |
            FileSystemRights.TakeOwnership | FileSystemRights.ChangePermissions;
        const FileSystemRights ChangeContents = RenameOrReassign | FileSystemRights.WriteData | FileSystemRights.AppendData |
            FileSystemRights.WriteAttributes | FileSystemRights.WriteExtendedAttributes;

        static InvalidOperationException Problem(string message)
        {
            return new InvalidOperationException(message);
        }

        static FileAttributes? Attributes(string path)
        {
            try { return File.GetAttributes(path); }
            catch (FileNotFoundException) { return null; }
            catch (DirectoryNotFoundException) { return null; }
        }

        static bool Plain(string path, bool directory)
        {
            FileAttributes? item = Attributes(path);
            if (!item.HasValue) return false;
            if ((item.Value & FileAttributes.ReparsePoint) != 0 ||
                ((item.Value & FileAttributes.Directory) != 0) != directory)
                throw Problem("接入目录包含链接或文件类型异常。请保留原目录，由管理员检查。");
            return true;
        }

        static void CheckProgramData()
        {
            if (String.IsNullOrWhiteSpace(ProgramData) || !Path.IsPathRooted(ProgramData) || ProgramData.StartsWith(@"\\"))
                throw Problem("无法定位本机 ProgramData 目录。");
            for (DirectoryInfo d = new DirectoryInfo(ProgramData); d != null; d = d.Parent)
            {
                if (!Plain(d.FullName, true)) throw Problem("本机 ProgramData 目录不存在。");
                CheckWriteAccess(d.GetAccessControl(), RenameOrReassign, d.Parent == null);
            }
            DriveInfo drive = new DriveInfo(Path.GetPathRoot(ProgramData));
            if (drive.DriveType != DriveType.Fixed || !String.Equals(drive.DriveFormat, "NTFS", StringComparison.OrdinalIgnoreCase))
                throw Problem("接入需要本机 NTFS 系统盘。");
        }

        static void CheckWriteAccess(FileSystemSecurity acl, FileSystemRights forbidden, bool volumeRoot)
        {
            if (new RawSecurityDescriptor(acl.GetSecurityDescriptorBinaryForm(), 0).DiscretionaryAcl == null)
                throw Problem("注册目录或文件没有访问控制列表，已停止接入。");
            IdentityReference owner = acl.GetOwner(typeof(SecurityIdentifier));
            bool trustInstaller = volumeRoot && acl.AreAccessRulesProtected && owner.Equals(TrustedInstaller);
            if (!owner.Equals(Admin) && !owner.Equals(SystemAccount) && !owner.Equals(CurrentAccount) && !trustInstaller)
                throw Problem("注册目录或文件的所有者不可信，已停止接入。");
            foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier)))
            {
                if (rule.AccessControlType != AccessControlType.Allow ||
                    (rule.PropagationFlags & PropagationFlags.InheritOnly) != 0 ||
                    (rule.FileSystemRights & forbidden) == 0) continue;
                IdentityReference who = rule.IdentityReference;
                if (!who.Equals(Admin) && !who.Equals(SystemAccount) && !who.Equals(CurrentAccount) &&
                    !(trustInstaller && who.Equals(TrustedInstaller)))
                    throw Problem("注册目录或文件允许其他用户修改，已停止接入。");
            }
        }

        public static string Inspect()
        {
            CheckProgramData();
            if (!Plain(Target, true)) return null;
            if (Plain(Path.Combine(Target, "data"), true) &&
                Plain(Path.Combine(Target, @"data\config.json"), false) &&
                Plain(Path.Combine(Target, @"data\state.json"), false))
                return "检测到现有 RigPilot 安装、配置和状态文件。请在原控制端查看设备在线状态。";
            return "本机存在未完成的 RigPilot 安装。请保留 ProgramData 下的 RigPilotAgentPortable 目录，并查看原安装日志。";
        }

        static string WorkStamp { get { return "RigPilot.Registration/1 " + GeneratedBuild.FullZipSha256; } }
        const string StampName = "registration-package.txt";

        static void RequirePrivateWorkspace(string path)
        {
            if (!Plain(path, true)) throw Problem("注册工作区不存在。");
            DirectorySecurity security = Directory.GetAccessControl(path);
            IdentityReference owner = security.GetOwner(typeof(SecurityIdentifier));
            if ((!owner.Equals(Admin) && !owner.Equals(SystemAccount)) || !security.AreAccessRulesProtected)
                throw Problem("注册工作区的所有者或权限异常，请交管理员检查。");
            bool adminFull = false, systemFull = false;
            foreach (FileSystemAccessRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
            {
                if (rule.AccessControlType != AccessControlType.Allow) continue;
                if (!rule.IdentityReference.Equals(Admin) && !rule.IdentityReference.Equals(SystemAccount))
                    throw Problem("注册工作区不是管理员私有目录。");
                if ((rule.FileSystemRights & FileSystemRights.FullControl) == FileSystemRights.FullControl)
                {
                    adminFull |= rule.IdentityReference.Equals(Admin);
                    systemFull |= rule.IdentityReference.Equals(SystemAccount);
                }
            }
            if (!adminFull || !systemFull) throw Problem("注册工作区缺少管理员或 SYSTEM 权限。");
        }

        static bool VerifyWorkspace()
        {
            RequirePrivateWorkspace(Work);
            string stamp = Path.Combine(Work, StampName);
            if (!Plain(stamp, false) || new FileInfo(stamp).Length > 256)
                throw Problem("同名注册工作区不属于本安装包。已保留其内容，请交管理员检查。");
            CheckWriteAccess(File.GetAccessControl(stamp), ChangeContents, false);
            string value = File.ReadAllText(stamp);
            if (value == WorkStamp) return true;
            if (!Regex.IsMatch(value, @"\ARigPilot\.Registration/1 [a-fA-F0-9]{64}\z"))
                throw Problem("同名目录不是本应用创建的注册工作区。已保留其内容。");
            // A completed older installation leaves only these ownership and locking files.
            // A pending journal, extracted package or any unknown item makes rebinding unsafe.
            foreach (string path in Directory.EnumerateFileSystemEntries(Work))
            {
                string name = Path.GetFileName(path);
                if ((name != StampName && name != "install.lock" && name != "worker.lock") || !Plain(path, false))
                    throw Problem("旧注册包仍有待处理资料。请使用原注册应用完成接入或由管理员核对。");
                CheckWriteAccess(File.GetAccessControl(path), ChangeContents, false);
            }
            return false;
        }

        static void OpenWorkspace()
        {
            if (!Plain(Work, true))
            {
                DirectorySecurity acl = new DirectorySecurity();
                acl.SetOwner(Admin);
                acl.SetAccessRuleProtection(true, false);
                InheritanceFlags inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
                foreach (SecurityIdentifier principal in new[] { Admin, SystemAccount })
                    acl.AddAccessRule(new FileSystemAccessRule(principal, FileSystemRights.FullControl, inherit,
                        PropagationFlags.None, AccessControlType.Allow));
                string fresh = Path.Combine(ProgramData, "RigPilotRegistration-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(fresh, acl);
                try
                {
                    RequirePrivateWorkspace(fresh);
                    using (FileStream output = new FileStream(Path.Combine(fresh, StampName), FileMode.CreateNew))
                    {
                        byte[] stamp = Encoding.ASCII.GetBytes(WorkStamp);
                        output.Write(stamp, 0, stamp.Length);
                        output.Flush(true);
                    }
                    try { Directory.Move(fresh, Work); }
                    catch (IOException) { if (!Plain(Work, true)) throw; } // A concurrent GUI may have won.
                }
                finally { if (Plain(fresh, true)) DeleteOwnedTree(fresh); }
            }
            VerifyWorkspace();
        }

        public static bool HasPreparedIdentity()
        {
            CheckProgramData();
            if (!Plain(Work, true)) return false;
            VerifyWorkspace();
            if (!Plain(Package, true) || !Plain(Data, true)) return false;
            string path = Path.Combine(Data, "state.json");
            if (!Plain(path, false)) return false;
            CheckWriteAccess(Directory.GetAccessControl(Package), ChangeContents, false);
            CheckWriteAccess(Directory.GetAccessControl(Data), ChangeContents, false);
            CheckWriteAccess(File.GetAccessControl(path), ChangeContents, false);
            if (!Plain(Path.Combine(Data, "config.json"), false) || !ValidIdentity(path))
                throw Problem("暂存状态或原配置不完整。已保留原文件，请由管理员检查接入记录。");
            return true;
        }

        static bool ValidIdentity(string path)
        {
            const int max = 64 * 1024 * 1024;
            long length = new FileInfo(path).Length;
            if (length <= 0 || length > max) return false;
            try
            {
                var parser = new JavaScriptSerializer { MaxJsonLength = max, RecursionLimit = 128 };
                var identity = parser.Deserialize<Dictionary<string, object>>(File.ReadAllText(path));
                object id, secret;
                Guid parsed;
                return identity != null && identity.TryGetValue("agent_id", out id) &&
                    Guid.TryParseExact(id as string, "D", out parsed) && parsed != Guid.Empty &&
                    identity.TryGetValue("agent_secret", out secret) && secret is string &&
                    !String.IsNullOrWhiteSpace((string)secret) && ((string)secret).Length <= 2048;
            }
            catch (ArgumentException) { return false; }
            catch (InvalidOperationException) { return false; }
        }

        internal static bool ValidController(string url)
        {
            Uri uri;
            return Uri.TryCreate(url, UriKind.Absolute, out uri) && !String.IsNullOrEmpty(uri.Host) &&
                uri.UserInfo.Length == 0 && uri.Query.Length == 0 && uri.Fragment.Length == 0 &&
                !url.Contains("\\") && !url.Any(Char.IsControl) &&
                (uri.Scheme == Uri.UriSchemeHttps || (uri.Scheme == Uri.UriSchemeHttp &&
                    new[] {"localhost", "127.0.0.1", "::1"}.Contains(uri.DnsSafeHost, StringComparer.OrdinalIgnoreCase)));
        }

        internal static bool Automatic(string url)
        {
            return String.IsNullOrWhiteSpace(url) ||
                String.Equals(url.Trim(), GeneratedBuild.DefaultController, StringComparison.OrdinalIgnoreCase);
        }

        static void Validate(ref string url, ref string name, bool inherit, string token)
        {
            name = (name ?? "").Trim();
            if (Automatic(url)) url = GeneratedBuild.DefaultController;
            else
            {
                url = url.Trim().TrimEnd('/');
                if (!ValidController(url))
                    throw Problem("请输入有效的 HTTPS 控制端地址。HTTP 仅支持本机回环地址。");
            }
            if (name.Length < 1 || name.Length > 80 || name.Any(Char.IsControl))
                throw Problem("设备名称应为 1 至 80 个字符，且不含换行或其他控制字符。");
            if (String.IsNullOrWhiteSpace(token) || token.Length < 20 || token.Length > 256 || token.Any(Char.IsWhiteSpace) ||
                token.Any(Char.IsControl) || (inherit ? !Regex.IsMatch(token, @"\Arpr_[A-Za-z0-9_-]{43}\z") :
                    token.StartsWith("rpr_", StringComparison.Ordinal)))
                throw Problem(inherit ? "请输入控制端生成的一次性设备继承码。" : "请输入控制端生成的一次性注册码。");
        }

        static IEnumerable<string> TreeFiles(string dir)
        {
            CheckWriteAccess(Directory.GetAccessControl(dir), ChangeContents, false);
            foreach (string entry in Directory.EnumerateFileSystemEntries(dir))
            {
                FileAttributes a = File.GetAttributes(entry);
                if ((a & FileAttributes.ReparsePoint) != 0)
                    throw Problem("注册文件包含链接。已保留原文件，请由管理员检查。");
                if ((a & FileAttributes.Directory) == 0)
                {
                    CheckWriteAccess(File.GetAccessControl(entry), ChangeContents, false);
                    yield return entry;
                }
                else foreach (string file in TreeFiles(entry)) yield return file;
            }
        }

        static void DeleteOwnedTree(string dir)
        {
            if (!Plain(dir, true)) return;
            foreach (string file in TreeFiles(dir)) { /* Check the whole private tree before removal. */ }
            Directory.Delete(dir, true);
        }

        static Stream Resource(string name)
        {
            Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
            if (stream == null) throw Problem("应用缺少内置安装文件，请重新取得完整注册应用。");
            return stream;
        }

        static string Digest(Stream stream)
        {
            using (SHA256 h = SHA256.Create())
                return BitConverter.ToString(h.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }

        static void PreparePackage()
        {
            bool exists = Plain(Package, true);
            string dir = exists ? Package : Path.Combine(Work, "extract-" + Guid.NewGuid().ToString("N"));
            string[] localFiles = exists ? TreeFiles(dir).ToArray() : new string[0];
            if (!exists) Directory.CreateDirectory(dir);
            try
            {
                using (Stream input = Resource("RigPilot.Full.zip"))
                {
                    if (!String.Equals(Digest(input), GeneratedBuild.FullZipSha256, StringComparison.OrdinalIgnoreCase))
                        throw Problem("内置 Windows 全量包的 SHA-256 校验失败。");
                    input.Position = 0;
                    using (ZipArchive archive = new ZipArchive(input, ZipArchiveMode.Read))
                    {
                        const string root = "RigPilotAgent-Portable/";
                        HashSet<string> expected = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                        foreach (ZipArchiveEntry entry in archive.Entries)
                        {
                            if (!entry.FullName.StartsWith(root, StringComparison.Ordinal))
                                throw Problem("内置全量包的目录结构不正确。");
                            string rel = entry.FullName.Substring(root.Length);
                            if (rel.Length == 0) continue;
                            bool folder = rel.EndsWith("/", StringComparison.Ordinal);
                            string[] pieces = rel.TrimEnd('/').Split('/');
                            if (rel.IndexOfAny(new char[] { '\\', ':' }) >= 0 || pieces.Any(p =>
                                p.Length == 0 || p == "." || p == ".." || p.EndsWith(".") || p.EndsWith(" ")) ||
                                String.Equals(pieces[0], "data", StringComparison.OrdinalIgnoreCase))
                                throw Problem("内置全量包包含意外路径。");
                            string path = Path.Combine(dir, String.Join(Path.DirectorySeparatorChar.ToString(), pieces));
                            if (folder)
                            {
                                if (!exists) Directory.CreateDirectory(path);
                                continue;
                            }
                            if (!expected.Add(path)) throw Problem("内置全量包包含重复文件。");
                            if (!exists)
                            {
                                Directory.CreateDirectory(Path.GetDirectoryName(path));
                                using (Stream src = entry.Open())
                                using (FileStream dst = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                                    src.CopyTo(dst);
                            }
                            if (!Plain(path, false)) throw Problem("暂存全量包有文件缺失，请交管理员检查。");
                            using (FileStream local = File.OpenRead(path))
                            using (Stream original = entry.Open())
                                if (local.Length != entry.Length || Digest(local) != Digest(original))
                                    throw Problem("暂存的全量包文件已变化，已停止接入。");
                        }
                        if (exists)
                        {
                            string dataPrefix = Path.Combine(dir, "data") + Path.DirectorySeparatorChar;
                            foreach (string path in localFiles)
                                if (!path.StartsWith(dataPrefix, StringComparison.OrdinalIgnoreCase) && !expected.Contains(path))
                                    throw Problem("暂存程序目录出现额外文件，已停止接入。");
                        }
                    }
                }
                if (!exists) Directory.Move(dir, Package);
            }
            finally { if (!exists && Directory.Exists(dir)) DeleteOwnedTree(dir); }
        }

        static void WriteBridge()
        {
            string path = Path.Combine(Work, "FirstContact.ps1");
            using (Stream input = Resource("RigPilot.FirstContact.ps1"))
            {
                if (Plain(path, false))
                {
                    CheckWriteAccess(File.GetAccessControl(path), ChangeContents, false);
                    using (FileStream existing = File.OpenRead(path))
                        if (Digest(existing) != Digest(input)) throw Problem("注册工作区的接入组件已变化，请由管理员检查。");
                    return;
                }
                string temp = path + "." + Guid.NewGuid().ToString("N");
                try
                {
                    using (FileStream dest = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        input.CopyTo(dest);
                    File.Move(temp, path);
                }
                finally { if (File.Exists(temp)) File.Delete(temp); }
            }
        }

        static string ReserveWorker()
        {
            string lease = Path.Combine(Work, "worker.lock");
            Plain(lease, false);
            FileStream handle;
            try { handle = new FileStream(lease, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
            catch (IOException) { throw Problem("上次接入或安装程序仍在运行，请稍后再试。"); }
            using (handle)
            {
                if (!VerifyWorkspace())
                {
                    string temp = Path.Combine(Work, "stamp-" + Guid.NewGuid().ToString("N"));
                    try
                    {
                        File.WriteAllText(temp, WorkStamp, Encoding.ASCII);
                        File.Replace(temp, Path.Combine(Work, StampName), null);
                    }
                    finally { if (File.Exists(temp)) File.Delete(temp); }
                }
                string ticket = Guid.NewGuid().ToString("N");
                handle.SetLength(0);
                byte[] bytes = Encoding.ASCII.GetBytes(ticket);
                handle.Write(bytes, 0, bytes.Length);
                handle.Flush(true);
                return ticket;
            }
        }

        internal sealed class Contact
        {
            internal string Address;
            internal string Name;
        }

        internal static Contact SavedContact()
        {
            CheckProgramData();
            if (!Plain(Work, true) || !VerifyWorkspace() || !Plain(Package, true) || !Plain(Data, true)) return null;
            string path = Path.Combine(Data, "config.json");
            if (!Plain(path, false)) return null;
            CheckWriteAccess(Directory.GetAccessControl(Package), ChangeContents, false);
            CheckWriteAccess(Directory.GetAccessControl(Data), ChangeContents, false);
            CheckWriteAccess(File.GetAccessControl(path), ChangeContents, false);
            if (new FileInfo(path).Length > 4 * 1024 * 1024) throw Problem("注册工作区的配置超过大小上限。");
            var parser = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
            var config = parser.Deserialize<Dictionary<string, object>>(File.ReadAllText(path));
            object server, device;
            if (config == null || !config.TryGetValue("server_url", out server) || !config.TryGetValue("name", out device)
                || !ValidController(server as string) || String.IsNullOrWhiteSpace(device as string))
                throw Problem("注册工作区的原配置不完整，已保留。");
            return new Contact { Address = (string)server, Name = (string)device };
        }

        static void CheckRetryConfig(ref string url, string name, bool inherit)
        {
            if (!Plain(Data, true)) return;
            bool enrollment = Plain(Path.Combine(Data, ".state.json.enrollment-pending"), false);
            bool replacement = Plain(Path.Combine(Data, ".state.json.replacement-pending"), false);
            if ((enrollment && inherit) || (replacement && !inherit))
                throw Problem("上次接入尚待确认，请使用原接入方式、控制端和原接入码继续。");
            Contact saved = SavedContact();
            if (saved == null)
            {
                if (enrollment || replacement) throw Problem("待恢复接入缺少原配置。请保留工作区并交管理员检查。");
                return;
            }
            // A retry with the default must keep the previous endpoint, even
            // when the original request was rejected and its journal cleared.
            if (Automatic(url)) url = saved.Address;
            if (saved.Address == url && saved.Name == name) return;
            if (enrollment || replacement)
                throw Problem("上次接入尚待确认，控制端地址和设备名必须与上次相同。请使用原接入码重试。");
            // Only our private, unregistered setup config is replaced. The stock
            // launcher recreates all settings using its current Windows defaults.
            File.Delete(Path.Combine(Data, "config.json"));
        }

        static int RunScript(string script, string arguments, string url, string name, bool inherit, string token)
        {
            string sys = Environment.GetFolderPath(Environment.SpecialFolder.System);
            string win = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
            string shell = Path.Combine(sys, @"WindowsPowerShell\v1.0\powershell.exe");
            if (!File.Exists(shell)) throw Problem("此系统缺少 Windows PowerShell 5.1。");
            ProcessStartInfo si = new ProcessStartInfo(shell,
                "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + script + "\"" + arguments);
            si.UseShellExecute = false;
            si.CreateNoWindow = true;
            si.RedirectStandardOutput = true;
            si.RedirectStandardError = true;
            si.WorkingDirectory = Work;
            si.EnvironmentVariables.Clear();
            si.EnvironmentVariables["SystemRoot"] = win;
            si.EnvironmentVariables["WINDIR"] = win;
            si.EnvironmentVariables["SystemDrive"] = Path.GetPathRoot(win).TrimEnd('\\');
            si.EnvironmentVariables["COMSPEC"] = Path.Combine(sys, "cmd.exe");
            si.EnvironmentVariables["PATHEXT"] = ".COM;.EXE;.BAT;.CMD";
            si.EnvironmentVariables["PATH"] = String.Join(";", sys, win, Path.Combine(sys, "Wbem"), Path.GetDirectoryName(shell));
            si.EnvironmentVariables["PSModulePath"] = Path.Combine(Path.GetDirectoryName(shell), "Modules");
            si.EnvironmentVariables["ProgramData"] = ProgramData;
            si.EnvironmentVariables["ProgramFiles"] = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            si.EnvironmentVariables["ProgramFiles(x86)"] = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            si.EnvironmentVariables["COMPUTERNAME"] = Environment.MachineName;
            si.EnvironmentVariables["USERPROFILE"] = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string temp = Path.Combine(Work, "temp");
            if (!Plain(temp, true)) Directory.CreateDirectory(temp);
            CheckWriteAccess(Directory.GetAccessControl(temp), ChangeContents, false);
            si.EnvironmentVariables["TEMP"] = si.EnvironmentVariables["TMP"] = temp;
            if (!String.IsNullOrEmpty(token))
            {
                si.EnvironmentVariables["RIGPILOT_CONTROLLER_URL"] = url;
                si.EnvironmentVariables["RIGPILOT_DEVICE_NAME"] = name;
                si.EnvironmentVariables[inherit ? "RIGPILOT_REPLACEMENT_TOKEN" : "RIGPILOT_ENROLLMENT_TOKEN"] = token;
            }
            using (Process child = new Process())
            {
                child.StartInfo = si;
                // Neither arbitrary console output nor a credential is copied into the GUI or its logs.
                int hint = 0;
                int started = 0;
                DataReceivedEventHandler inspectLine = delegate(object sender, DataReceivedEventArgs data)
                {
                    string line = data.Data;
                    if (line == null) return;
                    if (line == "RIGPILOT_REGISTRATION_WORKER") Interlocked.Exchange(ref started, 1);
                    const string prefix = "rigpilot-agent: ";
                    if (!line.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return;
                    string diagnosis = line.Substring(prefix.Length);
                    if (Regex.IsMatch(diagnosis, @"\Acontroller returned HTTP (401|403) for POST /api/agent/(enroll|replace)\.", RegexOptions.IgnoreCase))
                        Interlocked.Exchange(ref hint, 41);
                    else if (diagnosis.StartsWith("TLS verification failed", StringComparison.OrdinalIgnoreCase))
                        Interlocked.Exchange(ref hint, 42);
                    else if (Regex.IsMatch(diagnosis, @"\A(connection to controller|could not connect to controller|request to controller|the configured proxy|could not resolve|controller .+ accepted the connection)", RegexOptions.IgnoreCase))
                        Interlocked.Exchange(ref hint, 43);
                    else if (diagnosis.StartsWith("pending ", StringComparison.OrdinalIgnoreCase))
                        Interlocked.Exchange(ref hint, 44);
                    else if (diagnosis.StartsWith("controller returned HTTP", StringComparison.OrdinalIgnoreCase))
                        Interlocked.Exchange(ref hint, 45);
                };
                child.OutputDataReceived += inspectLine;
                child.ErrorDataReceived += inspectLine;
                child.Start();
                si.EnvironmentVariables.Clear();
                child.BeginOutputReadLine();
                child.BeginErrorReadLine();
                child.WaitForExit();
                if (child.ExitCode != 0 && token != null)
                {
                    int reason = hint != 0 ? hint : (started == 0 ? 40 : child.ExitCode);
                    string attempt = Plain(Path.Combine(Data, ".state.json.enrollment-pending"), false) ||
                        Plain(Path.Combine(Data, ".state.json.replacement-pending"), false) ?
                        " 本地保留了待确认请求，请使用原控制端、原模式和原接入码继续。" : "";
                    switch (reason)
                    {
                        case 40: throw Problem("Windows PowerShell 接入组件未正常启动。系统退出码：" + child.ExitCode + "。");
                        case 41: throw Problem("控制端拒绝了接入码。请核对类型、有效期和允许使用次数。" + attempt);
                        case 42: throw Problem("控制端 HTTPS 证书校验失败。请核对地址、Windows 日期和证书。" + attempt);
                        case 43: throw Problem("无法连接控制端。请核对地址、网络与端口。" + attempt);
                        case 44: throw Problem("本地接入恢复记录与此次请求不符，或尚未完成。" + attempt);
                        case 45: throw Problem("控制端已响应，但未接受此次请求。请检查接入地址和控制端状态。" + attempt);
                        case 46: throw Problem("首次接入的本地权限或工作区检查未通过，请由管理员检查目录权限与链接。");
                        case 47: throw Problem("接入配置或身份记录与当前请求冲突，已保留原记录。" + attempt);
                        case 48: throw Problem("另一项接入仍在运行，或该请求已被后续操作替换。请稍后再试。");
                        case 50: throw Problem("未配置信任列表或没有可用地址，接入码尚未提交。请手动填写自己的 HTTPS 地址。");
                        default: throw Problem("本机接入组件未完成，退出码 " + child.ExitCode +
                            "。请查看注册工作区 package\\data\\logs 中的 Agent 日志。" + attempt);
                    }
                }
                return child.ExitCode;
            }
        }

        public static string Install(string url, string name, bool inherit, string token, Action<string> progress)
        {
            string existing = Inspect();
            if (existing != null) throw Problem(existing);
            WindowsPrincipal current = new WindowsPrincipal(WindowsIdentity.GetCurrent());
            if (!current.IsInRole(WindowsBuiltInRole.Administrator))
                throw Problem("请允许 Windows 管理员授权后重新打开注册应用。");
            OpenWorkspace();
            string lockPath = Path.Combine(Work, "install.lock");
            Plain(lockPath, false);
            FileStream transaction;
            try { transaction = new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
            catch (IOException) { throw Problem("另一个接入操作正在进行，或工作区不可用。请稍后再试。"); }
            using (transaction)
            {
                string ticket = ReserveWorker();
                existing = Inspect();
                if (existing != null) throw Problem(existing);
                bool prepared = HasPreparedIdentity();
                if (prepared && (!String.IsNullOrEmpty(token) || !String.IsNullOrEmpty(url) || !String.IsNullOrEmpty(name)))
                    throw Problem("上次接入已保存身份。请使用“继续安装”，无需再次输入接入码。");
                if (!prepared) Validate(ref url, ref name, inherit, token);
                progress("正在校验并准备内置 Windows Agent 全量包…");
                PreparePackage();
                WriteBridge();
                string bridge = Path.Combine(Work, "FirstContact.ps1");
                if (!prepared)
                {
                    CheckRetryConfig(ref url, name, inherit);
                    progress(Automatic(url) ? "正在测速，将通过延迟最低的可用节点接入…" :
                        (inherit ? "正在向控制端验证设备继承…" : "正在向控制端注册本机…"));
                    int registration = RunScript(bridge, " -Ticket " + ticket, url, name, inherit, token);
                    token = null;
                    if (registration != 0 || !HasPreparedIdentity())
                        throw Problem("接入未完成。请检查控制端地址、网络、证书和接入码。若已有待确认请求，请保留工作区并使用原码重试。");
                }
                if (Inspect() != null) throw Problem("接入期间检测到已有安装。已保留暂存身份，请检查原安装。");
                Contact selected = SavedContact();
                if (selected == null) throw Problem("接入配置缺失，请保留工作区并检查本地安装记录。");
                string node = new Uri(selected.Address).GetLeftPart(UriPartial.Authority);
                progress("已接入 " + node + "，正在安装并验证开机启动…");
                if (RunScript(bridge, " -Ticket " + ticket + " -InstallOnly", null, null, false, null) != 0)
                    throw Problem("设备身份已保存，安装未完成。可重新打开本应用继续安装。详细原因见注册工作区 package\\data\\logs\\portable-migration.log。");
                string targetState = Path.Combine(Target, @"data\state.json");
                if (!Plain(Target, true) || !Plain(Path.Combine(Target, "data"), true) ||
                    !Plain(targetState, false) || !ValidIdentity(targetState) ||
                    !Plain(Path.Combine(Target, @"data\agent-update-ready.json"), false))
                    throw Problem("已提交安装，但未找到完整的自启就绪记录。请保留安装目录并查看安装日志。");
                try
                {
                    DeleteOwnedTree(Package);
                    File.Delete(Path.Combine(Work, "FirstContact.ps1"));
                    DeleteOwnedTree(Path.Combine(Work, "temp"));
                }
                catch (IOException) { return "注册与开机启动安装完成。私有暂存目录仍有文件，请由管理员检查。"; }
                catch (UnauthorizedAccessException) { return "注册与开机启动安装完成。私有暂存目录仍有文件，请由管理员检查。"; }
                catch (InvalidOperationException) { return "注册与开机启动安装完成。私有暂存目录的权限或内容已变化，请由管理员检查。"; }
                return "注册与开机启动安装完成。接入节点为 " + node + "。请在控制端查看此设备的最新心跳。";
            }
        }
    }
}
