using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.Versioning;
using System.Runtime.InteropServices;
using System.Security.Principal;
using WinLab.Contracts.RegistryServices;
using WinLab.Contracts.Scanning;
using WinLab.Contracts.Transactions;

namespace WinLab.Contracts.Administration;

public sealed class WindowsAdminAccountStore(IRegistryService registry, Func<bool> trustStore) : IAdminAccountStore
{
    public const string RegistryPath = @"SOFTWARE\WinLab\Administration\Accounts";
    public const string RecoveryValue = "RecoverySid";

    public AdminAccountInventory Read()
    {
        if (!OperatingSystem.IsWindows()) return new([], null, false);

        var probe = new WindowsLocalAccountsProbe();
        var (enumerated, users, error) = probe.EnumerateNormalUsers();
        if (!enumerated) return new([], null, false) { Limitations = [error ?? "NetUserEnum indisponível."] };

        var admins = probe.QueryAdminGroupMembers();
        var standard = WindowsAccountPrivilegeHelper.QueryBuiltinGroupMembers(WellKnownSidType.BuiltinUsersSid);
        bool trusted = trustStore();
        string? recoverySid = trusted ? registry.GetValue(RegistryHiveType.LocalMachine, RegistryPath, RecoveryValue) as string : null;
        string? adminGroup = probe.LocalizedAdministratorsGroupName;

        var notes = new List<string>();
        if (!admins.Succeeded)
            notes.Add($"Grupo Administradores (S-1-5-32-544): {admins.Error}");
        if (!standard.Succeeded)
            notes.Add($"Grupo Usuários (S-1-5-32-545): {standard.Error}");
        if (!trusted)
            notes.Add("O registro de papéis e recuperação do WinLab não pôde ser validado. Peça ao administrador para conferir as permissões da instalação.");
        if (recoverySid != null && !AdminRequest.IsLocalSid(recoverySid))
            notes.Add("O SID da recuperação gravado pelo WinLab é inválido. Solicite a revisão da instalação e da configuração de recuperação.");

        var accounts = new List<AdminAccountDto>(users.Count);
        var groupReadErrors = new HashSet<string>(StringComparer.Ordinal);
        foreach (var user in users.OrderBy(account => account.Name, StringComparer.OrdinalIgnoreCase))
        {
            string? sid = ResolveLocalSid(user.Name);
            var direct = new List<string>(2);
            if (admins.Succeeded && sid != null && admins.MemberSids.Contains(sid)) direct.Add(AdminAccountService.AdministratorsGroupSid);
            if (standard.Succeeded && sid != null && standard.MemberSids.Contains(sid)) direct.Add(AdminAccountService.UsersGroupSid);

            var groups = sid == null ? null : probe.QueryUserLocalGroups(user.Name);
            bool isIndirectAdmin = groups?.Succeeded == true && adminGroup != null &&
                groups.GroupNames.Contains(adminGroup, StringComparer.OrdinalIgnoreCase);
            string privilege = sid == null ? "Unknown"
                : direct.Contains(AdminAccountService.AdministratorsGroupSid) || isIndirectAdmin || user.IsPrivilegeAdminFlag || sid.EndsWith("-500", StringComparison.Ordinal)
                    ? "Administrator"
                    : admins.Succeeded && adminGroup != null && (!admins.HasNestedGroupMembers || groups?.Succeeded == true)
                        ? "StandardUser" : "Unknown";
            if (privilege == "Unknown" && groups?.Error is string groupError)
                groupReadErrors.Add(groupError);

            string? registered = trusted && sid != null
                ? registry.GetValue(RegistryHiveType.LocalMachine, RegistryPath, sid) as string : null;
            string role = sid != null && sid == recoverySid ? "Recovery" : registered is "Student" or "Superadmin" ? registered : "Unmanaged";
            bool protectedAccount = privilege != "StandardUser" || role is "Superadmin" or "Recovery" || sid == null ||
                !uint.TryParse(sid[(sid.LastIndexOf('-') + 1)..], out var rid) || rid < 1000;
            accounts.Add(new(user.Name, sid, user.Enabled, role, privilege, protectedAccount, direct)
            {
                IdentitySource = ReadIdentitySource(user.Name)
            });
        }
        var unresolved = accounts.Count(account => account.Sid == null || account.PrivilegeClassification == "Unknown");
        if (unresolved > 0)
            notes.Add($"O Windows não confirmou o SID ou o privilégio de {unresolved} conta(s).");
        notes.AddRange(groupReadErrors.Order(StringComparer.Ordinal));
        return new(accounts, recoverySid, notes.Count == 0) { Limitations = notes };
    }

    [SupportedOSPlatform("windows")]
    public static string? ResolveLocalSid(string name)
    {
        int result = NetUserGetInfo(null, name, 23, out var pointer);
        try
        {
            if (result != 0 || pointer == IntPtr.Zero) return null;
            var info = Marshal.PtrToStructure<LocalUserInfo>(pointer);
            if (info.Sid == IntPtr.Zero) return null;
            string sid = new SecurityIdentifier(info.Sid).Value;
            return AdminRequest.IsLocalSid(sid) ? sid : null;
        }
        finally
        {
            if (pointer != IntPtr.Zero) NetApiBufferFree(pointer);
        }
    }

    [SupportedOSPlatform("windows")]
    private static string ReadIdentitySource(string name)
    {
        int result = NetUserGetInfo(null, name, 24, out var pointer);
        try
        {
            if (result != 0 || pointer == IntPtr.Zero) return "Unknown";
            // Read only the internet-identity flag from USER_INFO_24.
            return Marshal.ReadByte(pointer) != 0 ? "Connected" : "Local";
        }
        finally
        {
            if (pointer != IntPtr.Zero) NetApiBufferFree(pointer);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct LocalUserInfo
    {
        public IntPtr Name;
        public IntPtr FullName;
        public IntPtr Comment;
        public uint Flags;
        public IntPtr Sid;
    }

    [DllImport("netapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int NetUserGetInfo(string? server, string name, uint level, out IntPtr buffer);

    [DllImport("netapi32.dll", ExactSpelling = true)]
    private static extern int NetApiBufferFree(IntPtr buffer);
}
