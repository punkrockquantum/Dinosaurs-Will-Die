# Installs uv (if missing) and the Account Playbook for the current user. No administrator rights needed.
& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

    $work = Join-Path ([IO.Path]::GetTempPath()) ('playbook-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory $work | Out-Null

    function Get-Verified($Url, $Name, $Sha256) {
        $file = Join-Path $work $Name
        Invoke-WebRequest -UseBasicParsing $Url -OutFile $file
        if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $Sha256) {
            throw "$Name did not match its checksum, so nothing was installed from it. Please try again."
        }
        $file
    }

    try {
        $bin = Join-Path $env:USERPROFILE '.local\bin'
        $found = Get-Command uv -ErrorAction SilentlyContinue
        if ($found) {
            $uv = $found.Source
            Write-Host 'uv is already installed.'
        } elseif (Test-Path "$bin\uv.exe") {
            $uv = "$bin\uv.exe"
            Write-Host 'uv is already installed.'
        } else {
            Write-Host 'Installing uv __UV_VERSION__...'
            $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
            switch ($arch) {
                'AMD64' { $name = 'uv-x86_64-pc-windows-msvc.zip'; $sum = '__SHA_uv-x86_64-pc-windows-msvc.zip__' }
                'ARM64' { $name = 'uv-aarch64-pc-windows-msvc.zip'; $sum = '__SHA_uv-aarch64-pc-windows-msvc.zip__' }
                default { throw "This kind of Windows computer ($arch) is not supported." }
            }
            $zip = Get-Verified "__UV_URL__/$name" $name $sum
            Expand-Archive $zip (Join-Path $work 'uv')
            New-Item -ItemType Directory -Force $bin | Out-Null
            Copy-Item (Join-Path $work 'uv\*.exe') $bin -Force
            $uv = "$bin\uv.exe"
        }

        Write-Host 'Installing the Account Playbook...'
        $wheel = Get-Verified '__URL__/download/__WHEEL__' '__WHEEL__' '__WHEEL_SHA__'
        $locked = Get-Verified '__URL__/download/constraints.txt' 'constraints.txt' '__CONSTRAINTS_SHA__'
        & $uv tool install --force --python 3.12 --constraints $locked $wheel
        if ($LASTEXITCODE -ne 0) { throw 'uv could not install the Playbook. If it is open, close it and try again.' }
        & $uv tool update-shell
        $app = Join-Path (& $uv tool dir --bin) 'playbook.exe'

        $shell = New-Object -ComObject WScript.Shell
        foreach ($folder in 'Desktop', 'Programs') {
            foreach ($item in @(
                @('Account Playbook', 'demo --open', 'Account Playbook (sample data)'),
                @('Playbook Helper', 'helper', 'Connects Claude and other tools to the Playbook in your browser'))) {
                $link = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath($folder)) "$($item[0]).lnk"))
                $link.TargetPath = $app
                $link.Arguments = $item[1]
                $link.WorkingDirectory = $env:USERPROFILE
                $link.Description = $item[2]
                $link.Save()
            }
        }
        Write-Host ''
        Write-Host 'Done. Open "Account Playbook" from your desktop or Start menu at any time.' -ForegroundColor Green
        Write-Host '"Playbook Helper" connects Claude and other tools to the Playbook in your browser.'
        if (-not $env:PLAYBOOK_UNATTENDED) { Start-Process $app 'demo --open' -WorkingDirectory $env:USERPROFILE }
    } finally {
        Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
    }
}
