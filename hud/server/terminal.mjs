/**
 * open_terminal: the rare thing that truly needs an interactive terminal (a CLI login that hops to
 * the browser) is opened by Jarvis himself, in a real terminal window, with the command already
 * running in the Jarvis folder. The user is never asked to open a terminal or to type a command.
 *
 * Only actions from the fixed list below can run. The brain names an action, never a command, so
 * nothing it read (a mail, a web page) can smuggle a command in. The only variable part is the
 * Jarvis folder, which is quoted for each platform:
 *
 *   macOS    osascript tells Terminal to `do script` the line. The line is passed to the AppleScript
 *            as an argument (`on run argv`), so it is never spliced into AppleScript source; the
 *            folder is single-quoted for the shell ('\'' for a quote inside).
 *   Windows  a new PowerShell window (`-NoExit`, its own console because it is detached) with the
 *            script as -EncodedCommand (UTF-16LE base64): no quoting by cmd or PowerShell at all.
 *            The folder is the working directory of the process, not part of the script.
 *   Linux    x-terminal-emulator, gnome-terminal, konsole or xterm, whichever exists, with the
 *            folder as the working directory and `sh -c` running the fixed line.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { posix } from 'node:path'
import { REPO, agentEnv, findBin } from './util.mjs'

/**
 * The known actions: what runs (per platform), what the window is for and the one sentence Jarvis
 * says about what the user will see there.
 */
export const TERMINAL_ACTIONS = {
  claude_login: {
    title: 'Prihlásenie do Claude',
    bin: 'claude',
    run: { posix: 'claude auth login', win: 'claude auth login' },
    say: 'Otvoril som okno s prihlásením do Claude. Otvorí sa aj prehliadač, tam kliknite Povoliť, a potom okno pokojne zavrite.',
  },
  codex_login: {
    title: 'Prihlásenie do ChatGPT',
    bin: 'codex',
    run: { posix: 'codex login', win: 'codex login' },
    say: 'Otvoril som okno s prihlásením do ChatGPT. V prehliadači sa prihláste účtom s predplatným a potom okno zavrite.',
  },
  antigravity_login: {
    title: 'Prihlásenie do Antigravity',
    bin: 'node',
    run: { posix: 'node scripts/antigravity.mjs login', win: 'node scripts/antigravity.mjs login' },
    say: 'Otvoril som okno s prihlásením do Antigravity. V prehliadači sa prihláste účtom Google a potom okno zavrite.',
  },
  garmin_login: {
    title: 'Prihlásenie do Garminu v termináli',
    bin: 'node',
    run: { posix: 'node scripts/garmin.mjs login', win: 'node scripts/garmin.mjs login' },
    say: 'Otvoril som okno s prihlásením do Garminu. Napíšte tam e-mail, heslo a stlačte Enter, heslo sa pri písaní nezobrazuje.',
  },
  doctor: {
    title: 'Kontrola počítača',
    bin: 'node',
    run: { posix: 'node scripts/doctor.mjs', win: 'node scripts/doctor.mjs' },
    say: 'Otvoril som okno s kontrolou počítača. Nič tam písať netreba, len si prečítajte, čo svieti.',
  },
  apple_tools: {
    title: 'Nástroje pre vývojárov od Apple',
    run: { posix: 'xcode-select --install', win: null },
    platforms: ['darwin'],
    say: 'Otvoril som inštaláciu nástrojov od Apple. V okne, ktoré vyskočí, kliknite Inštalovať a počkajte, kým dobehne.',
  },
}

/** A folder for a POSIX shell: single quotes, a quote inside becomes '\''. */
export const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`

/**
 * The programs of the fixed actions by their full path. A new terminal window does not always know
 * where they are: on Windows it inherits the PATH Jarvis was started with, which often does not
 * have the folder Claude or Codex was installed into a moment ago, and the window then only says
 * that `claude` is not recognised. Jarvis starts the very program he runs himself.
 */
export function programPath(name, env = process.env) {
  if (name === 'node') return process.execPath
  if (name === 'claude') return findBin('claude', { override: env.JARVIS_CLAUDE_BIN })
  if (name === 'codex') return findBin('codex', { override: env.JARVIS_CODEX_BIN })
  return null
}

/** The line that runs in the window: the action's own, with its program replaced by the full path when `find` knows it. */
function commandLine(a, platform, find) {
  const line = platform === 'win32' ? a.run.win : a.run.posix
  const full = a.bin && find && line.startsWith(`${a.bin} `) ? find(a.bin) : null
  if (!full) return line
  const rest = line.slice(a.bin.length)
  // PowerShell: the call operator with the path in single quotes (a quote inside is doubled).
  return platform === 'win32' ? `& '${String(full).replace(/'/g, "''")}'${rest}` : `${shQuote(full)}${rest}`
}

/**
 * The first line of every window on Windows: the window brings itself to the front. Windows lets a
 * program started in the background open its window only behind the active one, and Jarvis in his
 * own window covers the whole screen, so the login waited out of sight. A short Alt tap lifts that
 * lock (the usual way around it), then the console window is restored and put in front. Any failure
 * is ignored: the window then simply stays where Windows put it.
 */
