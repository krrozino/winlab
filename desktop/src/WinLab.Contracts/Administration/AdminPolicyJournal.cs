using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.Versioning;
using System.Security;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Threading;
using System.Threading.Tasks;
using WinLab.Contracts.Expansion;
using WinLab.Contracts.Policies;
using WinLab.Contracts.RegistryServices;
using WinLab.Contracts.Transactions;

namespace WinLab.Contracts.Administration;

public sealed record AdminPolicyRecord(TransactionEngine Engine, TransactionDto Transaction);
public sealed record AdminPolicyHistory(IReadOnlyList<AdminPolicyRecord> Records, bool Complete);

public interface IAdminPolicyJournal
{
    bool CanWrite { get; }
    TransactionEngine OpenForWrite();
    Task<AdminPolicyHistory> ReadAsync(CancellationToken ct);
}

public sealed class AdminPolicyJournal(IPolicyCatalog catalog, IRegistryService registry, IUserHiveManager hives,
    bool canAccessRawJournal = true)
    : IAdminPolicyJournal
{
    private static string InstallRoot =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "WinLab");
    private static string JournalPath => Path.Combine(InstallRoot, "AdministrationRecovery");

    public bool CanWrite => canAccessRawJournal && OperatingSystem.IsWindows() && IsProtectedDirectory(InstallRoot) &&
        CheckPriorRecovery(registry) == null && (!PathPresent(JournalPath) || IsPrivatePath(JournalPath, directory: true));

    public async Task<AdminPolicyRecord?> FindAsync(string transactionId, CancellationToken ct = default)
        => Find(await ReadAsync(ct), transactionId);

    public static AdminPolicyRecord? Find(AdminPolicyHistory history, string transactionId)
    {
        if (!history.Complete) throw new InvalidOperationException("O histórico de baselines não pôde ser confirmado.");
        var records = history.Records.Where(record => string.Equals(record.Transaction.TransactionId, transactionId,
            StringComparison.OrdinalIgnoreCase)).Take(2).ToArray();
        return records.Length == 1 ? records[0] : null;
    }

    public TransactionEngine OpenForWrite()
    {
        if (!OperatingSystem.IsWindows() || !CanWrite)
            throw new InvalidOperationException("O diretório de baselines administrativos não é confiável.");

        if (!Directory.Exists(JournalPath))
        {
            var administrators = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
            var system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
            var security = new DirectorySecurity();
            security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
            security.SetOwner(administrators);
            AddRule(security, administrators, FileSystemRights.FullControl);
            AddRule(security, system, FileSystemRights.FullControl);
            new DirectoryInfo(JournalPath).Create(security);
        }

        if (!IsPrivatePath(JournalPath, directory: true))
            throw new InvalidOperationException("O Windows não confirmou o diretório administrativo privado.");
        return Engine(JournalPath, OpenProtectedRecord);
    }

    public async Task<AdminPolicyHistory> ReadAsync(CancellationToken ct)
    {
        var records = new List<AdminPolicyRecord>();
        if (!canAccessRawJournal || !OperatingSystem.IsWindows()) return new(records, false);

        return new(records, await ReadDirectoryAsync(records, ct));
    }

    [SupportedOSPlatform("windows")]
    private async Task<bool> ReadDirectoryAsync(List<AdminPolicyRecord> records, CancellationToken ct)
    {
        try
        {
            if (!IsProtectedDirectory(InstallRoot)) return false;
            if (!PathPresent(JournalPath)) return true;
            if (!IsPrivatePath(JournalPath, directory: true)) return false;
            var engine = Engine(JournalPath, OpenProtectedRecord);
            var orders = new HashSet<long>();
            foreach (string file in Directory.EnumerateFiles(JournalPath, "*.json"))
            {
                ct.ThrowIfCancellationRequested();
                if (!IsPrivatePath(file, directory: false)) return false;
                string id = Path.GetFileNameWithoutExtension(file);
                var transaction = await engine.GetTransactionAsync(id, ct);
                if (transaction == null || transaction.TransactionId != id ||
                    transaction.RecoveryOrder is not > 0 || !orders.Add(transaction.RecoveryOrder.Value))
                    return false;
                records.Add(new(engine, transaction));
            }
            return true;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or SecurityException or System.Text.Json.JsonException)
        {
            return false;
        }
    }

    [SupportedOSPlatform("windows")]
    private TransactionEngine Engine(string path, Func<string, FileMode, Stream> writer) =>
        new(catalog, registry, hives, path, createDirectory: false, protectedRecordWriter: writer,
            verifyProtectedRecord: file => IsPrivatePath(file, directory: false), readMachineBinding: ReadMachineBinding,
            userPoliciesOnly: true);

    private string? ReadMachineBinding()
    {
        var raw = registry.GetValue(RegistryHiveType.LocalMachine, @"SOFTWARE\Microsoft\Cryptography", "MachineGuid") as string;
        return Guid.TryParse(raw, out var id) && id != Guid.Empty
            ? Convert.ToHexString(SHA256.HashData(id.ToByteArray()))
            : null;
    }

    private static Stream OpenProtectedRecord(string path, FileMode mode)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        var administrators = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
        var system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        var security = new FileSecurity();
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        security.SetOwner(administrators);
        security.AddAccessRule(new FileSystemAccessRule(administrators, FileSystemRights.FullControl, AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(system, FileSystemRights.FullControl, AccessControlType.Allow));
        return new FileInfo(path).Create(mode, FileSystemRights.Write, FileShare.None, 4096, FileOptions.None, security);
    }

    public static string? CheckPriorRecovery(IRegistryService registry)
    {
        string programData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "WinLab");
        return CheckPriorRecovery(PathPresent,
            [Path.Combine(InstallRoot, "AdministrationTransactions"), Path.Combine(programData, "transactions"),
                Path.Combine(programData, "state.json"), Path.Combine(programData, "Backups")],
            () => registry.KeyExists(RegistryHiveType.LocalMachine, ExpansionEngine.Journal) &&
                registry.GetValueNames(RegistryHiveType.LocalMachine, ExpansionEngine.Journal).Length != 0);
    }

    internal static string? CheckPriorRecovery(Func<string, bool> exists, string[] priorPaths, Func<bool> hasExpansion)
    {
        try
        {
            if (priorPaths.Any(exists))
                return "Histórico legado do WinLab detectado. Preserve os arquivos e use uma estação limpa ou encaminhe a recuperação ao administrador.";
            if (hasExpansion())
                return "Histórico anterior de expansão detectado. Preserve as políticas e encaminhe a revisão ao administrador antes de aplicar.";
            return null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or SecurityException)
        {
            return "Não foi possível verificar se há recuperação legada ou de expansão. A aplicação fica bloqueada.";
        }
    }

    private static bool PathPresent(string path)
    {
        try { _ = File.GetAttributes(path); return true; }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException) { return false; }
    }

    [SupportedOSPlatform("windows")]
    private static bool IsPrivatePath(string path, bool directory)
    {
        var attributes = File.GetAttributes(path);
        if (attributes.HasFlag(FileAttributes.ReparsePoint) || attributes.HasFlag(FileAttributes.Directory) != directory)
            return false;

        var security = directory ? (FileSystemSecurity)new DirectoryInfo(path).GetAccessControl()
            : new FileInfo(path).GetAccessControl();
        return security.AreAccessRulesProtected && IsAdministrativeSid(security.GetOwner(typeof(SecurityIdentifier))?.Value) &&
            security.GetAccessRules(true, true, typeof(SecurityIdentifier)).OfType<FileSystemAccessRule>().All(rule =>
                rule.AccessControlType != AccessControlType.Allow || IsAdministrativeSid(rule.IdentityReference.Value));
    }

    internal static bool IsAdministrativeSid(string? sid) => sid is "S-1-5-32-544" or "S-1-5-18";

    [SupportedOSPlatform("windows")]
    private static bool IsProtectedDirectory(string path)
    {
        try { return Directory.Exists(path) && ExecutorInstallTrust.IsProtectedPath(path); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or SecurityException) { return false; }
    }

    [SupportedOSPlatform("windows")]
    private static void AddRule(DirectorySecurity security, SecurityIdentifier identity, FileSystemRights rights) =>
        security.AddAccessRule(new FileSystemAccessRule(identity, rights, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
            PropagationFlags.None, AccessControlType.Allow));
}
