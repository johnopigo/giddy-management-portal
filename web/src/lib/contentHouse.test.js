import { describe, it, expect } from 'vitest';
import { saleTotals, refundPct } from './contentHouse.js';

describe('saleTotals (must match ch.create_sale)', () => {
  it('prices backgrounds by the hour and extras by quantity', () => {
    const t = saleTotals({ backgrounds: [{ name: 'Studio White', price: 20000, hours: 2 }], extras: [{ name: 'Makeup', price: 15000, qty: 1 }] });
    expect(t).toMatchObject({ subtotal: 55000, discount: 0, vat: 0, total: 55000 });
    expect(t.lines.map((l) => l.label)).toEqual(['Studio White × 2 h', 'Makeup']);
  });
  it('takes the package discount off the backgrounds only', () => {
    const t = saleTotals({
      backgrounds: [{ name: 'A', price: 20000, hours: 2 }, { name: 'B', price: 15000, hours: 2 }],
      extras: [{ name: 'Lights', price: 5000, qty: 2 }], discountPct: 5,
    });
    expect(t.discount).toBe(3500);
    expect(t.total).toBe(70000 - 3500 + 10000);
  });
  it('adds VAT after the discount when the unit charges it', () => {
    const t = saleTotals({ backgrounds: [{ name: 'A', price: 10000, hours: 1 }, { name: 'B', price: 10000, hours: 1 }], discountPct: 5, vatPct: 7.5 });
    expect(t).toMatchObject({ discount: 1000, vat: 1425, total: 20425 });
  });
});

describe('refundPct', () => {
  it('counts earlier and pending refunds against what was paid', () => {
    expect(refundPct({ paid: 40000, refunded: 10000, amount: 10000 })).toBe(50);
    expect(refundPct({ paid: 40000, refunded: 10000, pendingRefunds: 5000, amount: 10000 })).toBe(62.5);
    expect(refundPct({ paid: 0, amount: 100 })).toBe(0);
  });
});
