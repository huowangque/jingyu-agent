import test from 'node:test'
import assert from 'node:assert/strict'
import { loudness, ridge } from '../src/wave.ts'

test('loudness maps silence to 0 and full-scale signal to 1', () => {
  assert.equal(loudness(new Int16Array(0)), 0)
  assert.equal(loudness(new Int16Array(320)), 0)
  const loud = new Int16Array(320).fill(28000)
  assert.ok(loudness(loud) > 0.9)
  assert.ok(loudness(loud) <= 1)
  const quiet = new Int16Array(320).fill(200)
  const mid = new Int16Array(320).fill(2500)
  assert.ok(loudness(quiet) < loudness(mid))
  assert.ok(loudness(mid) < loudness(loud))
})

test('ridge is deterministic and bounded across coordinates', () => {
  const a = ridge(1.25, 7)
  const b = ridge(1.25, 7)
  const c = ridge(2.75, 7)
  assert.equal(a, b)
  assert.notEqual(a, c)
  for (let i = 0; i < 40; i++) {
    const v = ridge(i * 0.37, 13.5)
    assert.ok(Number.isFinite(v) && v >= 0 && v <= 1.2)
  }
})
