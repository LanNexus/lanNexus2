param([Parameter(Mandatory = $true)][string]$Path)
$ErrorActionPreference = 'Stop'
$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
$listener.Start()
[Console]::WriteLine($listener.LocalEndpoint.Port)
try {
  while ($true) {
    $client = $listener.AcceptTcpClient()
    try {
      $network = $client.GetStream()
      $request = New-Object byte[] 4096
      $length = $network.Read($request, 0, $request.Length)
      $text = [System.Text.Encoding]::ASCII.GetString($request, 0, $length)
      if ($text.Contains('checksum.zip')) {
        $body = [System.Text.Encoding]::ASCII.GetBytes('bad checksum')
        $header = [System.Text.Encoding]::ASCII.GetBytes("HTTP/1.1 200 OK`r`nContent-Length: $($body.Length)`r`nConnection: close`r`n`r`n")
        $network.Write($header, 0, $header.Length)
        $network.Write($body, 0, $body.Length)
      } else {
        $file = [System.IO.File]::OpenRead($Path)
        try {
          $range = [regex]::Match($text, '(?im)^Range:\s*bytes=(\d+)-(\d+)\s*$')
          $start = 0L
          $end = $file.Length - 1
          $status = '200 OK'
          $contentRange = ''
          if ($range.Success) {
            $start = [long]$range.Groups[1].Value
            $end = [Math]::Min([long]$range.Groups[2].Value, $end)
            $status = '206 Partial Content'
            $contentRange = "Content-Range: bytes $start-$end/$($file.Length)`r`n"
          }
          $remaining = $end - $start + 1
          $header = [System.Text.Encoding]::ASCII.GetBytes("HTTP/1.1 $status`r`nContent-Length: $remaining`r`n${contentRange}Connection: close`r`n`r`n")
          $network.Write($header, 0, $header.Length)
          $file.Position = $start
          $buffer = New-Object byte[] 65536
          while ($remaining -gt 0) {
            $read = $file.Read($buffer, 0, [int][Math]::Min($buffer.Length, $remaining))
            if ($read -eq 0) { throw [System.IO.IOException]::new('Unexpected fixture EOF') }
            $network.Write($buffer, 0, $read)
            $remaining -= $read
          }
        } finally { $file.Dispose() }
      }
    } catch [System.IO.IOException] {
      [Console]::Error.WriteLine("Fixture connection closed: $($_.Exception.Message)")
    } finally { $client.Dispose() }
  }
} finally { $listener.Stop() }
