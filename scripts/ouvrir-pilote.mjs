import { homedir } from 'node:os'
import { join } from 'node:path'
import { consolePilot } from './pilot-console.mjs'

const root=process.platform==='win32' && process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA,'WhisperEcho') : join(homedir(),'.whisper-echo')
await consolePilot(join(root,'profil'))
