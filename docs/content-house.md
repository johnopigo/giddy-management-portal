# ORÄ Content House sales point

Menu: **Front of house → Content House** (shown to anyone with money or settings access to a Content Studio unit).

![Sales point](screenshots/content-house/01-sales-point-dashboard.png)

## What it does

| Tab | Who | What |
|---|---|---|
| Sales point | Desk, supervisor, manager | Today's sales, money collected, money owed, hours booked, refunds waiting, takings for 7 days, and the board of all six backgrounds by hour. Click a free cell to start a sale there. |
| New sale | Desk, supervisor | Customer, backgrounds and hours, extras, payment (cash, transfer, bank POS, Paystack QR, or pay later). |
| Sales | Desk, supervisor, manager | Search by sale number, customer or phone; open a sale for its receipt. |
| Refunds | Everyone above | Refund requests and decisions. |
| Daily report | Everyone above | Printable: sold, discounts, collected, refunded, by payment method, by staff (cash-up), by background, by extra, refunds, every sale. |
| Pricelist | Manager (System Owner) | Backgrounds, packages, extras, VAT and the receipt footer. |

## Rules

- **Six backgrounds, each booked on its own.** Different customers can use different backgrounds at the same time. Every background in a sale becomes its own booking, so nobody can double-book it (the database refuses overlaps). A sale books all its backgrounds or none.
- **Multi-background package: 5% off the backgrounds** (not the extras) when the customer takes two or more backgrounds for the same hours and moves between them. The percentage and minimum are on the Pricelist.
- **Flat pricing**: one price per background per hour; no peak or off-peak yet.
- **No VAT**: ORA is not VAT-registered, so the Content House VAT and service charge are 0. VAT stays a setting (Pricelist → Tax and receipt) for later. Receipts say "Not a VAT invoice".
- **Refunds**: the desk asks; a **manager or supervisor** approves up to **50% of what the customer paid** (counting earlier refunds on the sale). Above 50%, only the **System Owner**. Nobody approves their own request (except the System Owner). Rejecting needs a note. The 50% cap is fixed in the database, not a setting, so it cannot be raised from the portal. Approvers get a notification; every step is in the audit log.
- **Card refunds**: a Paystack or bank POS card payment is refunded in the Paystack dashboard or at the bank POS; the portal records it.
- **Cancelling** releases the bookings and writes off anything owed. If the customer has paid, either request a refund first or keep the money as a cancellation fee.
- **Sold bookings** show "Sold at the Content House desk" on the appointment page. They can be moved to another time but not made longer or charged there; extra time is sold as a new sale.

## Roles

A new **Supervisor** role: runs the desk (sell, take payments) and approves refunds up to 50%. It cannot change the pricelist. Give it under **Users → assign role → Supervisor → Content Studio**.

## Paystack at the desk

Choose **Paystack QR** when selling (or **Take payment → Paystack QR** on a sale). A QR code and link appear; the customer scans it with their phone camera and pays by card, transfer or USSD. The screen updates by itself within a few seconds of payment (and the webhook confirms it too). **Copy link** and **Send on WhatsApp** share the link if the customer is not at the desk.

## ₦200 Paystack test items

Two clearly marked test items are seeded for checking live Paystack:

1. **Spa → "TEST: Paystack ₦200 check"** (code TEST200): 15 minutes, 100% deposit, bookable online, on its own "TEST: Paystack check room" so it never blocks a real room. The Spa needs online booking on: Organisation → Spa settings → `online.enabled` = `true`.
2. **Content House → extra "TEST: Paystack ₦200 check"** (code TEST200): sell it on its own at the desk and pay with Paystack QR.

After the test, refund the ₦200 in the Paystack dashboard, then switch both off: untick **On sale** on the Content House Pricelist, and untick **Offered** for the Spa service (and deactivate the test room).

## Placeholder prices

The starting prices are Yenagoa estimates from the pricing proposal and show a **Placeholder** badge until a manager saves or confirms each one on the Pricelist:

| Code | Background | ₦ / hour |
|---|---|---|
| BG1 | Studio White (cyclorama) | 20,000 |
| BG2 | Pink Lounge | 15,000 |
| BG3 | Black Luxe | 15,000 |
| BG4 | Boho Living Room | 15,000 |
| BG5 | Green Screen | 20,000 |
| BG6 | Podcast Corner | 25,000 |

Extras: lighting upgrade ₦5,000/hr, camera + operator ₦15,000/hr, content assistant ₦5,000/hr, makeup artist ₦15,000, basic video edit ₦10,000, extra guest ₦2,000. Rename the backgrounds to match the real sets.

## Screens

| | |
|---|---|
| ![New sale](screenshots/content-house/02-new-sale.png) | ![Paystack QR](screenshots/content-house/03-sale-receipt-paystack-qr.png) |
| ![Refund approval](screenshots/content-house/04-sale-refund-approval.png) | ![Daily report](screenshots/content-house/05-daily-report.png) |
| ![Refunds](screenshots/content-house/06-refunds.png) | ![Pricelist](screenshots/content-house/07-pricelist-admin.png) |