export const WIN_FRONT = "try { Add-Type -Namespace JarvisWin -Name Front -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern System.IntPtr GetConsoleWindow(); [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(System.IntPtr h); [DllImport(\"user32.dll\")] public static extern bool ShowWindow(System.IntPtr h, int n); [DllImport(\"user32.dll\")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);'; $jw = [JarvisWin.Front]::GetConsoleWindow(); [JarvisWin.Front]::keybd_event(0x12, 0, 0, [System.UIntPtr]::Zero); [JarvisWin.Front]::keybd_event(0x12, 0, 2, [System.UIntPtr]::Zero); [void][JarvisWin.Front]::ShowWindow($jw, 9); [void][JarvisWin.Front]::SetForegroundWindow($jw) } catch {}"

/** PowerShell's -EncodedCommand: the script as UTF-16LE in base64. */
export const psEncode = (script) => Buffer.from(String(script), 'utf16le').toString('base64')

const LINUX_TERMINALS = ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm']

function findLinuxTerminal(exists) {
  for (const name of LINUX_TERMINALS) for (const dir of ['/usr/bin', '/usr/local/bin', '/bin']) if (exists(posix.join(dir, name))) return posix.join(dir, name)
  return null
}

/**
 * How to open the window, without opening it: { ok, bin, args, options, action } or { ok: false, error }.
 * Pure apart from looking for a Linux terminal, so tests can check every platform.
 */
export function terminalLaunch(action, { platform = process.platform, repo = REPO, env = process.env, exists = existsSync, find = null, childEnv = null } = {}) {
  const a = Object.hasOwn(TERMINAL_ACTIONS, String(action)) ? TERMINAL_ACTIONS[action] : null
  if (!a) return { ok: false, error: `neznáma akcia ${JSON.stringify(action)}, povolené: ${Object.keys(TERMINAL_ACTIONS).join(', ')}` }
  if (a.platforms && !a.platforms.includes(platform)) return { ok: false, error: `${a.title} na tomto systéme netreba` }
  const title = a.title
  if (platform === 'darwin') {
    const line = `cd ${shQuote(repo)} && clear && ${commandLine(a, platform, find)}`
    const script = ['on run argv', 'tell application "Terminal"', 'activate', 'do script (item 1 of argv)', 'end tell', 'end run']
    return { ok: true, action, title, bin: '/usr/bin/osascript', args: [...script.flatMap((l) => ['-e', l]), '--', line], options: { stdio: 'ignore' } }
  }
  if (platform === 'win32') {
    const sys32 = `${env.SystemRoot || 'C:\\Windows'}\\System32`
    const ps = `${WIN_FRONT}; $Host.UI.RawUI.WindowTitle = '${title.replace(/'/g, "''")}'; ${commandLine(a, platform, find)}`
    return {
      ok: true,
      action,
      title,
      bin: `${sys32}\\WindowsPowerShell\\v1.0\\powershell.exe`,
      args: ['-NoExit', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', psEncode(ps)],
      // detached: a console program gets its own new console window; windowsHide false so it shows.
      // The window inherits the environment it is given: without the marks of the Claude session Jarvis was started from.
      options: { cwd: repo, detached: true, stdio: 'ignore', windowsHide: false, ...(childEnv ? { env: childEnv } : {}) },
    }
  }
  const term = findLinuxTerminal(exists)
  if (!term) return { ok: false, error: 'v tomto počítači som nenašiel program terminálu' }
  const shLine = `${commandLine(a, platform, find)}; exec "\${SHELL:-sh}"`
  const args = /gnome-terminal$/.test(term) ? ['--', 'sh', '-c', shLine] : ['-e', 'sh', '-c', shLine]
  return { ok: true, action, title, bin: term, args, options: { cwd: repo, detached: true, stdio: 'ignore', ...(childEnv ? { env: childEnv } : {}) } }
}

/** Opens the window. Resolves { ok, say } or { ok: false, error }. */
export function openTerminal(action, opts = {}) {
  const plan = terminalLaunch(action, { find: (name) => programPath(name), childEnv: agentEnv(), ...opts })
  if (!plan.ok) return Promise.resolve(plan)
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(plan.bin, plan.args, plan.options)
    } catch (err) {
      return resolve({ ok: false, error: err.message })
    }
    child.on('error', (err) => resolve({ ok: false, error: err.message }))
    if (plan.options.detached) {
      child.unref()
      setTimeout(() => resolve({ ok: true, say: TERMINAL_ACTIONS[action].say, title: plan.title }), 300)
      return
    }
    child.on('exit', (code) => resolve(code === 0 ? { ok: true, say: TERMINAL_ACTIONS[action].say, title: plan.title } : { ok: false, error: `okno sa neotvorilo (kód ${code}); macOS sa možno pýta na povolenie ovládať Terminál` }))
  })
}
