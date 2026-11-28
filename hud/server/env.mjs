/**
 * Loads `.env` from the repository root into process.env (existing variables win).
 * Import this module first, before anything that reads process.env at load time.
 */
import './exit-guard.mjs'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const file = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env')
try {
  // A byte order mark in front (a file saved by Notepad) would otherwise hide the first variable.
  for (const line of readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (!m || line.trimStart().startsWith('#')) continue
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2')
    if (process.env[m[1]] === undefined && value !== '') process.env[m[1]] = value
  }
} catch {
  // no .env file: defaults apply
}
