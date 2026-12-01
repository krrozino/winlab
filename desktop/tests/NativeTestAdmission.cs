using System;
using System.Security.Cryptography;
using System.Text.Json;

namespace WinLab.TestIsolation;

internal sealed record NativeTestPermit(
    string Purpose, Guid GuestId, string AccountSid, DateTimeOffset IssuedAt, DateTimeOffset ExpiresAt);

internal sealed record GuestIdentity(Guid GuestId, string AccountSid, bool IsHyperVGuest, bool IsElevated);

internal static class NativeTestAdmission
{
    internal const string ReadOnlyPurpose = "winlab-native-readonly-v1";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    internal static bool IsAuthorized(
        string? permit, string? issuerPublicKey, DateTimeOffset now, Func<GuestIdentity?> probe)
    {
        // A selector or a copied permit cannot supply its own trust root.
        if (string.IsNullOrWhiteSpace(issuerPublicKey) || string.IsNullOrWhiteSpace(permit) || permit.Length > 8192)
            return false;

        var parts = permit.Split('.');
        if (parts.Length != 2)
            return false;

        try
        {
            byte[] payload = Convert.FromBase64String(parts[0]);
            byte[] signature = Convert.FromBase64String(parts[1]);
            using var issuer = ECDsa.Create();
            issuer.ImportFromPem(issuerPublicKey);
            if (!issuer.VerifyData(payload, signature, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation))
                return false;

            var approval = JsonSerializer.Deserialize<NativeTestPermit>(payload, Json);
            if (approval is null || approval.Purpose != ReadOnlyPurpose || approval.GuestId == Guid.Empty ||
                string.IsNullOrWhiteSpace(approval.AccountSid) || approval.IssuedAt > now ||
                approval.ExpiresAt <= now || approval.ExpiresAt - approval.IssuedAt > TimeSpan.FromHours(8))
                return false;

            var guest = probe();
            return guest is { IsHyperVGuest: true, IsElevated: false } &&
                guest.GuestId == approval.GuestId &&
                string.Equals(guest.AccountSid, approval.AccountSid, StringComparison.Ordinal);
        }
        catch (Exception)
        {
            // Signature, parse, or guest-probe failures must precede native test I/O.
            return false;
        }
    }
}
