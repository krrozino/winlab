using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;
using WinLab.Contracts.Administration;

namespace WinLab.Contracts.Expansion;

public sealed record ExecutorInstallationCheck(string? ExecutorPath, string? ErrorCode, string? Message)
{
    public bool Trusted => ExecutorPath != null;
}

public static class ExecutorInstallTrust
{
    public const string ReadOnlyMessage =
        "Somente leitura. Abra a instalação WinLab por máquina em Program Files com uma conta administrativa.";

    private const string Administrator = "S-1-5-32-544";
    private const string SystemAccount = "S-1-5-18";
    private const string TrustedInstaller = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
    private const string InstallKey = @"SOFTWARE\WinLab\DesktopInstallation";
    private const int TokenElevationType = 18;
    private const int LimitedAdministrator = 3;
    private const uint TokenQueryAndDuplicate = 0x000A;

    public static string? FindInstalledExecutor() => CheckInstalledExecutor().ExecutorPath;

    public static ExecutorInstallationCheck CheckInstalledExecutor(bool requireLocalAccount = false)
    {
        if (!OperatingSystem.IsWindows() || !Environment.Is64BitProcess)
            return new(null, "WINDOWS_X64_REQUIRED", "Abra o WinLab Desktop x64 instalado no Windows.");

        try
        {
            var installation = CheckInstallation(Environment.ProcessPath);
            if (!installation.Trusted) return installation;
            using var identity = WindowsIdentity.GetCurrent();
            if (!IsAdministrativeAccount(identity) || (requireLocalAccount && !HasLocalAccount(identity)))
                return new(null, "LOCAL_ADMIN_REQUIRED",
                    "Entre no Windows com uma conta administrativa local e abra o WinLab novamente. O UAC precisa autorizar a mesma conta.");
            return installation;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException
            or System.ComponentModel.Win32Exception or System.Security.SecurityException)
        {
            return new(null, "INSTALLATION_CHECK_FAILED",
                $"O Windows não conseguiu verificar a instalação ou a conta administrativa (0x{unchecked((uint)ex.HResult):X8}). Confira a instalação Inno e o logon do Windows.");
        }
    }

    [SupportedOSPlatform("windows")]
    public static bool HasLocalAccount(WindowsIdentity identity)
    {
        var sid = identity.User;
        if (sid == null || !AdminRequest.IsLocalSid(sid.Value)) return false;
        string name = identity.Name;
        return WindowsAdminAccountStore.ResolveLocalSid(name[(name.LastIndexOf('\\') + 1)..]) == sid.Value;
    }

    public static bool CanAcceptParent(int parentPid)
    {
        if (!OperatingSystem.IsWindows() || !Environment.Is64BitProcess || parentPid <= 0) return false;
        try
        {
            using var process = Process.GetProcessById(parentPid);
            if (!OpenProcessToken(process.SafeHandle, TokenQueryAndDuplicate, out var token)) return false;
            using (token)
            using (var parent = new WindowsIdentity(token.DangerousGetHandle()))
            using (var current = WindowsIdentity.GetCurrent())
            {
                var currentSid = current.User;
                if (currentSid == null || parent.User?.Equals(currentSid) != true || !IsAdministrativeAccount(parent))
                    return false;
            }

            var installed = CheckInstallation(process.MainModule?.FileName).ExecutorPath;
            return installed != null && string.Equals(installed, Environment.ProcessPath, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException
            or InvalidOperationException or System.ComponentModel.Win32Exception or System.Security.SecurityException)
        {
            return false;
        }
    }

    [SupportedOSPlatform("windows")]
    private static bool IsAdministrativeAccount(WindowsIdentity identity) =>
        new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator)
        || (GetTokenInformation(identity.AccessToken, TokenElevationType, out int elevationType, sizeof(int), out _)
            && elevationType == LimitedAdministrator);

