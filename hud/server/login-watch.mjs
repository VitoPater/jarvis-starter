/**
 * After Jarvis opens a login window (terminal.mjs), he watches for the login to go through on his
 * own: the brain starts again on a fresh process, the old "not signed in" leaves the screen and
 * Jarvis says one sentence. Before, the error stayed until the user restarted Jarvis by hand.
 *
 * Only the logins of the brain are watched: Claude (`claude auth status --json`) and ChatGPT
 * (`codex login status`). Each check is one short run of the CLI, every few seconds for at most a
 * quarter of an hour; a second click on the button does not start a second watch.
 */
import { agentEnv, errMsg, findBin, log, spawnBin } from './util.mjs'

const CHECKS = {
  claude_login: {
    bin: () => findBin('claude', { override: process.env.JARVIS_CLAUDE_BIN }),
    args: ['auth', 'status', '--json'],
    ok: (out) => {
      try {
        return JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)).loggedIn === true
      } catch {
        return false
      }
    },
  },
  codex_login: {
    bin: () => findBin('codex', { override: process.env.JARVIS_CODEX_BIN }),
    args: ['login', 'status'],
    ok: (out) => /logged in/i.test(out) && !/not logged in/i.test(out),
  },
}

/** Output of one short run of a CLI, '' when it cannot run. */
function output(bin, args, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    let out = ''
    let child
    try {
      child = spawnBin(bin, args, { env: agentEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      return resolve('')
    }
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    child.on('error', () => resolve(''))
    child.on('close', () => {
      clearTimeout(timer)
      resolve(out)
    })
  })
}

const running = new Set()

/**
 * Watches one login window. `onSignedIn` runs once, when the CLI says the login went through.
 * Returns false when there is nothing to watch for this action.
 */
export function watchLogin(action, { onSignedIn, everyMs = 4000, forMs = 15 * 60_000, check = null } = {}) {
  const c = CHECKS[action]
  if (!c && !check) return false
  if (running.has(action)) return true
  const until = Date.now() + forMs
  const isIn = check ?? (async () => {
    const bin = c.bin()
    return bin ? c.ok(await output(bin, c.args)) : false
  })
  const tick = async () => {
    let ok = false
    try {
      ok = await isIn()
    } catch (err) {
      log('login', `kontrola prihlásenia zlyhala: ${errMsg(err)}`)
    }
    if (ok) {
      running.delete(action)
      log('login', `${action}: prihlásenie prebehlo`)
      try {
        await onSignedIn?.()
      } catch (err) {
        log('login', errMsg(err))
      }
      return
    }
    if (Date.now() > until) {
      running.delete(action)
      return
    }
    setTimeout(tick, everyMs).unref()
  }
  running.add(action)
  setTimeout(tick, everyMs).unref()
  return true
}
