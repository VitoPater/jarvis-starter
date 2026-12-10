import test from 'node:test'
import assert from 'node:assert/strict'
import { summary } from '../scripts/cooking.mjs'
test('reads only a local recipe and preserves uncertainty', async () => {
  const id = 'fd0262a9-616d-456e-a6ee-1e03bb50cb0d'
  const result = await summary(id, 'test', async (url, opts) => {
    assert.equal(url, 'http://127.0.0.1:8080/sessions/' + id)
    assert.equal(opts.redirect, 'error')
    return Response.json({ complete: false, known_kcal: 90, ingredients: [{}] })
  })
  assert.match(result, /Známá část receptu: 90/)
  await assert.rejects(summary('https://example.org','test'))
})
