#requires -version 5.1
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or -not [Environment]::Is64BitProcess) {
    throw 'Execute em um PowerShell de 64 bits no Windows.'
}

function Get-Code([Exception]$Exception) {
    '0x{0:X8}' -f $Exception.HResult
}

# Use the native enrollment and token APIs without requesting identity or tenant fields.
if (-not ('WinLabAccountDiagnostic' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WinLabAccountDiagnostic
{
    [DllImport("netapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    public static extern int NetGetAadJoinInformation(string tenant, out IntPtr info);
    [DllImport("netapi32.dll", ExactSpelling = true)]
    public static extern void NetFreeAadJoinInformation(IntPtr info);
    [DllImport("netapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    public static extern int NetGetJoinInformation(string server, out IntPtr name, out int type);
    [DllImport("netapi32.dll", ExactSpelling = true)]
    public static extern int NetApiBufferFree(IntPtr buffer);
    [DllImport("mdmregistration.dll", ExactSpelling = true)]
    public static extern int IsDeviceRegisteredWithManagement(
        [MarshalAs(UnmanagedType.Bool)] out bool registered, uint length, IntPtr user);
    [DllImport("advapi32.dll", ExactSpelling = true)]
    public static extern bool GetTokenInformation(IntPtr token, int infoClass, out int value,
        int length, out int required);
}
'@
}

function Get-Management {
    $domain = [ordered]@{ state = 'Inconclusive'; code = $null }
    $entra = [ordered]@{ state = 'Inconclusive'; scope = $null; code = $null }
    $mdm = [ordered]@{ state = 'Inconclusive'; code = $null }
    $pointer = [IntPtr]::Zero
    try {
        $kind = 0
        $result = [WinLabAccountDiagnostic]::NetGetJoinInformation($null, [ref]$pointer, [ref]$kind)
        if ($result -ne 0) { $domain.code = $result }
        elseif ($kind -eq 3) { $domain.state = 'Detected' }
        elseif ($kind -in 1, 2) { $domain.state = 'NotDetected' }
        else { $domain.code = 'JOIN_TYPE_UNKNOWN' }
    } catch { $domain.code = Get-Code $_.Exception }
    finally {
        if ($pointer -ne [IntPtr]::Zero) { [void][WinLabAccountDiagnostic]::NetApiBufferFree($pointer) }
    }
    $pointer = [IntPtr]::Zero
    try {
        $result = [WinLabAccountDiagnostic]::NetGetAadJoinInformation($null, [ref]$pointer)
        $entra.hresult = '0x{0:X8}' -f $result
        if ($pointer -eq [IntPtr]::Zero -and $result -in 0, 1) { $entra.state = 'NotDetected' }
        elseif ($result -ne 0) { $entra.code = $entra.hresult }
        else {
            switch ([Runtime.InteropServices.Marshal]::ReadInt32($pointer)) {
                1 { $entra.state = 'Detected'; $entra.scope = 'Machine' }
                2 { $entra.state = 'Detected'; $entra.scope = 'User' }
                default { $entra.code = 'JOIN_TYPE_UNKNOWN' }
            }
        }
    } catch { $entra.code = Get-Code $_.Exception }
    finally {
        if ($pointer -ne [IntPtr]::Zero) { [WinLabAccountDiagnostic]::NetFreeAadJoinInformation($pointer) }
    }
    try {
        $registered = $false
        $result = [WinLabAccountDiagnostic]::IsDeviceRegisteredWithManagement([ref]$registered, 0, [IntPtr]::Zero)
        if ($result -ne 0) { $mdm.code = '0x{0:X8}' -f $result }
        elseif ($registered) { $mdm.state = 'Detected' }
        else { $mdm.state = 'NotDetected' }
    } catch { $mdm.code = Get-Code $_.Exception }
    [ordered]@{ domain = $domain; entra = $entra; mdm = $mdm }
}

function Get-GroupEvidence([string]$Sid, [Collections.Generic.HashSet[string]]$LocalUserSids) {
    try {
        $group = Get-LocalGroup -SID $Sid
        $members = @(Get-LocalGroupMember -Group $group)
        $localUserMemberCount = if ($null -ne $LocalUserSids) {
            @($members | Where-Object { $null -ne $_.SID -and $LocalUserSids.Contains($_.SID.Value) }).Count
        }
        [ordered]@{ state = 'Read'; memberCount = $members.Count; localUserMemberCount = $localUserMemberCount }
    } catch {
        [ordered]@{ state = 'Inconclusive'; code = Get-Code $_.Exception }
    }
}

function Get-Inventory([string]$CurrentSid) {
    $result = [ordered]@{ state = 'Inconclusive'; currentAccountSource = 'Unknown'; sourceCounts = @{} }
    $localUserSids = $null
    try {
        $users = @(Get-LocalUser)
        $userSids = [Collections.Generic.HashSet[string]]::new()
        $result.accountCount = $users.Count
        foreach ($user in $users) {
            $source = [string]$user.PrincipalSource
            if ($source -notin 'Local', 'MicrosoftAccount', 'ActiveDirectory', 'AzureAD') { $source = 'Unknown' }
            $result.sourceCounts[$source] = 1 + [int]$result.sourceCounts[$source]
            [void]$userSids.Add($user.SID.Value)
            if ($user.SID.Value -eq $CurrentSid) { $result.currentAccountSource = $source }
        }
        $localUserSids = $userSids
        $result.state = 'Read'
    } catch {
        $result.code = Get-Code $_.Exception
    }
    $result.administrators = Get-GroupEvidence 'S-1-5-32-544' $localUserSids
    $result.users = Get-GroupEvidence 'S-1-5-32-545' $localUserSids
    $result
}

function Get-Installation {
    $directory = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'WinLab'
    $desktop = Join-Path $directory 'WinLab.Desktop.exe'
    $executor = Join-Path $directory 'WinLab.Executor.exe'
    $result = [ordered]@{
        desktopPresent = Test-Path -LiteralPath $desktop -PathType Leaf
        executorPresent = Test-Path -LiteralPath $executor -PathType Leaf
        innoMetadata = 'NotConfirmed'
        executorDigestMatches = $null
        executorSha256 = $null
    }
    try {
        if ($result.desktopPresent) { $result.desktopVersion = (Get-Item -LiteralPath $desktop).VersionInfo.FileVersion }
        if ($result.executorPresent) {
            $result.executorVersion = (Get-Item -LiteralPath $executor).VersionInfo.FileVersion
            $result.executorSha256 = (Get-FileHash -LiteralPath $executor -Algorithm SHA256).Hash
        }

        $path = 'HKLM:\SOFTWARE\WinLab\DesktopInstallation'
        if (Test-Path -LiteralPath $path) {
            $registered = Get-ItemPropertyValue -LiteralPath $path -Name ExecutorSha256
            if ($registered -match '^[0-9A-Fa-f]{64}$') {
                $result.innoMetadata = 'Present'
                if ($result.executorPresent) { $result.executorDigestMatches = $result.executorSha256 -eq $registered }
            } else { $result.innoMetadata = 'Invalid' }
        } else { $result.innoMetadata = 'Absent' }
    } catch {
        $result.code = Get-Code $_.Exception
    }
    $result
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
try {
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    $type = 0
    $required = 0
    $tokenType = if ([WinLabAccountDiagnostic]::GetTokenInformation($identity.Token, 18, [ref]$type, 4, [ref]$required)) {
        switch ($type) {
            1 { 'Default' }
            2 { 'Full' }
            3 { 'Limited' }
            default { 'Unknown' }
        }
    } else { 'Inconclusive' }

    [ordered]@{
        schemaVersion = 1
        windowsBuild = [Environment]::OSVersion.Version.ToString()
        windowsEdition = (Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').EditionID
        token = [ordered]@{
            type = $tokenType
            isAdministrator = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        }
        management = Get-Management
        inventory = Get-Inventory $identity.User.Value
        installation = Get-Installation
    } | ConvertTo-Json -Depth 5
} finally {
    $identity.Dispose()
}
