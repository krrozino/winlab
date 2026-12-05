using System;
using System.Threading.Tasks;
using WinLab.Contracts;
using WinLab.Contracts.Scanning;
using Xunit;

namespace WinLab.NativeTests
{
    public class WindowsScannerTests
    {
        public WindowsScannerTests() => NativeTestHost.RequireAuthorization();

        [Fact]
        public void SystemInfoScanner_ScanWindowsInfo_DoesNotThrowOnCurrentPlatform()
        {
            var scanner = new SystemInfoScanner();
            var info = scanner.ScanWindowsInfo();

            Assert.NotNull(info);
            Assert.False(string.IsNullOrEmpty(info.Caption));
            Assert.False(string.IsNullOrEmpty(info.Version));
            Assert.False(string.IsNullOrEmpty(info.Architecture));
        }

        [Fact]
        public void SystemInfoScanner_ScanDisks_ReturnsAtLeastOneDisk()
        {
            var scanner = new SystemInfoScanner();
            var disks = scanner.ScanDisks();

            Assert.NotNull(disks);
            Assert.NotEmpty(disks);
            Assert.False(string.IsNullOrEmpty(disks[0].Device));
        }

        [Fact]
        public void LocalAccountsScanner_ScanAccounts_DoesNotThrowOnCurrentPlatform()
        {
            var scanner = new LocalAccountsScanner();
            var accounts = scanner.ScanAccounts();

            Assert.NotNull(accounts);
            Assert.NotEmpty(accounts);
            Assert.False(string.IsNullOrEmpty(accounts[0].Name));
        }

        [Fact]
        public void InstalledSoftwareScanner_ScanInstalledSoftware_DoesNotThrowOnCurrentPlatform()
        {
            var scanner = new InstalledSoftwareScanner();
            var apps = scanner.ScanInstalledSoftware();

            Assert.NotNull(apps);
            Assert.NotEmpty(apps);
            Assert.False(string.IsNullOrEmpty(apps[0].DisplayName));
        }

        [Fact]
        public void InstalledSoftwareScanner_ScanCatalogApps_ReturnsCatalogDefinitions()
        {
            var scanner = new InstalledSoftwareScanner();
            var catalog = scanner.ScanCatalogApps();

            Assert.NotNull(catalog);
            Assert.Equal(10, catalog.Count);
            Assert.Contains(catalog, a => a.Id == "chrome");
            Assert.Contains(catalog, a => a.Id == "edge");
            Assert.Contains(catalog, a => a.Id == "word");
            Assert.Contains(catalog, a => a.Id == "vscode");
        }

        [Fact]
        public async Task WindowsScanner_ScanInventoryAsync_OrchestratesFullInventory()
        {
            var scanner = new WindowsScanner();
            var inventory = await scanner.ScanInventoryAsync();

            Assert.NotNull(inventory);
            Assert.False(string.IsNullOrEmpty(inventory.ComputerName));
            Assert.False(string.IsNullOrEmpty(inventory.ScannedAt));
            Assert.NotNull(inventory.Windows);
            Assert.NotNull(inventory.Disks);
            Assert.NotNull(inventory.LocalUsers);
            Assert.NotNull(inventory.InstalledApps);
            Assert.NotNull(inventory.DetectedApps);
            Assert.Equal(false, inventory.IsMock); // Zero-masquerade: real scanner sets IsMock = false
        }

    }
}
