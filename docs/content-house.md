# ORÄ Content Haus sales point

Menu: **Front of house → Content Haus** (shown to anyone with money or settings access to a Content Studio unit).

![Sales point](screenshots/content-house/01-sales-point-dashboard.png)

## What it does

| Tab | Who | What |
|---|---|---|
| Sales point | Desk, supervisor, manager | Today's sales, money collected, money owed, hours booked, refunds waiting, takings for 7 days, and the board of all the sets by hour. Click a free cell to start a sale there. |
| New sale | Desk, supervisor | Customer, backgrounds and hours, extras, payment (cash, transfer, bank POS, Paystack QR, or pay later). |
| Sales | Desk, supervisor, manager | Search by sale number, customer or phone; open a sale for its receipt. |
| Refunds | Everyone above | Refund requests and decisions. |
| Daily report | Everyone above | Printable: sold, discounts, collected, refunded, by payment method, by staff (cash-up), by background, by extra, refunds, every sale. |
| Pricelist | Manager (System Owner) | Sets (price, photo, colour), promo end date, online deposit, packages, extras, VAT and the receipt footer. |

## Rules

- **Each set is booked on its own.** Different customers can use different backgrounds at the same time. Every background in a sale becomes its own booking, so nobody can double-book it (the database refuses overlaps). A sale books all its backgrounds or none.
- **Multi-background package: 5% off the backgrounds** (not the extras) when the customer takes two or more backgrounds for the same hours and moves between them. The percentage and minimum are on the Pricelist.
- **Flat pricing**: one price per set per 60-minute session; no peak or off-peak yet.
- **No VAT**: ORA is not VAT-registered, so the Content Haus VAT and service charge are 0. VAT stays a setting (Pricelist → Tax and receipt) for later. Receipts say "Not a VAT invoice".
- **Refunds**: the desk asks; a **manager or supervisor** approves up to **50% of what the customer paid** (counting earlier refunds on the sale). Above 50%, only the **System Owner**. Nobody approves their own request (except the System Owner). Rejecting needs a note. The 50% cap is fixed in the database, not a setting, so it cannot be raised from the portal. Approvers get a notification; every step is in the audit log.
- **Card refunds**: a Paystack or bank POS card payment is refunded in the Paystack dashboard or at the bank POS; the portal records it.
- **Cancelling** releases the bookings and writes off anything owed. If the customer has paid, either request a refund first or keep the money as a cancellation fee.
- **Sold bookings** show "Sold at the Content Haus desk" on the appointment page. They can be moved to another time but not made longer or charged there; extra time is sold as a new sale.

## Roles

A new **Supervisor** role: runs the desk (sell, take payments) and approves refunds up to 50%. It cannot change the pricelist. Give it under **Users → assign role → Supervisor → Content Studio**.

## Paystack at the desk

Choose **Paystack QR** when selling (or **Take payment → Paystack QR** on a sale). A QR code and link appear; the customer scans it with their phone camera and pays by card, transfer or USSD. The screen updates by itself within a few seconds of payment (and the webhook confirms it too). **Copy link** and **Send on WhatsApp** share the link if the customer is not at the desk.

## ₦200 Paystack test items

Two clearly marked test items are seeded for checking live Paystack:

1. **Spa → "TEST: Paystack ₦200 check"** (code TEST200): 15 minutes, 100% deposit, bookable online, on its own "TEST: Paystack check room" so it never blocks a real room. The Spa needs online booking on: Organisation → Spa settings → `online.enabled` = `true`.
2. **Content Haus → extra "TEST: Paystack ₦200 check"** (code TEST200): sell it on its own at the desk and pay with Paystack QR.

After the test, refund the ₦200 in the Paystack dashboard, then switch both off: untick **On sale** on the Content Haus Pricelist, and untick **Offered** for the Spa service (and deactivate the test room).

## Sets and prices

Promo prices for early customers, valid **until 31 December 2026** (Pricelist → Public booking page → Promo ends). One session is 60 minutes; the studio is open 9am to 6pm every day (the last session starts at 5pm).

| Code | Set | ₦ per session |
|---|---|---|
| RUSSET | The Russet | 25,000 |
| MOSS | The Moss | 20,000 |
| DUSK | Dusk | 25,000 |
| HALO | Halo | 20,000 |
| IVORY | The Ivory | 20,000 |
| NOOK | The Nook | 20,000 |
| FLIP | Flip (Set No. 07) | 15,000 |
| FLIP2 | Flip II (Set No. 08) | 15,000 |
| FLIPBOTH | Flip & Flip II (both sides) | 25,000 |
| BACKDROP1 | Backdrop | 20,000 |
| XMAS_IND | Christmas Shoot · Individual (Set No. 10) | 30,000 |
| XMAS_GRP | Christmas Shoot · Group (up to 5) (Set No. 10) | 40,000 |

