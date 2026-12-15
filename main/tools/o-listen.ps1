# O's ear on Windows: offline dictation through System.Speech, streamed as JSON lines on stdout.
# Same lines as the Mac helper: {"ready":true}, {"partial":"..."}, {"error":"..."}; stops when stdin closes.
Add-Type -AssemblyName System.Speech
$culture = if ($args.Count -gt 0) { $args[0] } else { (Get-Culture).Name }
try { $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine([System.Globalization.CultureInfo]$culture) }
catch { $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine }
$rec.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
try { $rec.SetInputToDefaultAudioDevice() } catch { Write-Output ('{"error":"no microphone: ' + $_.Exception.Message.Replace('"','') + '"}'); exit 2 }
$text = ''
Register-ObjectEvent -InputObject $rec -EventName SpeechHypothesized -Action {
  $t = ($global:text + ' ' + $EventArgs.Result.Text).Trim()
  Write-Output ('{"partial":"' + $t.Replace('\', '\\').Replace('"', '\"') + '","final":false}')
} | Out-Null
Register-ObjectEvent -InputObject $rec -EventName SpeechRecognized -Action {
  $global:text = ($global:text + ' ' + $EventArgs.Result.Text).Trim()
  Write-Output ('{"partial":"' + $global:text.Replace('\', '\\').Replace('"', '\"') + '","final":false}')
} | Out-Null
$rec.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
Write-Output ('{"ready":true,"onDevice":true,"locale":"' + $rec.RecognizerInfo.Culture.Name + '"}')
while ($null -ne ($line = [Console]::In.ReadLine())) { if ($line.Trim() -eq 'stop') { break } }
$rec.RecognizeAsyncStop()
exit 0