    [SupportedOSPlatform("windows")]
    private static ExecutorInstallationCheck CheckInstallation(string? desktopPath)
    {
        string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string install = Path.Combine(programFiles, "WinLab");
        if (!IsExpectedDesktopPath(programFiles, desktopPath))
            return new(null, "INNO_INSTALLATION_REQUIRED",
                "Abra o WinLab instalado por máquina com o instalador Inno em Program Files. A cópia portátil e o Velopack em AppData ficam em somente leitura.");

        using var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
        using var publisher = machine.OpenSubKey(@"SOFTWARE\WinLab");
        using var metadata = machine.OpenSubKey(InstallKey);
        if (publisher == null || metadata == null || metadata.GetValue("ExecutorSha256") is not string { Length: 64 } digest)
            return new(null, "INNO_METADATA_MISSING",
                "Falta o registro de integridade do executor. Repare a instalação com o instalador Inno aprovado.");
        if (!IsTrustedRegistryKey(publisher) || !IsTrustedRegistryKey(metadata))
            return new(null, "INNO_REGISTRY_UNTRUSTED",
                "O proprietário ou as permissões do registro de instalação não são confiáveis. Peça ao administrador que verifique a instalação Inno.");

        var helper = Path.Combine(install, "WinLab.Executor.exe");
        if (!File.Exists(helper))
            return new(null, "EXECUTOR_FILE_MISSING",
                "O instalador registrado está sem o WinLab.Executor.exe. Repare a instalação Inno e consulte o histórico de proteção do Windows.");
        var adjacent = Directory.EnumerateFiles(install).Where(path => path.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)
            || path.EndsWith(".runtimeconfig.json", StringComparison.OrdinalIgnoreCase)
            || path.EndsWith(".deps.json", StringComparison.OrdinalIgnoreCase));
        if (!new[] { programFiles, install, desktopPath!, helper }.Concat(adjacent).All(IsProtectedPath))
            return new(null, "INNO_FILES_UNTRUSTED",
                "A pasta ou os arquivos do WinLab estão redirecionados ou sem a proteção esperada. Peça ao administrador que verifique as permissões da instalação.");
        if (!string.Equals(HashFile(helper), digest, StringComparison.OrdinalIgnoreCase))
            return new(null, "EXECUTOR_DIGEST_MISMATCH",
                "A integridade do executor não corresponde ao registro do instalador. Repare a instalação com o instalador Inno aprovado.");
        return new(helper, null, null);
    }

    public static string? Resolve(string programFiles, string? desktop, string? digest,
        Func<string, bool> isProtected, Func<string, string> hash)
    {
        if (!IsExpectedDesktopPath(programFiles, desktop) || string.IsNullOrEmpty(digest))
            return null;

        var install = Path.Combine(programFiles, "WinLab");
        var helper = Path.Combine(install, "WinLab.Executor.exe");
        return new[] { programFiles, install, desktop!, helper }.All(isProtected)
            && string.Equals(hash(helper), digest, StringComparison.OrdinalIgnoreCase) ? helper : null;
    }

    private static bool IsExpectedDesktopPath(string programFiles, string? desktop) =>
        Path.IsPathFullyQualified(programFiles) && desktop != null &&
        string.Equals(Path.GetFullPath(desktop), Path.Combine(programFiles, "WinLab", "WinLab.Desktop.exe"), StringComparison.OrdinalIgnoreCase);

    public static bool IsPolicyStoreProtected()
    {
        if (!OperatingSystem.IsWindows() || !Environment.Is64BitProcess) return false;
        try
        {
            using var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
            using var publisher = machine.OpenSubKey(@"SOFTWARE\WinLab");
            using var journal = machine.OpenSubKey(ExpansionEngine.Journal);
            return publisher != null && IsTrustedRegistryKey(publisher) && (journal == null || IsTrustedRegistryKey(journal));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException)
        {
            return false;
        }
    }

    public static bool IsAdministrationStoreProtected()
    {
        if (!OperatingSystem.IsWindows() || !Environment.Is64BitProcess) return false;
        try
        {
            using var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
            using var publisher = machine.OpenSubKey(@"SOFTWARE\WinLab");
            using var administration = machine.OpenSubKey(@"SOFTWARE\WinLab\Administration");
            using var accounts = machine.OpenSubKey(WindowsAdminAccountStore.RegistryPath);
            return publisher != null && IsTrustedRegistryKey(publisher)
                && (administration == null || IsTrustedRegistryKey(administration))
                && (accounts == null || IsTrustedRegistryKey(accounts));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException)
        {
            return false;
        }
    }

    private static string HashFile(string path)
    {
        using var file = File.OpenRead(path);
        return Convert.ToHexString(SHA256.HashData(file));
    }

    [SupportedOSPlatform("windows")]
    public static bool IsProtectedPath(string path)
    {
        var attributes = File.GetAttributes(path);
        if (attributes.HasFlag(FileAttributes.ReparsePoint)) return false;
        var acl = attributes.HasFlag(FileAttributes.Directory)
            ? (FileSystemSecurity)new DirectoryInfo(path).GetAccessControl()
            : new FileInfo(path).GetAccessControl();
        const FileSystemRights writes = (FileSystemRights)0x50000000 | FileSystemRights.Write | FileSystemRights.Delete
            | FileSystemRights.DeleteSubdirectoriesAndFiles | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
        return Trusted(acl.GetOwner(typeof(SecurityIdentifier))) &&
            acl.GetAccessRules(true, true, typeof(SecurityIdentifier)).OfType<FileSystemAccessRule>().All(rule =>
                rule.AccessControlType != AccessControlType.Allow ||
                rule.PropagationFlags.HasFlag(PropagationFlags.InheritOnly) ||
                (rule.FileSystemRights & writes) == 0 || Trusted(rule.IdentityReference));
    }

    [SupportedOSPlatform("windows")]
    private static bool IsTrustedRegistryKey(RegistryKey key)
    {
        var acl = key.GetAccessControl();
        const RegistryRights writes = (RegistryRights)0x50000000 | RegistryRights.SetValue | RegistryRights.CreateSubKey | RegistryRights.Delete
            | RegistryRights.ChangePermissions | RegistryRights.TakeOwnership;
        return Trusted(acl.GetOwner(typeof(SecurityIdentifier))) &&
            acl.GetAccessRules(true, true, typeof(SecurityIdentifier)).OfType<RegistryAccessRule>().All(rule =>
                rule.AccessControlType != AccessControlType.Allow ||
                rule.PropagationFlags.HasFlag(PropagationFlags.InheritOnly) ||
                (rule.RegistryRights & writes) == 0 || Trusted(rule.IdentityReference));
    }

    [SupportedOSPlatform("windows")]
    private static bool Trusted(IdentityReference? sid) =>
        sid?.Value is Administrator or SystemAccount or TrustedInstaller;

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetTokenInformation(SafeAccessTokenHandle token, int informationClass,
        out int value, int length, out int returnLength);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool OpenProcessToken(SafeProcessHandle process, uint access, out SafeAccessTokenHandle token);
}
