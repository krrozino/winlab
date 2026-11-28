using System;
using System.Text.Json;
using WinLab.Contracts;
using WinLab.Contracts.Administration;
using Xunit;

namespace WinLab.Tests;

public class AdminCenterContractTests
{
    [Theory]
    [InlineData("admin.accounts.query", false)]
    [InlineData("admin.accounts.preview", false)]
    [InlineData("admin.accounts.apply", true)]
    [InlineData("admin.diagnostics.query", false)]
    [InlineData("admin.permissions.query", false)]
    [InlineData("admin.permissions.preview", false)]
    [InlineData("admin.permissions.apply", true)]
    public void AdministrationActionsAreAllowlistedWithExplicitOperationType(string action, bool mutation)
    {
        Assert.Contains(action, IpcConstants.AllowedActions);
        Assert.True(AdminActions.Contains(action));
        Assert.Equal(mutation, AdminActions.IsMutation(action));
    }

    [Fact]
    public void PreviewPublishesObservedAndProposedAccountWithRevision()
    {
        var before = new AdminAccountDto("aluno", "S-1-5-21-1-2-3-1001", true, "Student", "StandardUser", false, []);
        var preview = new AdminAccountPreviewDto(new string('A', 64), "Machine", before,
            before with { Enabled = false }, true, []);

        var json = JsonSerializer.SerializeToElement(preview, new JsonSerializerOptions(JsonSerializerDefaults.Web));

        Assert.True(json.GetProperty("before").GetProperty("enabled").GetBoolean());
        Assert.False(json.GetProperty("after").GetProperty("enabled").GetBoolean());
        Assert.Equal(64, json.GetProperty("revision").GetString()?.Length);
        Assert.False(json.TryGetProperty("password", out _));
    }

    [Theory]
    [InlineData("""{"operation":"Create","name":"aluno","role":"Student","password":"fixture"}""")]
    [InlineData("""{"operation":"SetEnabled","sid":"S-1-5-21-1-2-3-1001","enabled":true,"enabled":false}""")]
    [InlineData("""{"operation":"SetEnabled","sid":"S-1-5-21-1-2-3-4294967296","enabled":false}""")]
    public void AccountPreviewRejectsCredentialsDuplicateFieldsAndInvalidSids(string payload)
    {
        using var document = JsonDocument.Parse($$"""{"type":"query","payload":{{payload}}}""");

        Assert.Throws<ArgumentException>(() => AdminRequest.Parse(AdminActions.AccountsPreview, document.RootElement));
    }

    [Fact]
    public void AccountReadCanRequestUacWithoutAddingElevationToThePlan()
    {
        using var query = JsonDocument.Parse("""{"type":"query","payload":{"elevatedRead":true}}""");
        Assert.True(AdminRequest.Parse(AdminActions.AccountsQuery, query.RootElement).ElevatedRead);
        using var preview = JsonDocument.Parse("""
            {"type":"query","payload":{"operation":"Create","name":"aluno","role":"Student","elevatedRead":true}}
            """);
        var read = AdminRequest.Parse(AdminActions.AccountsPreview, preview.RootElement);
        Assert.True(read.ElevatedRead);
        Assert.Equal(new AdminAccountPlan("Create", "aluno", "Student"), read.AccountPlan);
    }

    [Theory]
    [InlineData("""{"type":"query","payload":{"elevatedRead":"true"}}""")]
    [InlineData("""{"type":"query","payload":{"elevatedRead":true,"password":"fixture"}}""")]
    public void AccountReadRejectsInvalidElevationAndCredentials(string json)
    {
        using var document = JsonDocument.Parse(json);
        Assert.Throws<ArgumentException>(() => AdminRequest.Parse(AdminActions.AccountsQuery, document.RootElement));
    }

    [Fact]
    public void PermissionPreviewCanRequestElevatedReadsWithoutChangingTheMutationPlan()
    {
        using var document = JsonDocument.Parse("""
            {"type":"query","payload":{"permissionId":"system.task_manager","intent":"Block",
             "targetUserSid":"S-1-5-21-1-2-3-1001","elevatedRead":true}}
            """);
        var request = AdminRequest.Parse(AdminActions.PermissionsPreview, document.RootElement);

        Assert.True(request.ElevatedRead);
        Assert.Equal("S-1-5-21-1-2-3-1001", request.PermissionPlan?.TargetUserSid);
    }
}
