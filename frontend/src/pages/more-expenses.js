import { parseMoneyInput } from '../lib/money-view.js';
export function expenseFields(form) {
  if (!form.vendor?.trim()) throw new Error('Enter who this expense was paid to.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date) || new Date(form.date + 'T12:00:00Z').toISOString().slice(0, 10) !== form.date) throw new Error('Choose a valid expense date.');
  return { vendor: form.vendor.trim(), description: form.description.trim(), amount_cents: parseMoneyInput(form.amount), category: form.category, date: form.date, tax_deductible: form.tax_deductible === true };
}
const csvText = value => {
  let text = String(value ?? '');
  if (/^[\s]*[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
};
export function expenseCsv(rows) {
  return 'Date,Vendor,Description,Category,Amount,Tax Deductible,Recurring\r\n' + rows.map(e => [e.date, csvText(e.vendor), csvText(e.description), csvText(e.category), (e.amount_cents / 100).toFixed(2), e.tax_deductible ? 'Yes' : 'No', e.recurring_expense_id ? 'Yes' : 'No'].join(',')).join('\r\n');
}
