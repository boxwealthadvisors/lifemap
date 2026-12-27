import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { growthRate, loanRate } from '../backend/lib/importRates.js'

test('loan rates are stored as a yearly percent, and unclear ones are refused', () => {
  for (const [given, stored] of [['8.4', 8.4], ['9.25%', 9.25], [12, 12]]) assert.equal(loanRate(given), stored)
  for (const bad of ['0.084', '0.5', 'abc', '840']) assert.throws(() => loanRate(bad), String(bad))
})

test('growth, inflation and return are stored as a fraction, and unclear ones are refused', () => {
  for (const [given, stored] of [['6', 0.06], ['6%', 0.06], ['0.06', 0.06], ['0.5%', 0.005], ['1%', 0.01], ['50%', 0.5], ['-2%', -0.02], ['0', 0], ['12.5', 0.125], ['', null]]) assert.equal(growthRate(given, null), stored, given)
  for (const bad of ['0.5', '1', '0.25', 'abc', '840']) assert.throws(() => growthRate(bad), String(bad))
})

test('no import statement gives one parameter to two columns', () => {
  // Postgres rejects a parameter shared by columns of different types, which failed every client with a loan.
  const source = readFileSync(new URL('../backend/scripts/bulk-import-clients.js', import.meta.url), 'utf8')
  const inserts = [...source.matchAll(/INSERT INTO "?(\w+)"? \(([^)]*)\)\s*VALUES \(([^`']*)/g)]
  assert.ok(inserts.length >= 9, String(inserts.length))
  for (const [, table, columns, values] of inserts) {
    const used = values.match(/\$\d+/g)
    assert.equal(new Set(used).size, used.length, table)
    assert.ok(columns.split(',').length >= used.length, table)
  }
})
