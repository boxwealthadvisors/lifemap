import test from 'node:test'
import assert from 'node:assert/strict'
import { amt, inr } from '../src/lib/boxFormat.js'
import { unclearRate } from '../src/lib/planEngine.js'

test('large amounts are grouped and change unit where rounding would', () => {
  for (const [value, text] of [[0, '₹0'], [99999, '₹99,999'], [99999.6, '₹1 lakh'], [100000, '₹1 lakh'], [1250000, '₹12.5 lakh'],
    [9994000, '₹99.9 lakh'], [9999999, '₹1 Cr'], [12345678, '₹1.23 Cr'], [999999999, '₹100 Cr'], [12345e7, '₹12,345 Cr'], [999999999999, '₹1,00,000 Cr'],
    [-12345e7, '−₹12,345 Cr'], [null, '₹0']]) assert.equal(amt(value), text, String(value))
  assert.equal(inr(1234567890), '₹1,23,45,67,890')
})

test('only loan rates that could be decimals are flagged', () => {
  for (const rate of [0.084, '0.0840', 0.5]) assert.ok(unclearRate(rate))
  for (const rate of [0, null, '', 1, 8.4, -1]) assert.ok(!unclearRate(rate))
})