- **Flip and Flip II** (renamed from the Duo on 19 Dec 2026) are the two sides of one set: Flip is the sandstone wall with lit cut-outs, Flip II the black panelled wall. All three ways of selling it share one booking space, so two different customers can never hold the two sides in the same hour. On the public page each side is its own set (Set No. 07 and 08), and both offer "Both sides". Receipts issued before the rename still say Duo.
- **Backdrop**: the paper comes in **Pink, Red, White and Nude**. On the public page the paper slowly changes through the four colours (customers can tap a colour to keep it; with "reduce motion" it does not change by itself). The colour layer uses `backdrop-paper.png`, a mask of just the paper in `backdrop.jpg`; if you replace the photo, the colours stop until a new mask is made. One Backdrop is set up. Add more with **Pricelist → Add set** (each needs a code, e.g. BACKDROP2).
- **When the promo ends**, the Pricelist shows a reminder: type the new prices, then clear or move the promo end date. The promo note disappears from the booking page by itself after the end date.
- Extras (lighting, camera operator and so on) are still placeholder prices and only sold at the desk.

## Public booking page

Link to send customers: **`https://oralifestyle.ng/studio`** (it opens the Content Haus page). Staff find it at the top of the left menu under **Booking pages (public)**, with a button to open it and one to copy it. Add `?set=dusk` (or russet, moss, halo, ivory, nook, flip, flip-ii, backdrop, christmas-shoot) to open on a set.

![Choose a set](screenshots/content-haus-booking/01-desktop-choose-set.jpg)

- The customer picks a set (arrows, keyboard, swipe or the thumbnails), a day, a start time and how many sessions in a row. The page's photo and colours change with the set.
- **Several sets or times**: "Add another set" keeps the choice and lets them add more (other sets, the same day or other days). Everything is booked together or not at all.
- **Multi-set package (5% off)** is kept: it applies by itself when two or more different sets are booked for exactly the same hours (the customer moves between them). Sessions on different times pay the normal price.
- **75% deposit through Paystack**; the balance is paid at the studio. Deposit % is on the Pricelist.
- The sessions are **held for 15 minutes** while the customer pays. If the deposit is not paid by then, the hold is released and the sessions are free again (a late payment is flagged to the owner for a refund).
- After paying, the customer gets a confirmation page (their private link) with the sessions, deposit paid, balance, and "Add to calendar".
- The booking appears straight away on the **Sales point** board and in **Sales** as an online sale. Take the balance at the desk with **Take payment** as usual. The desk is notified when a deposit is paid.

| | |
|---|---|
| ![Two sets, package](screenshots/content-haus-booking/02-desktop-two-sets-package.jpg) | ![Details](screenshots/content-haus-booking/03-desktop-details.jpg) |
| ![Phone](screenshots/content-haus-booking/04-phone-set.jpg) | ![Phone booking](screenshots/content-haus-booking/05-phone-booking-sheet.jpg) |
| ![Confirmation](screenshots/content-haus-booking/07-phone-confirmation.jpg) | ![Menu and pricelist](screenshots/content-haus-booking/06-staff-menu-and-pricelist.jpg) |

### Changing the photos

Each set's photo is in `web/public/content-haus/sets/` (russet, moss, dusk, halo, ivory, nook, flip, flip-ii, backdrop .jpg). Flip and Flip II are Johnson's photos, cropped to the wall and chair; the **Backdrop photo is a generated placeholder** (white paper, coloured on the page). To change one, either replace the file with the same name (portrait, about 1200×1600, under 400 KB) and update the portal, or put an `https://` link to the photo in the set's **Photo** box on the Pricelist. The **Colour** box sets that set's accent colour on the page.

## Screens

| | |
|---|---|
| ![New sale](screenshots/content-house/02-new-sale.png) | ![Paystack QR](screenshots/content-house/03-sale-receipt-paystack-qr.png) |
| ![Refund approval](screenshots/content-house/04-sale-refund-approval.png) | ![Daily report](screenshots/content-house/05-daily-report.png) |
| ![Refunds](screenshots/content-house/06-refunds.png) | ![Pricelist](screenshots/content-house/07-pricelist-admin.png) |

### Flip, Flip II and the Backdrop colours (19 Dec 2026)

| | |
|---|---|
| ![Flip](screenshots/flip-backdrop/01-desktop-flip.jpg) | ![Flip II, both sides](screenshots/flip-backdrop/02-desktop-flip-ii-both-sides.jpg) |
| ![Backdrop pink](screenshots/flip-backdrop/03-desktop-backdrop-pink.jpg) | ![Backdrop red](screenshots/flip-backdrop/04-desktop-backdrop-red.jpg) |
| ![Phone Flip II](screenshots/flip-backdrop/08-phone-flip-ii.jpg) | ![Phone Backdrop](screenshots/flip-backdrop/10-phone-backdrop-red.jpg) |
