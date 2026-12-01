/**
 * Codex writes into its own folder (CODEX_HOME, normally ~/.codex) before every single run: the
 * installation id, its databases, the sign-in. When it cannot, it ends at once with "failed to
 * initialize in-process app-server client: Access is denied", which names neither the folder nor
 * the reason. Two things cause it:
 *
 *   - Jarvis was started from inside Codex. Codex runs commands in a sandbox that may write only
 *     into the open folder, and everything started there (Jarvis's server too) stays in it.
 *   - The folder or a file in it belongs to somebody else (Codex once run with sudo or as an
 *     administrator), or an antivirus program guards it.
 *
 * Jarvis never works around the sandbox: he says what is wrong and how to start him outside of it.
 */
import { closeSync, existsSync, mkdirSync, openSync, rmSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'

export const codexHome = (env = process.env) => env.CODEX_HOME || join(homedir(), '.codex')

/** Is this process inside the sandbox of Codex? Known for sure on a Mac, Linux and the elevated Windows sandbox; the other Windows one leaves no mark. */
export function inCodexSandbox(env = process.env) {
  if (env.CODEX_SANDBOX) return true
  try {
    return /^CodexSandbox/i.test(userInfo().username)
  } catch {
    return false
  }
}

/** null when Codex can write where it has to, otherwise `{ home, code, sandbox }`. Changes nothing in the folder. */
export function codexHomeProblem(env = process.env) {
  const home = codexHome(env)
  try {
    if (!env.CODEX_HOME) mkdirSync(home, { recursive: true, mode: 0o700 })
    const probe = join(home, `.jarvis-probe-${process.pid}`)
    closeSync(openSync(probe, 'w', 0o600))
    rmSync(probe, { force: true })
    // Writable folder, but the file itself belongs to another account: Codex ends the same way.
    const id = join(home, 'installation_id')
    if (existsSync(id)) closeSync(openSync(id, 'r+'))
    return null
  } catch (err) {
    return { home, code: err.code ?? 'ERR', sandbox: inCodexSandbox(env) }
  }
}

const LAUNCHER = { darwin: 'Spustit Jarvisa.command', win32: 'Spustit Jarvisa.bat' }[process.platform]
const START = LAUNCHER ? `otvorte priečinok Jarvisa a dvakrát kliknite na „${LAUNCHER}"` : 'spustite v obyčajnom termináli v priečinku Jarvisa: node scripts/hud.mjs'

/** What the user reads. */
export function codexHomeText(problem) {
  if (problem.sandbox) return `Jarvis bol spustený zvnútra Codexu, ktorý mu nedovolí zapisovať mimo otvoreného priečinka, preto sa nevie spojiť s ChatGPT. Codex zavrite a ${START}.`
  return `Codex nemôže zapisovať do svojho priečinka ${problem.home} (${problem.code}), preto sa nevie spojiť s ChatGPT. Ak ste Jarvisa spustili z Codexu, zavrite ho a ${START}. Ak to nepomôže, priečinok blokuje antivírus alebo patrí inému účtu.`
}

/** What the agent preparing Jarvis reads (setup.mjs, hud.mjs, doctor.mjs). */
export const CODEX_HOME_FIX = 'Ak si Codex: spusti tento istý príkaz znova mimo sandboxu, so súhlasom používateľa (escalated permissions). Inak over, komu patrí priečinok .codex a či ho neblokuje antivírus.'

/**
 * A readable reason instead of the raw end of Codex's stderr. `raw` is what Codex printed, the
 * answer is null when it is not this problem.
 */
export function explainCodexExit(raw, env = process.env) {
  if (!/in-process app-server client/i.test(String(raw ?? ''))) return null
  const why = String(raw).match(/in-process app-server client:?\s*([^\r\n]*)/i)?.[1]?.trim()
  const problem = codexHomeProblem(env)
  if (problem) return codexHomeText(problem)
  // The probe passed and Codex was still refused: its word counts (a file inside, an antivirus that lets Node through).
  if (/os error (1|5|13|30)\)/i.test(why ?? '')) return codexHomeText({ home: codexHome(env), code: why, sandbox: inCodexSandbox(env) })
  return `Codex sa nepodarilo spustiť${why ? ` (${why})` : ''}. Reštartujte počítač a skúste to znova. Ak to nepomôže, aktualizujte Codex.`
}
