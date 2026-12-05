using WinLab.Contracts.Scanning;
using Xunit;

namespace WinLab.NativeTests;

public class InstalledEnvironmentTests
{
    public InstalledEnvironmentTests() => NativeTestHost.RequireAuthorization();

    [Fact]
    public void UpdateStatusAndNetworkShares_SupportNonElevatedReads()
    {
        var update = UpdateChannelInspector.GetStatusSnapshot();
        Assert.StartsWith("0.9.", update.CurrentVersion);

        var network = NetworkShareScanner.Scan();
        Assert.False(network.IsMock);
    }
}
