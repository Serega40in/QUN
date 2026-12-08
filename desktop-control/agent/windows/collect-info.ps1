# Desktop Control — local read-only inventory
# This script only reads local system information. It does not transmit data,
# change settings, install services, or accept remote commands.

$ErrorActionPreference = 'Stop'

$os = Get-CimInstance -ClassName Win32_OperatingSystem
$computer = Get-CimInstance -ClassName Win32_ComputerSystem
$cpu = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1
$uptime = (Get-Date) - $os.LastBootUpTime

$memoryTotalGB = [math]::Round(($computer.TotalPhysicalMemory / 1GB), 2)
$memoryFreeGB = [math]::Round(($os.FreePhysicalMemory * 1KB / 1GB), 2)

$drives = @(
    Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DriveType=3" |
        ForEach-Object {
            [pscustomobject]@{
                name       = $_.DeviceID
                sizeGB     = if ($_.Size) { [math]::Round(($_.Size / 1GB), 2) } else { $null }
                freeGB     = if ($_.FreeSpace) { [math]::Round(($_.FreeSpace / 1GB), 2) } else { $null }
                fileSystem = $_.FileSystem
            }
        }
)

$adapters = @(
    Get-CimInstance -ClassName Win32_NetworkAdapterConfiguration -Filter "IPEnabled=True" |
        ForEach-Object {
            [pscustomobject]@{
                description = $_.Description
                ipAddresses = @($_.IPAddress)
            }
        }
)

$result = [pscustomobject]@{
    product       = 'Desktop Control'
    schemaVersion = 1
    collectedAt   = (Get-Date).ToString('o')
    computer      = [pscustomobject]@{
        name         = $env:COMPUTERNAME
        manufacturer = $computer.Manufacturer
        model        = $computer.Model
        domain       = $computer.Domain
    }
    operatingSystem = [pscustomobject]@{
        caption        = $os.Caption
        version        = $os.Version
        buildNumber    = $os.BuildNumber
        architecture   = $os.OSArchitecture
        lastBoot       = $os.LastBootUpTime.ToString('o')
        uptimeHours    = [math]::Round($uptime.TotalHours, 1)
    }
    processor = [pscustomobject]@{
        name       = $cpu.Name
        logicalCores = $cpu.NumberOfLogicalProcessors
    }
    memory = [pscustomobject]@{
        totalGB = $memoryTotalGB
        freeGB  = $memoryFreeGB
    }
    drives = $drives
    networkAdapters = $adapters
}

$result | ConvertTo-Json -Depth 6
