using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using WinLab.Contracts.Administration;
using Xunit;

namespace WinLab.Tests;

public class AdminAccountsTests
{
    private const string RecoverySid = "S-1-5-21-1-2-3-1001";
    private const string StudentSid = "S-1-5-21-1-2-3-1002";
    private static readonly AdminManagementDto Standalone = new("NotDetected", "NotDetected", "NotDetected", "NotDetected");
    private static string Credential => new('x', 12);

    [Fact]
    public void RefusesToChangeAnAdministratorEvenWithARecoveryAccount()
    {
        var store = new AccountStore { RecoverySid = RecoverySid };
        var plan = new AdminAccountPlan("SetEnabled", Sid: RecoverySid, Enabled: false);
        var service = Service(store);

        Assert.False(service.Preview(plan, true).CanApply);
        Assert.Throws<InvalidOperationException>(() => service.Apply(plan, "", null));
        Assert.True(store.Accounts[0].Enabled);
    }

    [Fact]
    public void SuperadminCreationRequiresAnIndependentEnabledRecoveryAccount()
    {
        var store = new AccountStore();
        var service = Service(store);
        var plan = new AdminAccountPlan("Create", "gestor", "Superadmin");

        Assert.False(service.Preview(plan, true).CanApply);
        Assert.Throws<InvalidOperationException>(() => service.Apply(plan, "", Credential));
        Assert.Single(store.Accounts);
    }

    [Fact]
    public void RecoveryDesignationRequiresSuccessfulLocalLogon()
    {
        var store = new AccountStore { CanLogOn = false };
        var service = Service(store);
        var plan = new AdminAccountPlan("ProtectRecovery", Sid: RecoverySid);
        var before = service.Preview(plan, true);

        Assert.True(before.CanApply);
        Assert.Throws<InvalidOperationException>(() => service.Apply(plan, before.Revision, Credential));
        Assert.Null(store.RecoverySid);
    }

    [Fact]
    public void NewAccountRemainsDisabledWhenMembershipCannotBeVerified()
    {
        var store = new AccountStore { ConfirmGroups = false };
        var service = Service(store);
        var plan = new AdminAccountPlan("Create", "aluno", "Student");

        var preview = service.Preview(plan, true);
        Assert.Throws<InvalidOperationException>(() => service.Apply(plan, preview.Revision, Credential));
        Assert.False(Assert.Single(store.Accounts, account => account.Sid == StudentSid).Enabled);
        Assert.False(store.EnabledNewAccount);
    }

    [Fact]
    public void SuccessfulStudentCreationReportsObservedSidAndMembership()
    {
        var store = new AccountStore();
        var service = Service(store);
        var plan = new AdminAccountPlan("Create", "aluno", "Student");

        var result = service.Apply(plan, service.Preview(plan, true).Revision, Credential);

        Assert.Equal(StudentSid, result.Account.Sid);
        Assert.Contains(AdminAccountService.UsersGroupSid, result.Account.GroupSids);
        Assert.True(result.Account.Enabled);
    }

    [Fact]
    public void StalePreviewDoesNotChangeAccount()
    {
        var store = new AccountStore();
        var service = Service(store);
        var plan = new AdminAccountPlan("Create", "aluno", "Student");
        var preview = service.Preview(plan, true);

        store.Accounts.Add(new("aluno", StudentSid, true, "Unmanaged", "StandardUser", true, []));

        Assert.Throws<InvalidOperationException>(() => service.Apply(plan, preview.Revision, Credential));
        Assert.True(store.Accounts[1].Enabled);
    }

    [Fact]
    public void InstitutionalManagementPreventsAccountChanges()
    {
        var store = new AccountStore();
        var service = new AdminAccountService(store, () => Standalone with { Status = "Inconclusive" });
        var plan = new AdminAccountPlan("Create", "aluno", "Student");

        Assert.False(service.Preview(plan, true).CanApply);
        Assert.Throws<InvalidOperationException>(() => service.Apply(plan, "", Credential));
    }

