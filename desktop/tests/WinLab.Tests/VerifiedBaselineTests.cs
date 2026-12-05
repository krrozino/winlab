using System;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using WinLab.Contracts;
using WinLab.Contracts.Administration;
using WinLab.Contracts.Policies;
using WinLab.Contracts.RegistryServices;
using WinLab.Contracts.Transactions;
using WinLab.Executor;
using Xunit;

namespace WinLab.Tests;

public sealed class VerifiedBaselineTests : IDisposable
{
    private const string StudentSid = "S-1-5-21-100-200-300-1001";
    private const string OtherSid = "S-1-5-21-100-200-300-1002";
    private const string AdministratorSid = "S-1-5-21-100-200-300-1003";
    private const string WallpaperKey = @"Software\Microsoft\Windows\CurrentVersion\Policies\ActiveDesktop";
    private const string WallpaperValue = "NoChangingWallPaper";
    private const string ChromeKey = @"SOFTWARE\Policies\Google\Chrome";
    private const string FixtureMachine = "SYNTHETIC-MACHINE-A";
    private readonly DirectoryInfo _dir = Directory.CreateTempSubdirectory("winlab-baseline-");
    private readonly InMemoryRegistryService _registry = new();
    private readonly MockUserHiveManager _hives = new();
    private readonly PolicyCatalog _catalog = new(processChecker: _ => false);

    [Fact]
    public async Task ExecutorReturnsOnlyAConfirmedRegistryReceiptForTheExactTarget()
    {
        SetWallpaper(StudentSid, 0);
        SetWallpaper(OtherSid, 9);
        _registry.SetValue(RegistryHiveType.LocalMachine, ChromeKey, "IncognitoModeAvailability", 1);

        var engine = CreateEngine(OpenWrite, _ => true, () => FixtureMachine, userOnly: true);
        var reply = await CreateBaselineAsync(CreateHost(engine));
        Assert.True(reply.Success);
        var data = Assert.IsType<JsonElement>(reply.Data);
        string id = data.GetProperty("transactionId").GetString()!;
        Assert.True(Guid.TryParseExact(id, "D", out _));
        Assert.Equal("UserCatalogRegistry", data.GetProperty("captureScope").GetString());
        Assert.Equal("baseline-request", reply.ReplyToId);
        Assert.False(data.TryGetProperty("appLockerBaselinePath", out _));
        Assert.False(data.TryGetProperty("registryBaselinePath", out _));

        string file = Assert.Single(Directory.GetFiles(_dir.FullName));
        Assert.Equal($"{id}.json.baseline", Path.GetFileName(file));
        var record = JsonSerializer.Deserialize<TransactionDto>(await File.ReadAllTextAsync(file))!;
        Assert.Equal(id, record.TransactionId);
        Assert.Null(record.TargetUserName);
        Assert.Equal(StudentSid, record.TargetUserSid);
        Assert.Equal(FixtureMachine, record.MachineBinding);
        Assert.False(data.TryGetProperty("machineBinding", out _));
        Assert.Equal(data.GetProperty("registryEntryCount").GetInt32(), record.Baseline.Entries.Count);
        Assert.Equal(record.Baseline.Entries.Count, record.RollbackPlan.Count);
        Assert.Empty(record.Actions);
        Assert.DoesNotContain(record.Baseline.Entries, entry => entry.SubKey.Contains(OtherSid));
        var studentEntry = Assert.Single(record.Baseline.Entries, entry => entry.PolicyId == "personalization.wallpaper");
        Assert.Equal(BaselineValueState.Exists, studentEntry.State);
        Assert.Equal(0, Assert.IsType<JsonElement>(studentEntry.OriginalValue).GetInt32());
        Assert.All(record.Baseline.Entries, entry => Assert.Equal(PolicyScope.User, entry.Scope));
        Assert.Empty(await CreateEngine().ListTransactionsAsync());
        Assert.False((await CreateEngine().RollbackTransactionAsync(new() { TransactionId = id })).Success);
        Assert.Equal(0, ReadWallpaper(StudentSid));
        Assert.Equal(9, ReadWallpaper(OtherSid));
    }

