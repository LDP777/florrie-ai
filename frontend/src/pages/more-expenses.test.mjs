import test from 'node:test';
import assert from 'node:assert/strict';
import { expenseFields, expenseCsv } from './more-expenses.js';
test('expense saves use real columns and reject incorrect money or dates', () => {
  const form = { vendor: ' Rent ', description: '', amount: '350', category: 'rent', date: '2026-12-01', tax_deductible: true, recurring: true, recurring_interval: 'monthly' };
  assert.deepEqual(expenseFields(form), { vendor: 'Rent', description: '', amount_cents: 35000, category: 'rent', date: '2026-12-01', tax_deductible: true });
  for (const amount of ['-1','1.001','NaN','0']) assert.throws(() => expenseFields({ ...form, amount }));
  assert.throws(() => expenseFields({ ...form, date: '2026-02-31' }));
});
test('exports preserve quotes and commas without activating spreadsheet formulas', () => {
  const csv = expenseCsv([{ date: '2026-12-01', vendor: '=SUM(1,2)', description: 'A "quoted", note', category: 'rent', amount_cents: 35000, tax_deductible: true, recurring_expense_id: 'rule' }]);
  assert.ok(csv.includes('"\'=SUM(1,2)"'));
  assert.ok(csv.includes('"A ""quoted"", note"'));
  assert.ok(csv.endsWith('350.00,Yes,Yes'));
});
