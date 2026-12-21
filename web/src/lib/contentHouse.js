/**
 * Mirrors ch.create_sale's arithmetic so the sales point can show totals before the sale is saved.
 * The server recalculates everything; these numbers are for display only.
 *   backgrounds (price × hours) − package discount (backgrounds only) + extras; VAT on the result.
 */
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

export function saleTotals({ backgrounds = [], extras = [], discountPct = 0, vatPct = 0 } = {}) {
  const lines = [
    ...backgrounds.map((b) => ({ label: `${b.name} × ${b.hours} h`, amount: round2(Number(b.price) * Number(b.hours)) })),
    ...extras.map((x) => ({ label: `${x.name}${Number(x.qty) !== 1 ? ` × ${x.qty}` : ''}`, amount: round2(Number(x.price) * Number(x.qty)) })),
  ];
  const bgSum = round2(lines.slice(0, backgrounds.length).reduce((s, l) => s + l.amount, 0));
  const exSum = round2(lines.slice(backgrounds.length).reduce((s, l) => s + l.amount, 0));
  const discount = round2((bgSum * Number(discountPct)) / 100);
  const net = round2(bgSum - discount + exSum);
  const vat = round2((net * Number(vatPct)) / 100);
  return { lines, subtotal: round2(bgSum + exSum), discount, vat, total: round2(net + vat) };
}

/** What a refund of `amount` would take the sale's refunds to, as a % of what was paid (the 50% rule). */
export function refundPct({ paid, refunded = 0, pendingRefunds = 0, amount }) {
  const p = Number(paid);
  if (!(p > 0)) return 0;
  return round2(((Number(refunded) + Number(pendingRefunds) + Number(amount || 0)) / p) * 100);
}
