# Use the same loopback checks as the main launcher.
& node (Join-Path $PSScriptRoot 'scripts/dev-server.mjs')
exit $LASTEXITCODE
