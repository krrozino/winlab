using System;
using System.Security.Cryptography;
using System.Text.Json;
using WinLab.TestIsolation;
using Xunit;

namespace WinLab.Tests;

public sealed class NativeTestAdmissionTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 14, 0, 0, TimeSpan.Zero);
    private static readonly Guid Guest = new("8d635d94-75f3-4cd9-bb43-a1c87e20422a");
    private const string Account = "S-1-5-21-1-2-3-1001";
    private static readonly NativeTestPermit GoodPermit =
        new(NativeTestAdmission.ReadOnlyPurpose, Guest, Account, Now.AddMinutes(-1), Now.AddHours(1));

    [Theory]
    [InlineData("missing-issuer")]
    [InlineData("missing-permit")]
    [InlineData("flag")]
    [InlineData("malformed")]
    [InlineData("foreign-signature")]
    [InlineData("expired")]
    [InlineData("future")]
    [InlineData("wrong-scope")]
    [InlineData("too-long")]
    public void UntrustedGrantStopsBeforeGuestProbe(string scenario)
    {
        using var issuer = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        using var other = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        string? publicKey = scenario == "missing-issuer" ? null : issuer.ExportSubjectPublicKeyInfoPem();
        var approval = scenario switch
        {
            "expired" => GoodPermit with { ExpiresAt = Now },
            "future" => GoodPermit with { IssuedAt = Now.AddSeconds(1) },
            "wrong-scope" => GoodPermit with { Purpose = "another-purpose" },
            "too-long" => GoodPermit with { ExpiresAt = Now.AddHours(9) },
            _ => GoodPermit
        };
        string? permit = scenario switch
        {
            "missing-permit" => null,
            "flag" => "true",
            "malformed" => "invalid.base64",
            _ => Sign(approval, scenario == "foreign-signature" ? other : issuer)
        };
        int probes = 0;

        Assert.False(NativeTestAdmission.IsAuthorized(permit, publicKey, Now, () =>
        {
            probes++;
            return null;
        }));
        Assert.Equal(0, probes);
    }

    [Theory]
    [InlineData("valid", true)]
    [InlineData("unknown", false)]
    [InlineData("probe-error", false)]
    [InlineData("physical", false)]
    [InlineData("elevated", false)]
    [InlineData("another-guest", false)]
    [InlineData("another-account", false)]
    public void SignedGrantStillRequiresTheObservedGuestAndAccount(string scenario, bool expected)
    {
        using var issuer = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        GuestIdentity? Probe() => scenario switch
        {
            "unknown" => null,
            "probe-error" => throw new InvalidOperationException("Synthetic probe failure"),
            "physical" => new(Guest, Account, false, false),
            "elevated" => new(Guest, Account, true, true),
            "another-guest" => new(Guid.Empty, Account, true, false),
            "another-account" => new(Guest, Account + "2", true, false),
            _ => new(Guest, Account, true, false)
        };
        Assert.Equal(expected, NativeTestAdmission.IsAuthorized(
            Sign(GoodPermit, issuer), issuer.ExportSubjectPublicKeyInfoPem(), Now, Probe));
    }

    private static string Sign(NativeTestPermit permit, ECDsa issuer)
    {
        byte[] payload = JsonSerializer.SerializeToUtf8Bytes(permit, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        byte[] signature = issuer.SignData(payload, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
        return $"{Convert.ToBase64String(payload)}.{Convert.ToBase64String(signature)}";
    }
}
