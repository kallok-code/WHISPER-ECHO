# awen_echo_demarrer.ps1 — démarre l'écho unifié AWEN ECHO (panneau + 3 veilleurs), E14.
# Aucune tâche planifiée n'est créée par ce script : à lancer à la main ou via shell:startup (décision Kevin).
$ErrorActionPreference = 'SilentlyContinue'
$py = 'C:\Users\inves\AppData\Local\Python\pythoncore-3.14-64\pythonw.exe'
$root = 'C:\Dev\WHISPER-ECHO'

$deja = Get-CimInstance Win32_Process -Filter "Name='pythonw.exe'" | Where-Object { $_.CommandLine -match 'popup-awen-echo|awen_echo_.*_watch' }
if ($deja) { "AWEN ECHO : déjà en marche ($($deja.Count) processus)."; return }

Start-Process $py "$root\modules\popup-awen-echo\awen_multi_agents.py"
Start-Process $py "$root\scripts\awen_echo_hermes_watch.py --boucle 30"
Start-Process $py "$root\scripts\awen_echo_libellule_watch.py --boucle 30"
Start-Process $py "$root\scripts\awen_echo_cline_watch.py --boucle 30"
Start-Sleep -Seconds 2
"AWEN ECHO : panneau + 3 veilleurs lancés."

# Vérification de santé (V2)
& 'C:\Users\inves\AppData\Local\Python\pythoncore-3.14-64\python.exe' "$root\scripts\awen_echo_sante.py"
