import test from 'node:test'
import assert from 'node:assert/strict'
import { createTabSession } from '../src/lib/tabSession.js'
import { profileAssumptions, readPlanAssumptions, setPlanAssumptions } from '../src/lib/planAssumptions.js'

test('calculator defaults stay separate between clients, staff and guests', () => {
  const a = profileAssumptions({ age: 41, inflation_rate: '0', lifespan_years: 92 })
  setPlanAssumptions(7, false, a)
  assert.equal(readPlanAssumptions(7, false).inflationRate, 0)
  assert.deepEqual(readPlanAssumptions(7, true), {})
  assert.deepEqual(readPlanAssumptions(9, false), {})
  assert.deepEqual(readPlanAssumptions(null, false), {})
  const clean = profileAssumptions(null)
  assert.deepEqual([clean.age, clean.inflationRate, clean.lifespanYears], [32, 0.06, 85])
  setPlanAssumptions(7, true, clean)
  assert.deepEqual(readPlanAssumptions(7, false), {})
  assert.equal(readPlanAssumptions(7, true).age, 32)
})

function setup() {
  const state = { authToken: 'old' }
  const tab = createTabSession({ getItem: key => state[key] || null })
  return { tab, state }
}

test('a stale tab cannot send a request or accept an old response across a session switch', () => {
  const { tab, state } = setup()
  const request = tab.snapshot()
  delete state.authToken
  assert.equal(tab.current(), false)
  assert.throws(() => tab.snapshot())
  state.authToken = 'other'
  assert.throws(() => tab.assert(request.generation))
  tab.bind('other')
  assert.equal(tab.snapshot().client, 'other')
  assert.throws(() => tab.assert(request.generation))
})

test('a locked plan resumes only after the server verifies the same client with a stable session', async () => {
  const { tab, state } = setup()
  const previousScope = tab.scope
  const ticket = tab.snapshot()
  state.authToken = 'another'
  assert.equal(await tab.resumeClient(12, async () => 14), false)
  assert.equal(await tab.resumeClient(12, async () => { state.authToken = 'changed'; return 12 }), false)
  state.adminToken = 'staff'
  assert.equal(await tab.resumeClient(12, async () => 12), false)
  delete state.adminToken
  assert.equal(tab.current(), false)
  state.authToken = 'original-owner-again'
  assert.equal(await tab.resumeClient(12, async token => token === state.authToken ? 12 : 14), true)
  assert.equal(tab.snapshot().client, state.authToken)
  assert.equal(tab.scope, previousScope)
  assert.throws(() => tab.assert(ticket.generation))
})

test('staff and guest views cannot be converted into signed-in client views by unlocking', async () => {
  const { tab, state } = setup()
  tab.bind(null, 'staff')
  assert.equal(await tab.resumeClient(12, async () => 12), false)
  tab.bind()
  assert.equal(await tab.resumeClient(12, async () => 12), false)
  assert.equal(tab.current(), false)
  delete state.authToken
  assert.equal(tab.current(), true)
})