    [Theory]
    [InlineData(0, null, "NotDetected", null, null)]
    [InlineData(1, null, "NotDetected", null, null)]
    [InlineData(0, 1, "Detected", "Machine", null)]
    [InlineData(0, 2, "Detected", "User", null)]
    [InlineData(0, 0, "Inconclusive", null, "JOIN_TYPE_UNKNOWN")]
    [InlineData(1, 2, "Inconclusive", null, "HRESULT 0x00000001")]
    [InlineData(2, null, "Inconclusive", null, "HRESULT 0x00000002")]
    [InlineData(unchecked((int)0x80070005), null, "Inconclusive", null, "HRESULT 0x80070005")]
    public void EntraProbeRequiresAnExpectedResultAndJoinBuffer(
        int result, int? joinType, string state, string? scope, string? diagnosticCode)
    {
        IntPtr buffer = IntPtr.Zero;
        try
        {
            if (joinType is int type)
            {
                buffer = Marshal.AllocHGlobal(sizeof(int));
                Marshal.WriteInt32(buffer, type);
            }

            Assert.Equal((state, scope, diagnosticCode), WindowsAdminDiagnostics.InterpretEntraJoinResult(result, buffer));
        }
        finally
        {
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
        }
    }

    [Theory]
    [InlineData("Student", "HRESULT 0x80070005")]
    [InlineData("Superadmin", "API_ENTRY_UNAVAILABLE")]
    [InlineData("Student", "JOIN_TYPE_UNKNOWN")]
    public void InconclusiveEntraExplainsTheBlockWithoutAllowingWrites(string role, string diagnosticCode)
    {
        var store = new AccountStore { RecoverySid = RecoverySid };
        var service = new AdminAccountService(store, () => Standalone with
        {
            Status = "Inconclusive", Entra = "Inconclusive", EntraDiagnosticCode = diagnosticCode
        });
        var plan = new AdminAccountPlan("Create", "nova-conta", role);
        var query = service.Query(true);
        var preview = service.Preview(plan, true);

        Assert.False(query.CanWrite);
        Assert.False(preview.CanApply);
        Assert.Contains(query.Limitations, note => note.Contains($"Entra ID ({diagnosticCode})", StringComparison.Ordinal));
        Assert.Contains(preview.Limitations, note => note.Contains($"Entra ID ({diagnosticCode})", StringComparison.Ordinal));
        Assert.Throws<InvalidOperationException>(() => service.Apply(plan, preview.Revision, Credential));
        Assert.Single(store.Accounts);
    }

    [Fact]
    public void AccountQueryDistinguishesAnAuthorizationBlockFromAnEntraBlock()
    {
        var service = Service(new AccountStore());
        var query = service.Query(false);

        Assert.False(query.CanWrite);
        Assert.Contains(query.Limitations, note => note.Contains("autorização administrativa", StringComparison.Ordinal));
        Assert.DoesNotContain(query.Limitations, note => note.Contains("Entra ID", StringComparison.Ordinal));
        Assert.True(service.Query(true).CanWrite);
    }

    [Fact]
    public void StudentCannotBeDisabledWhenRecoveryIsUnavailable()
    {
        var store = new AccountStore();
        store.Accounts.Add(new("aluno", StudentSid, true, "Student", "StandardUser", false, [AdminAccountService.UsersGroupSid]));
        var service = Service(store);
        var plan = new AdminAccountPlan("SetEnabled", Sid: StudentSid, Enabled: false);

        Assert.False(service.Preview(plan, true).CanApply);
        Assert.True(store.Accounts[1].Enabled);
    }

    [Theory]
    [InlineData(4, "Student")]
    [InlineData(5, "Student")]
    [InlineData(6, "Superadmin")]
    [InlineData(127, "Superadmin")]
    public void CreationPassesAValidCredentialVerbatimToTheWindowsWriter(int length, string role)
    {
        var store = new AccountStore { RecoverySid = RecoverySid };
        var service = Service(store);
        var plan = new AdminAccountPlan("Create", "conta-nova", role);
        string password = " ç? " + new string('x', length - 4);

        var result = service.Apply(plan, service.Preview(plan, true).Revision, password);

        Assert.True(result.Account.Enabled);
        Assert.Equal(role, result.Account.Role);
        Assert.Equal(password, store.LastCredential);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(128)]
    public void CreationRejectsInvalidLengthBeforeCallingTheWindowsWriter(int length)
    {
        var store = new AccountStore();
        var service = Service(store);
        var plan = new AdminAccountPlan("Create", "aluno", "Student");

        Assert.Throws<ArgumentException>(() => service.Apply(plan, service.Preview(plan, true).Revision, new string('x', length)));
        Assert.Null(store.LastCredential);
    }

    [Fact]
    public void CreationRejectsNullCharactersAndRecoveryUsesItsOwnMinimum()
    {
        var store = new AccountStore();
        var service = Service(store);
        var create = new AdminAccountPlan("Create", "aluno", "Student");
        Assert.Throws<ArgumentException>(() => service.Apply(create, service.Preview(create, true).Revision, "abc\0"));

        var recovery = new AdminAccountPlan("ProtectRecovery", Sid: RecoverySid);
        var result = service.Apply(recovery, service.Preview(recovery, true).Revision, "a1");

        Assert.Equal("Recovery", result.Account.Role);
        Assert.Equal("a1", store.LastCredential);
    }

