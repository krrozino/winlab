using System;
using System.Linq;
using System.Text.Json;
using WinLab.Contracts.Policies;
using WinLab.Contracts.Transactions;

namespace WinLab.Contracts.Administration;

public static class RecoveryHistory
{
    private static readonly IPolicyCatalog Catalog = new PolicyCatalog(includeAdminPermissions: true);
    public static bool TryReadScope(JsonElement root, bool single, out string? targetSid, out string? transactionId)
    {
        targetSid = null;
        transactionId = null;
        if (root.ValueKind != JsonValueKind.Object ||
            !root.TryGetProperty("type", out var type) || type.ValueKind != JsonValueKind.String || type.GetString() != "query" ||
            !root.TryGetProperty("payload", out var payload) || payload.ValueKind != JsonValueKind.Object)
            return false;

        var fields = payload.EnumerateObject().ToArray();
        if (fields.Length != (single ? 2 : 1) ||
            fields.GroupBy(field => field.Name, StringComparer.Ordinal).Any(group => group.Count() != 1))
            return false;
        if (!payload.TryGetProperty("targetUserSid", out var sid) || sid.ValueKind != JsonValueKind.String ||
            !AdminRequest.IsLocalSid(sid.GetString()!))
            return false;
        targetSid = sid.GetString();

        if (!single) return true;
        if (!payload.TryGetProperty("transactionId", out var transaction) || transaction.ValueKind != JsonValueKind.String ||
            !Guid.TryParseExact(transaction.GetString(), "D", out var parsed) || parsed == Guid.Empty)
            return false;

        transactionId = parsed.ToString("D");
        return true;
    }

    public static bool IsStandardTarget(AdminAccountInventory accounts, string targetSid) =>
        accounts.Complete && accounts.Accounts.Count(account => string.Equals(account.Sid, targetSid, StringComparison.Ordinal)) == 1 &&
        accounts.Accounts.Any(account => string.Equals(account.Sid, targetSid, StringComparison.Ordinal) &&
            account is { Enabled: true, Protected: false, PrivilegeClassification: "StandardUser" });

    public static IpcResponse<object> Project(string id, AdminPolicyHistory history, string targetSid, string? transactionId)
    {
        if (!history.Complete) return Unavailable(id);

        var rows = history.Records
            .Where(record => string.Equals(record.Transaction.TargetUserSid, targetSid, StringComparison.Ordinal) &&
                record.Transaction.MachineBinding != null && record.Engine.IsBoundToThisMachine(record.Transaction) &&
                Guid.TryParseExact(record.Transaction.TransactionId, "D", out var txId) && txId != Guid.Empty &&
                (transactionId == null || string.Equals(transactionId, record.Transaction.TransactionId, StringComparison.OrdinalIgnoreCase)))
            .Where(record => record.Transaction.Baseline.Entries.Count != 0 &&
                record.Transaction.Baseline.Entries.All(entry => entry.Scope == PolicyScope.User &&
                    !string.IsNullOrEmpty(entry.PolicyId) && Catalog.GetPolicy(entry.PolicyId)?.Scope == PolicyScope.User))
            .OrderByDescending(record => record.Transaction.RecoveryOrder)
            .ThenByDescending(record => record.Transaction.CreatedAt)
            .Take(transactionId == null ? 50 : 2)
            .Select(record => new
            {
                transactionId = record.Transaction.TransactionId,
                createdAt = record.Transaction.CreatedAt,
                updatedAt = record.Transaction.UpdatedAt,
                status = record.Transaction.Status,
                policyIds = record.Transaction.Baseline.Entries.Select(entry => entry.PolicyId).Distinct().ToArray(),
                recoverySource = "WinLabRegistry"
            }).ToArray();

        if (transactionId == null)
            return IpcResponse<object>.Ok(id, new { recoverySource = "WinLabRegistry", transactions = rows });
        return rows.Length == 1 ? IpcResponse<object>.Ok(id, rows[0])
            : IpcResponse<object>.Fail(id, "Cópia recuperável não encontrada para a conta selecionada.", "TRANSACTION_NOT_FOUND");
    }

    internal static bool HasLaterChange(TransactionDto source, string policyId, AdminPolicyHistory history) =>
        history.Records.Any(record =>
        {
            var transaction = record.Transaction;
            bool laterOrUncertain = source.RecoveryOrder.HasValue
                ? !transaction.RecoveryOrder.HasValue || transaction.RecoveryOrder >= source.RecoveryOrder
                : transaction.CreatedAt >= source.CreatedAt;
            return transaction.TransactionId != source.TransactionId && laterOrUncertain &&
                string.Equals(transaction.TargetUserSid, source.TargetUserSid, StringComparison.Ordinal) &&
                record.Engine.IsBoundToThisMachine(transaction) &&
                transaction.Status is not (TransactionStatus.Pending or TransactionStatus.RolledBack) &&
                transaction.Baseline.Entries.Any(entry => string.Equals(entry.PolicyId, policyId, StringComparison.OrdinalIgnoreCase)) &&
                !transaction.Actions.Any(action => string.Equals(action.PolicyId, policyId, StringComparison.OrdinalIgnoreCase) &&
                    action.Status == "RolledBackAndVerified");
        });

    public static IpcResponse<object> InvalidScope(string id) => IpcResponse<object>.Fail(id,
        "Selecione uma conta padrão local para consultar a recuperação.", "RECOVERY_SCOPE_INVALID");

    public static IpcResponse<object> Unavailable(string id) => IpcResponse<object>.Fail(id,
        "O histórico de recuperação do WinLab não pôde ser confirmado.", "TRANSACTION_HISTORY_UNAVAILABLE");
}
