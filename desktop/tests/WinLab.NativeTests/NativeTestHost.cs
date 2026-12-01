using System;
using System.Runtime.InteropServices;
using System.Security.Principal;
using WinLab.TestIsolation;

namespace WinLab.NativeTests;

internal static class NativeTestHost
{
    // Enable only by a reviewed enrollment of the maintainer's public signing key.
    private static readonly string? ApprovedIssuerPublicKey = null;

    internal static void RequireAuthorization()
    {
        if (!NativeTestAdmission.IsAuthorized(
            Environment.GetEnvironmentVariable("WINLAB_NATIVE_TEST_PERMIT"),
            ApprovedIssuerPublicKey, DateTimeOffset.UtcNow, ProbeGuest))
        {
            throw new InvalidOperationException(
                "WINLAB_NATIVE_TESTS_BLOCKED: valid approval for an isolated Windows x64 guest is required.");
        }
    }

    private static GuestIdentity? ProbeGuest()
    {
        if (!OperatingSystem.IsWindows() || RuntimeInformation.OSArchitecture != Architecture.X64)
            return null;

        var locatorType = Type.GetTypeFromProgID("WbemScripting.SWbemLocator");
        if (locatorType is null || Activator.CreateInstance(locatorType) is not object instance)
            return null;

        dynamic locator = instance;
        dynamic service = locator.ConnectServer(".", @"root\cimv2");
        dynamic records = service.ExecQuery("SELECT UUID, Vendor, Name FROM Win32_ComputerSystemProduct");
        if ((int)records.Count != 1)
            return null;

        foreach (dynamic record in records)
        {
            bool isGuest = string.Equals((string?)record.Vendor, "Microsoft Corporation", StringComparison.Ordinal) &&
                string.Equals((string?)record.Name, "Virtual Machine", StringComparison.Ordinal);
            if (!isGuest || !Guid.TryParse((string?)record.UUID, out Guid guestId) || guestId == Guid.Empty)
                return null;

            using var identity = WindowsIdentity.GetCurrent();
            var principal = new WindowsPrincipal(identity);
            return new GuestIdentity(guestId, identity.User?.Value ?? string.Empty,
                IsHyperVGuest: true, IsElevated: principal.IsInRole(WindowsBuiltInRole.Administrator));
        }

        return null;
    }
}