    [Theory]
    [InlineData(OtherSid)]
    [InlineData(AdministratorSid)]
    [InlineData("invalid")]
    public async Task ExecutorRejectsMismatchedOrInvalidScope(string requestedSid)
    {
        var reply = await CreateBaselineAsync(CreateHost(CreateEngine()), requestedSid);
        Assert.False(reply.Success);
        Assert.StartsWith("BASELINE_", reply.ErrorCode);
        Assert.Null(reply.Data);
        Assert.Empty(Directory.GetFiles(_dir.FullName));
    }

    [Fact]
    public async Task CaptureFailureDoesNotReplaceLastVerifiedCopy()
    {
        SetWallpaper(StudentSid, 0);
        var host = CreateHost(CreateEngine());
        Assert.True((await CreateBaselineAsync(host)).Success);
        string path = Assert.Single(Directory.GetFiles(_dir.FullName));
        byte[] previous = await File.ReadAllBytesAsync(path);
        _hives.SetUserUninitialized(StudentSid);

        var failed = await CreateBaselineAsync(host);

        Assert.False(failed.Success);
        Assert.Equal("BASELINE_UNVERIFIED", failed.ErrorCode);
        Assert.Equal(path, Assert.Single(Directory.GetFiles(_dir.FullName)));
        Assert.Equal(previous, await File.ReadAllBytesAsync(path));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ExecutorRejectsWriteFailureOrMismatchedReadbackWithoutReplacingPreviousCopy(bool corruptReadback)
    {
        bool fault = false;
        var engine = CreateEngine(
            (path, mode) => fault && !corruptReadback ? throw new IOException("fixture write") : OpenWrite(path, mode),
            path =>
            {
                if (fault && corruptReadback && path.EndsWith(".tmp", StringComparison.Ordinal))
                    File.WriteAllText(path, JsonSerializer.Serialize(new TransactionDto()));
                return true;
            });
        var host = CreateHost(engine);
        Assert.True((await CreateBaselineAsync(host)).Success);
        string previousPath = Assert.Single(Directory.GetFiles(_dir.FullName));
        byte[] previous = await File.ReadAllBytesAsync(previousPath);
        fault = true;

        var failed = await CreateBaselineAsync(host);

        Assert.False(failed.Success);
        Assert.Equal("BASELINE_UNVERIFIED", failed.ErrorCode);
        Assert.Null(failed.Data);
        Assert.Equal(previousPath, Assert.Single(Directory.GetFiles(_dir.FullName)));
        Assert.Equal(previous, await File.ReadAllBytesAsync(previousPath));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ProtectedApplyRequiresCompleteReadableRecoveryBeforeWriting(bool failPublishedRead)
    {
        SetWallpaper(StudentSid, 0);
        var engine = CreateEngine(OpenWrite, path => !path.EndsWith(
            failPublishedRead ? ".000000000002.snapshot" : ".000000000001.snapshot", StringComparison.Ordinal)
            && (failPublishedRead || !path.Contains(".000000000001.snapshot.", StringComparison.Ordinal)));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => engine.ApplyTransactionAsync(WallpaperChange()));
        Assert.Equal(0, ReadWallpaper(StudentSid));
        Assert.Empty(Directory.GetFiles(_dir.FullName, "*.tmp"));
    }

    [Fact]
    public async Task ProtectedApplyRecoversInMemoryAfterJournalFailureAndKeepsBeforeStateOnDisk()
    {
        SetWallpaper(StudentSid, 0);
        int writes = 0;
        var engine = CreateEngine((path, mode) =>
            ++writes >= 4 ? throw new IOException("fixture journal unavailable") : OpenWrite(path, mode), _ => true);

        var result = await engine.ApplyTransactionAsync(WallpaperChange());

        Assert.False(result.Success);
        Assert.Equal(TransactionStatus.RolledBack, result.Status);
        Assert.Contains("histórico não pôde", result.Message);
        Assert.Equal(0, ReadWallpaper(StudentSid));
        var persisted = await engine.GetTransactionAsync("fixture-apply");
        Assert.NotNull(persisted);
        Assert.Equal(TransactionStatus.Applying, persisted.Status);
        Assert.Equal(0, Assert.IsType<JsonElement>(Assert.Single(persisted.Baseline.Entries).OriginalValue).GetInt32());
        Assert.Empty(Directory.GetFiles(_dir.FullName, "*.tmp"));
    }

    [Fact]
    public async Task TornReservationDoesNotHideOrOverwriteAnEarlierRecoverableTransaction()
    {
        SetWallpaper(StudentSid, 0);
        bool failReservation = false;
        var engine = CreateEngine((path, mode) =>
        {
            if (!failReservation) return OpenWrite(path, mode);
            File.WriteAllText(path, "{");
            throw new IOException("fixture torn reservation");
        }, _ => true, () => FixtureMachine, userOnly: true);

        var previous = await engine.ApplyTransactionAsync(CandidateChange(StudentSid));
        Assert.True(previous.Success);
        var before = Directory.GetFiles(_dir.FullName).ToDictionary(path => path, File.ReadAllBytes);
        failReservation = true;
        await Assert.ThrowsAsync<IOException>(() => engine.ApplyTransactionAsync(CandidateChange(StudentSid)));
        Assert.Equal(before.Count, Directory.GetFiles(_dir.FullName).Length);
        foreach (var (path, bytes) in before)
            Assert.Equal(bytes, await File.ReadAllBytesAsync(path));

        var reopened = CreateEngine(OpenWrite, _ => true, () => FixtureMachine, userOnly: true);
        var stored = Assert.Single(await reopened.ListTransactionsAsync());
        Assert.Equal(previous.TransactionId, stored.TransactionId);
        Assert.True((await reopened.RollbackTransactionAsync(new()
        {
            TargetUserSid = StudentSid, TransactionId = stored.TransactionId
        }, confirmCurrent: _ => true)).Success);
        Assert.Equal(0, ReadWallpaper(StudentSid));
    }

    [Fact]
    public async Task ProtectedApplyAndRollbackUseTheOperationSnapshotAfterReopening()
    {
        SetWallpaper(StudentSid, 0);
        var engine = CreateEngine(OpenWrite, _ => true);
        var applied = await engine.ApplyTransactionAsync(WallpaperChange());
        Assert.True(applied.Success);
        Assert.Equal(1, ReadWallpaper(StudentSid));

        var reopened = CreateEngine(OpenWrite, _ => true);
        var restored = await reopened.RollbackTransactionAsync(new()
        {
            TransactionId = applied.TransactionId,
            TargetUserSid = StudentSid
        });
        Assert.True(restored.Success);
        Assert.Equal(0, ReadWallpaper(StudentSid));
    }

    [Fact]
    public async Task CandidateRejectsMachinePoliciesAndMultipleChangesBeforeAnyJournalWrite()
    {
        var engine = CreateEngine(OpenWrite, _ => true, () => FixtureMachine, userOnly: true);
        var machine = CandidateChange(StudentSid);
        machine.Policies = [new() { PolicyId = "browser.chrome.incognito", DesiredState = "Blocked" }];
        var batch = CandidateChange(StudentSid);
        batch.Policies.Add(new() { PolicyId = "personalization.sounds", DesiredState = "Blocked" });

        Assert.False((await engine.ApplyTransactionAsync(machine)).Success);
        Assert.False((await engine.ApplyTransactionAsync(batch)).Success);
        Assert.Empty(Directory.GetFiles(_dir.FullName));
        Assert.False(_registry.ValueExists(RegistryHiveType.LocalMachine, ChromeKey, "IncognitoModeAvailability"));
    }

    [Fact]
    public async Task ProtectedRecoveryRejectsForeignMachineWrongAccountAndOlderChange()
    {
        SetWallpaper(StudentSid, 0);
        string? machine = null;
        var engine = CreateEngine(OpenWrite, _ => true, () => machine, userOnly: true);
        await Assert.ThrowsAsync<InvalidOperationException>(() => engine.ApplyTransactionAsync(CandidateChange(StudentSid)));
        Assert.Empty(Directory.GetFiles(_dir.FullName));
        machine = FixtureMachine;
        var first = await engine.ApplyTransactionAsync(CandidateChange(StudentSid));
        var laterRequest = CandidateChange(StudentSid);
        laterRequest.Policies[0].DesiredState = "NotConfigured";
        var later = await engine.ApplyTransactionAsync(laterRequest);
        Assert.True(first.Success);
        Assert.True(later.Success);

        var records = (await engine.ListTransactionsAsync()).Select(tx => new AdminPolicyRecord(engine, tx)).ToArray();
        var history = new AdminPolicyHistory(records, true);
        bool CheckCurrent(TransactionDto tx) => !RecoveryHistory.HasLaterChange(tx, "personalization.wallpaper", history);

        var stale = await engine.RollbackTransactionAsync(new()
        {
            TransactionId = first.TransactionId, TargetUserSid = StudentSid
        }, confirmCurrent: CheckCurrent);
        Assert.False(stale.Success);
        Assert.False(_registry.ValueExists(RegistryHiveType.Users, $@"{StudentSid}\{WallpaperKey}", WallpaperValue));

        var wrongAccount = await engine.RollbackTransactionAsync(new()
        {
            TransactionId = later.TransactionId, TargetUserSid = OtherSid
        }, confirmCurrent: CheckCurrent);
        Assert.False(wrongAccount.Success);

        machine = "SYNTHETIC-MACHINE-B";
        var copied = await engine.RollbackTransactionAsync(new()
        {
            TransactionId = later.TransactionId, TargetUserSid = StudentSid
        }, confirmCurrent: CheckCurrent);
        Assert.False(copied.Success);
        Assert.False(_registry.ValueExists(RegistryHiveType.Users, $@"{StudentSid}\{WallpaperKey}", WallpaperValue));

        machine = FixtureMachine;
        var reopened = CreateEngine(OpenWrite, _ => true, () => machine, userOnly: true);
        Assert.True((await reopened.RollbackTransactionAsync(new()
        {
            TransactionId = later.TransactionId, TargetUserSid = StudentSid
        }, confirmCurrent: CheckCurrent)).Success);
        Assert.Equal(1, ReadWallpaper(StudentSid));
    }

    [Fact]
    public async Task NativeHistoryAfterReopenReturnsOnlySummariesForValidatedAccount()
    {
        var engine = CreateEngine(OpenWrite, _ => true, () => FixtureMachine, userOnly: true);
        var student = await engine.ApplyTransactionAsync(CandidateChange(StudentSid));
        var other = await engine.ApplyTransactionAsync(CandidateChange(OtherSid));
        Assert.True(student.Success);
        Assert.True(other.Success);
        var reopened = CreateHost(CreateEngine(OpenWrite, _ => true, () => FixtureMachine, userOnly: true));

        var result = await QueryHistoryAsync(reopened, new { targetUserSid = StudentSid });
        Assert.True(result.Success);
        var data = Assert.IsType<JsonElement>(result.Data);
        Assert.Equal("WinLabRegistry", data.GetProperty("recoverySource").GetString());
        var row = Assert.Single(data.GetProperty("transactions").EnumerateArray());
        Assert.Equal(student.TransactionId, row.GetProperty("transactionId").GetString());
        Assert.Equal("personalization.wallpaper", Assert.Single(row.GetProperty("policyIds").EnumerateArray()).GetString());
        Assert.Equal(new[] { "createdAt", "policyIds", "recoverySource", "status", "transactionId", "updatedAt" },
            row.EnumerateObject().Select(property => property.Name).OrderBy(name => name));

        Assert.True((await QueryHistoryAsync(reopened, new { targetUserSid = StudentSid, transactionId = student.TransactionId },
            action: IpcConstants.ActionQueryTransactionStatus)).Success);
        Assert.Equal("TRANSACTION_NOT_FOUND", (await QueryHistoryAsync(reopened,
            new { targetUserSid = StudentSid, transactionId = other.TransactionId }, action: IpcConstants.ActionQueryTransactionStatus)).ErrorCode);
        Assert.Equal("RECOVERY_SCOPE_INVALID", (await QueryHistoryAsync(reopened, new { targetUserSid = AdministratorSid })).ErrorCode);
        Assert.Equal("RECOVERY_SCOPE_INVALID", (await QueryHistoryAsync(reopened, new { targetUserSid = StudentSid, path = "unexpected" })).ErrorCode);
        Assert.Equal("RECOVERY_SCOPE_INVALID", (await QueryHistoryAsync(reopened, new { targetUserSid = StudentSid }, type: "command")).ErrorCode);
    }

    public void Dispose()
    {
        foreach (string file in Directory.GetFiles(_dir.FullName))
            File.Delete(file);
        _dir.Delete();
    }

    private TransactionEngine CreateEngine(Func<string, FileMode, Stream>? writer = null, Func<string, bool>? verify = null,
        Func<string?>? machine = null, bool userOnly = false) =>
        new(_catalog, _registry, _hives, _dir.FullName, protectedRecordWriter: writer, verifyProtectedRecord: verify,
            readMachineBinding: machine, userPoliciesOnly: userOnly);

    private ExecutorHost CreateHost(TransactionEngine engine) =>
        new("unused", "fixture", 0, catalog: _catalog, registry: _registry, hiveManager: _hives,
            engine: engine, baselineAccounts: new TestAccounts());

    private static FileStream OpenWrite(string path, FileMode mode) => new(path, mode, FileAccess.Write, FileShare.None);

    private static async Task<IpcResponse<object>> CreateBaselineAsync(ExecutorHost host, string targetSid = StudentSid)
    {
        var json = JsonSerializer.Serialize(new
        {
            id = "baseline-request",
            type = "command",
            action = IpcConstants.ActionCreateBaseline,
            payload = new { studentUser = "Student-Test", adminUser = "Admin-Test", targetUserSid = targetSid }
        });
        return JsonSerializer.Deserialize<IpcResponse<object>>(await host.ProcessRequestAsync(json))!;
    }

    private static async Task<IpcResponse<object>> QueryHistoryAsync(ExecutorHost host, object payload,
        string action = IpcConstants.ActionQueryRecoveryHistory, string type = "query")
    {
        var json = JsonSerializer.Serialize(new { id = "history-request", type, action, payload });
        var reply = JsonSerializer.Deserialize<IpcResponse<object>>(await host.ProcessRequestAsync(json))!;
        Assert.Equal("history-request", reply.ReplyToId);
        return reply;
    }

    private static ApplyTransactionRequestDto CandidateChange(string sid)
    {
        var request = WallpaperChange();
        request.TransactionId = Guid.NewGuid().ToString("D");
        request.TargetUserSid = sid;
        return request;
    }

    private static ApplyTransactionRequestDto WallpaperChange() => new()
    {
        TransactionId = "fixture-apply",
        TargetUserSid = StudentSid,
        Policies = [new() { PolicyId = "personalization.wallpaper", DesiredState = "Blocked" }]
    };

    private void SetWallpaper(string sid, int value) =>
        _registry.SetValue(RegistryHiveType.Users, $@"{sid}\{WallpaperKey}", WallpaperValue, value);

    private int ReadWallpaper(string sid) =>
        Assert.IsType<int>(_registry.GetValue(RegistryHiveType.Users, $@"{sid}\{WallpaperKey}", WallpaperValue));

    private sealed class TestAccounts : IAdminAccountStore
    {
        public AdminAccountInventory Read() => new(
        [
            new("Student-Test", StudentSid, true, "Student", "StandardUser", false, []),
            new("Other-Test", OtherSid, true, "Student", "StandardUser", false, []),
            new("Admin-Test", AdministratorSid, true, "Recovery", "Administrator", true, [])
        ], AdministratorSid, true);
    }
}
