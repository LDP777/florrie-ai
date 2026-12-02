import { moneyDate, moneyTotals, reportableTransactions, sumMoney } from '../../../backend/src/lib/money-reporting.js';

export function cashUpTotals(transactions, expenses, today, timezone, now = new Date()) {
  const rows = reportableTransactions(transactions, now).filter(t => t.reporting_status === 'received' && moneyDate(t.created_at, timezone) === today);
  const totals = moneyTotals({ transactions, expenses, start: today, end: today, timezone, now });
  const cash = rows.filter(t => t.payment_method === 'cash');
  const card = rows.filter(t => ['card', 'stripe', 'card_online', 'card_terminal', 'tap_to_pay'].includes(t.payment_method));
  return {
    totalRevenue: totals.income_cents / 100,
    expenses: totals.expenses_cents / 100,
    cashTaken: sumMoney(cash) / 100,
    cardTaken: sumMoney(card) / 100,
    otherTaken: (totals.income_cents - sumMoney(cash) - sumMoney(card)) / 100,
    tipsReceived: sumMoney(rows.filter(t => t.type === 'tip')) / 100,
  };
}
