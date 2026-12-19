# awen_echo_demarrer.ps1 — démarre l'écho unifié AWEN ECHO (panneau + 3 veilleurs), E14.
# Idempotent et partiel : ne lance que ce qui manque. Appelé au démarrage par le raccourci shell:startup.
$ErrorActionPreference = 'SilentlyContinue'
$py = 'C:\Users\inves\AppData\Local\Python\pythoncore-3.14-64\pythonw.exe'
$root = 'C:\Dev\WHISPER-ECHO'
$procs = Get-CimInstance Win32_Process -Filter "Name='pythonw.exe'" | Where-Object { $_.CommandLine -match 'popup-awen-echo|awen_echo_.*_watch|awen_echo_garde_panneau' }

function Lance($motif, $cmd) {
  if (-not ($procs | Where-Object { $_.CommandLine -match $motif })) {
    Start-Process $py $cmd
    "lance: $motif"
  } else { "deja: $motif" }
}

Lance 'awen_multi_agents\.py'   "$root\modules\popup-awen-echo\awen_multi_agents.py"
Lance 'awen_echo_hermes_watch'  "$root\scripts\awen_echo_hermes_watch.py --boucle 30"
Lance 'awen_echo_libellule_watch' "$root\scripts\awen_echo_libellule_watch.py --boucle 30"
Lance 'awen_echo_cline_watch'   "$root\scripts\awen_echo_cline_watch.py --boucle 30"
Lance 'awen_echo_garde_panneau' "$root\scripts\awen_echo_garde_panneau.py --boucle 20"
Start-Sleep -Seconds 2
"--- sante"
& 'C:\Users\inves\AppData\Local\Python\pythoncore-3.14-64\python.exe' "$root\scripts\awen_echo_sante.py"