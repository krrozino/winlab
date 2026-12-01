using System;
using System.Text.Json;
using WinLab.Contracts;
using Xunit;

namespace WinLab.Tests
{
    public class WindowsScannerTests
    {
        [Fact]
        public void WindowsInfoDto_JsonSerialization_PreservesAllMilestone2Fields()
        {
            var dto = new WindowsInfoDto
            {
                Caption = "Windows 11 Pro",
                Version = "10.0.26100.1742",
                BuildNumber = "26100",
                Architecture = "64 bits",
                Edition = "Professional",
                DisplayVersion = "24H2",
                Ubr = 1742,
                Is64Bit = true,
                TpmPresent = true,
                TpmVersion = "2.0",
                SecureBootEnabled = true
            };

            string json = JsonSerializer.Serialize(dto);
            var deserialized = JsonSerializer.Deserialize<WindowsInfoDto>(json);

            Assert.NotNull(deserialized);
            Assert.Equal("Windows 11 Pro", deserialized.Caption);
            Assert.Equal("10.0.26100.1742", deserialized.Version);
            Assert.Equal("26100", deserialized.BuildNumber);
            Assert.Equal("64 bits", deserialized.Architecture);
            Assert.Equal("Professional", deserialized.Edition);
            Assert.Equal("24H2", deserialized.DisplayVersion);
            Assert.Equal(1742, deserialized.Ubr);
            Assert.True(deserialized.Is64Bit);
            Assert.True(deserialized.TpmPresent);
            Assert.Equal("2.0", deserialized.TpmVersion);
            Assert.True(deserialized.SecureBootEnabled);
        }

        [Fact]
        public void InstalledAppDto_JsonSerialization_PreservesInstallLocationAndIsAppx()
        {
            var dto = new InstalledAppDto
            {
                DisplayName = "Visual Studio Code",
                DisplayVersion = "1.95.0",
                Publisher = "Microsoft Corporation",
                InstallLocation = @"C:\Program Files\Microsoft VS Code",
                IsAppx = false
            };

            string json = JsonSerializer.Serialize(dto);
            var deserialized = JsonSerializer.Deserialize<InstalledAppDto>(json);

            Assert.NotNull(deserialized);
            Assert.Equal("Visual Studio Code", deserialized.DisplayName);
            Assert.Equal(@"C:\Program Files\Microsoft VS Code", deserialized.InstallLocation);
            Assert.False(deserialized.IsAppx);
        }
    }
}
