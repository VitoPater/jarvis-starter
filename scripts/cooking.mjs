/** Connect the local Jarvis to a reviewed cooking session on the same Mac. */
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const kitchen = 'http://127.0.0.1:8080'
export async function summary(id, token, request = fetch) {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) throw Error('Zadej ID receptu.')
  if (!token) throw Error('Pro čtení receptu nastav KITCHEN_TOKEN.')
  const response = await request(kitchen + '/sessions/' + id, {
    headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(5000)
  })
  if (!response.ok) throw Error('Vařící senzor odpověděl HTTP ' + response.status)
  const state = await response.json()
  const kcal = state.complete ? state.total_kcal : state.known_kcal
  if (!Number.isFinite(kcal) || !Array.isArray(state.ingredients)) throw Error('Neplatná odpověď senzoru.')
  return (state.complete ? 'Celý recept' : 'Známá část receptu') + ': ' + kcal + ' kcal (' + state.ingredients.length + ' položek).'
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [action, id] = process.argv.slice(2)
    if (action === 'summary') console.log(await summary(id, process.env.KITCHEN_TOKEN))
    else if (action === 'open' && process.platform === 'darwin') {
      const result = spawnSync('/usr/bin/open', [kitchen], { stdio: 'inherit' })
      if (result.status !== 0) throw Error('Stránku otevři v prohlížeči: ' + kitchen)
    } else throw Error('Použití: npm run cooking -- open (macOS) nebo npm run cooking -- summary ID')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
