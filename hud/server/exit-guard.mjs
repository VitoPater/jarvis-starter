/**
 * Windows only: a clean end for every script and for the server.
 *
 * Node on Windows aborts with
 *   Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c
 * (exit code 0xC0000409) when process.exit() runs within about a hundred milliseconds of a network
 * request to a named host: a thread of the pool is still finishing and wakes an event loop that is
 * already closing. Every script here that asked GitHub, a weather service or a calendar for
 * something and then ended with process.exit() died that way, with an error code and an alarming
 * line on the screen, although its work was done.
 *
 * A short blocking wait before the real exit lets that thread finish first. An asynchronous wait
 * does not help (the callers expect process.exit() never to return), a blocking one does: measured
 * on Windows 11 with Node 24, eight crashes out of eight without it and none with 60 ms or more.
 *
 * Import this module for its effect, as early as possible (env.mjs and util.mjs do).
 */
const GUARD = Symbol.for('jarvis.exitGuard')
const WAIT_MS = 200

if (process.platform === 'win32' && !process[GUARD]) {
  process[GUARD] = true
  const exit = process.exit.bind(process)
  process.exit = (code) => {
    try {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_MS)
    } catch {
      // no shared memory in this build: exit as before
    }
    return exit(code)
  }
}

export const EXIT_GUARD_MS = WAIT_MS