    [Fact]
    public void IncompleteInventoryCanBeCheckedUnderUacButCannotAuthorizeChanges()
    {
        var store = new AccountStore { InventoryComplete = false };
        var service = Service(store);

        var query = service.Query(true);
        Assert.True(query.CanCheckUnderUac);
        Assert.False(query.CanWrite);
        Assert.False(service.Query(false).CanCheckUnderUac);

        var institutional = new AdminAccountService(store, () => Standalone with { Status = "Detected", Domain = "Detected" });
        Assert.False(institutional.Query(true).CanCheckUnderUac);
        var workplace = new AdminAccountService(store, () => Standalone with { Status = "Inconclusive", Entra = "Detected", EntraScope = "User" });
        Assert.False(workplace.Query(true).CanCheckUnderUac);
    }

    [Fact]
    public void PasswordPolicyFailureReturnsTheNativeCodeWithoutRecordingAnAccount()
    {
        var store = new AccountStore { CreateErrorCode = 2245 };
        var service = Service(store);
        var plan = new AdminAccountPlan("Create", "aluno", "Student");

        var error = Assert.Throws<AccountNativeException>(() => service.Apply(plan, service.Preview(plan, true).Revision, "abc1"));

        Assert.Equal("WINDOWS_PASSWORD_POLICY", error.ErrorCode);
        Assert.Contains("2245", error.Message);
        Assert.DoesNotContain("abc1", error.Message);
        Assert.Single(store.Accounts);
    }

    private static AdminAccountService Service(AccountStore store) => new(store, () => Standalone);

    private sealed class AccountStore : IAdminAccountStore, IAdminAccountWriter
    {
        public List<AdminAccountDto> Accounts { get; } =
            [new("recuperacao", AdminAccountsTests.RecoverySid, true, "Unmanaged", "Administrator", true, [AdminAccountService.AdministratorsGroupSid])];
        public string? RecoverySid { get; set; }
        public bool ConfirmGroups { get; init; } = true;
        public bool CanLogOn { get; init; } = true;
        public bool EnabledNewAccount { get; private set; }
        public bool InventoryComplete { get; init; } = true;
        public int? CreateErrorCode { get; init; }
        public string? LastCredential { get; private set; }

        public AdminAccountInventory Read() => new(Accounts.ToArray(), RecoverySid, InventoryComplete);

        public AdminAccountDto CreateDisabled(string name, string password)
        {
            if (CreateErrorCode is int code) throw new AccountNativeException("criar a conta desabilitada", code);
            LastCredential = password;
            var account = new AdminAccountDto(name, StudentSid, false, "Unmanaged", "StandardUser", true, []);
            Accounts.Add(account);
            return account;
        }

        public void AddGroup(AdminAccountDto account, string groupSid)
        {
            if (ConfirmGroups)
                Update(account, old => old with { GroupSids = [groupSid], PrivilegeClassification =
                    groupSid == AdminAccountService.AdministratorsGroupSid ? "Administrator" : "StandardUser" });
        }

        public void SetEnabled(AdminAccountDto account, bool enabled)
        {
            EnabledNewAccount |= account.Sid == StudentSid && enabled;
            Update(account, old => old with { Enabled = enabled });
        }

        public void SetStudentEnabled(AdminAccountDto account, bool enabled) => SetEnabled(account, enabled);

        public void QuarantineCreatedAccount(AdminAccountDto account) =>
            Update(account, old => old with { Enabled = false, Role = "Unmanaged", Protected = true });
        public bool VerifyLocalLogon(AdminAccountDto account, string password)
        {
            LastCredential = password;
            return CanLogOn;
        }
        public void RecordRecovery(string sid)
        {
            RecoverySid = sid;
            Update(Accounts.First(x => x.Sid == sid), old => old with { Role = "Recovery" });
        }

        public void RecordRole(string sid, string role) => Update(Accounts.First(x => x.Sid == sid),
            old => old with { Role = role, Protected = role != "Student" });

        private void Update(AdminAccountDto account, Func<AdminAccountDto, AdminAccountDto> change)
        {
            int index = Accounts.FindIndex(x => x.Sid == account.Sid);
            Accounts[index] = change(Accounts[index]);
        }
    }
}
