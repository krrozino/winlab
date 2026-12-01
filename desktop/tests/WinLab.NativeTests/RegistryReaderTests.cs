using WinLab.Contracts.RegistryServices;
using WinLab.Contracts.Transactions;
using Xunit;

namespace WinLab.NativeTests;

public class RegistryReaderTests
{
    public RegistryReaderTests() => NativeTestHost.RequireAuthorization();

    [Fact]
    public void RegistryReader_PreservesPreexistingFixtureWithoutWriting()
    {
        const string key = @"Software\WinLab\NativeTestFixture";
        const string name = "TestExpandPath";
        const string literal = @"%SystemRoot%\System32\winlab-test.exe";
        var registry = new LiveWindowsRegistryService();

        Assert.Equal(RegistryValueType.ExpandString, registry.GetValueKind(RegistryHiveType.CurrentUser, key, name));
        Assert.Equal(literal, registry.GetValue(RegistryHiveType.CurrentUser, key, name));
        Assert.Equal(literal, registry.SnapshotKey(RegistryHiveType.CurrentUser, key)[name]);
    }
}
