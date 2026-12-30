# Navera Fresh app

Ordering, weekly plans (*Fresh Paneer, Every Week*, with a saving), a local prototype wallet, SMS login, WhatsApp updates,
batch calculator, order tracking, farm/trust page, reviews, referrals and an owner dashboard,
for paneer and ghee. The web app and server need no packages; only the Android app does (`npm install`). Needs **Node 22.13 or newer**.

## Isolated customer preview

On Windows, double-click **Start Navera Preview.cmd**. On any platform, run `node preview.mjs` and open the printed address. Sign in with the code shown on screen. The preview uses an in-memory database, clears external provider credentials and enables the wallet simulator for local use.

In Codespaces, open the forwarded port **3000**. The launcher uses `--codespaces` and disables the wallet simulator, including when the environment already has `WALLET_TEST_MODE=true`.

## Run it (test mode, no keys needed)
```
npm start          # customer app: http://localhost:3000   owner dashboard: http://localhost:3000/admin
npm test           # full automatic check, using mock Razorpay / SMS / WhatsApp servers
```

For the local Wallet simulator, run these commands from this folder in PowerShell.

```powershell
$env:WALLET_TEST_MODE = "true"
$env:PORT = "55249"
node server.js
```

Open the printed localhost address, sign in and choose **Account → Wallet**. Presets select an amount. Continue to the test provider and choose a simulated outcome. Only server-confirmed Success deposits a top-up. The simulator is off by default. Wallet orders reserve funds at placement and deduct once on delivery. A delivery shortfall leaves the order unpaid and records a local debit failure.
The local server prints its owner key at startup. Set `ADMIN_KEY` to keep the same key across restarts. Data is one file, `navera.db`. Back it up. To reset test data, stop the app and delete it.

## How an order flows (same process as an Akshayakalpa-style subscription app)
1. Customer signs in with an SMS code, saves address (community and flat).
2. Picks paneer / ghee, then *Just once* or *Every week* (with the weekly saving applied), picks a delivery day. New plans are weekly only; the server refuses any other frequency. Older plans every 2 or 4 weeks keep running unchanged.
3. Chooses direct payment, pay after delivery, or the optional wallet. Wallet checkout shows the ledger balance minus existing reservations.
4. Until the cutoff (Owner > Setup > cutoff hour, the day before; 6 PM by default) the customer can skip, pause (2 or 3 deliveries, or until they resume), edit or cancel. The app words every delivery promise from this setting and the community's delivery days. Repeat plans become real orders at the cutoff and reserve wallet funds for delivery. If the wallet is short, that delivery switches to pay after delivery and the customer is told to top up.
5. Owner dashboard **Batch** shows kg of paneer and litres of milk to prepare. One tap, *Mark whole batch as made*, messages every customer.
6. Owner moves orders through **Made, Out for delivery, Delivered** (customer sees a live tracking timeline and gets a WhatsApp message at each step).
7. After delivery the customer can rate the order. Reviews show on the *Our farm* page (owner can hide any).
8. Referral: a new customer who signs up with a friend's code gets the bonus, and so does the friend, after the first delivery.

## Latest round of changes (customer feedback of 2 December)
- **Home**: products stacked one under the other with large photos, one price per pack and one quantity control; delivery banner, *Order again* and the subscribe benefit sit above them; a small FSSAI line links to Our farm & promise; sticky *View cart* bar. Referral moved to Account.
- **Cart and WhatsApp help** are always the top-right icons, on every screen (login, shop, product, checkout, confirmation, account pages). They sit in the solid top bar, so they never cover text, steppers or buttons.
- **One checkout page**: items with quantity, buy once or repeat, only open delivery dates, saved address, payment (UPI / pay after delivery / optional wallet), price summary. Paying never needs a wallet top-up. Tapping twice or retrying a failed payment cannot create a second order.
- **Browse before signing in**: the shop, product pages and cart work without an account; the SMS code is asked only at checkout (cart is kept). Since 2026-12-30 the **Android app** opens at the sign-in screen while signed out, with *Look around first* to browse; the website still opens at the products.
- **Order confirmation page** with order ID and delivery date.
- **Subscribe**: build a plan with frequency and see regular vs subscription price. Plans with the same schedule are grouped, one consolidated delivery calendar with Skip / Undo before cutoff, pause for 1/2/4 weeks, change payment method, quantity changes show the date they start, cancel explains the impact, next payment date shown, fortnightly supported. A reminder message goes to the customer before each repeat order is processed (Owner > Setup > reminder hours, default 24).
- **Orders**: Upcoming / Delivered / Cancelled, order ID, delivery date, items, payment status, total, cancellation eligibility, View details, Invoice (print or save as PDF), help for that order, Order again. Ghee-only orders use a shorter tracker without the milk-sourcing step.
- **Wallet** (under Account): Transaction History with labels for money added, promotional credit, refunds and order payments; order rows open the order.
- **Cancelling and refunds (2026-12-22).** An unpaid order can be cancelled before its cutoff. One paid from the wallet goes back to the wallet. One paid by UPI or cash cannot be cancelled in the app: Deliveries shows *Already paid. To cancel, message us on WhatsApp.* (with the order number), the server refuses with *You have already paid for this order. Please message us on WhatsApp to cancel it.*, and the money is refunded by hand. The rule is in `public/deliveries.js` (`canCancel`), shared by the app, `public/data-supabase.js` and `server.js` (tests: `test-deliveries.js`).
- **Account**: saved addresses, wallet, subscriptions, refer & earn, notification preferences, help, our farm, FSSAI & food safety, terms & policies.
- **Our farm & promise**: photos appear automatically from files placed in `public/farm/` (jpg, png, webp). Text follows the reviewed wording.
- Paneer 200 g price in the starting data is now ₹165 (matches the app screens). Your existing database keeps its own prices.
- Business number is now **+91 63859 11104** (call and WhatsApp on Help & support and the WhatsApp button in the top bar): one place, `WA_NUM` / `WA_SHOW` in `public/index.html`.

## Deliveries tab (December 2026)
- Tabs are **Home · Deliveries · Account**. Shopping happens only on Home. Old links to Orders or Every Week open Deliveries.
- **Deliveries**: one wallet notice when needed; the **Next delivery** card (a weekly delivery and a one-time order on the same date share one card), with one action per part: *Skip* (with *Undo*), *Cancel*, or the tracker once it is being prepared; the other delivery cards, by date; then the **Your weekly plan** card with **Manage** (Resume when paused) and its *Upcoming weekly dates* (Skip / Undo) inside. Manage holds *Change items*, *Payment method*, then a collapsed *Need a break? Pause or cancel*; *Past deliveries* with Rate, Invoice and Order again.
- Plans start only at checkout (*Just once / Every week*). A customer with a plan who chooses *Every week* again is asked *Add these to your weekly plan from <date>?*; the server refuses a second plan (`POST /api/subs` returns 409) and adds with `PATCH /api/subs/:id {action:'add'}`.
- **Paneer is weekly, ghee is ordered when needed.** The server refuses ghee in a new or changed plan; a plan that already holds ghee keeps it (it can go down, never up). With *Every week* and ghee in the cart, the ghee becomes a one-time order with the first delivery (`extra` items). A one-time cart is offered *Add to your <date> delivery* first.
- Wallet: a plan can use the wallet only when the available balance covers one delivery (also checked by the server). A wallet plan covering fewer than 3 deliveries shows *Your wallet covers n more deliveries…* with *Add ₹…* and *Switch to pay after delivery*. A weekly delivery the wallet could not pay is not charged (as before) and is marked `orders.wallet_short = 1` so the app says so.
- Screenshots: `node qa/check-deliveries-tab.mjs` (needs desktop Chrome) writes 360 px screenshots to `qa/deliveries-tab/`.


## Navigation and Back (December 2026)
- One model for the whole app (`nav` in `public/index.html`). Each history entry holds the tab and the stack of screens and sheets open on it. Opening a screen or sheet pushes exactly one entry. Every close and Back button goes back once. The Back handler only shows the entry it lands on.
- Bottom tabs return to the tab's root entry and replace it, so Back never lands on a stale screen. After a reload the app starts on Home and does not reopen old screens.
- Every top-up entry point (wallet notices on Home and Deliveries, checkout, a plan the wallet does not cover) opens the same **Add money** screen with the amount filled in, capped at the top-up maximum. Once paid, it shows *₹… added* with **Done**, which returns to where it was opened.
- Wallet plans: adding items (at checkout or in Manage) needs the wallet to cover one delivery at the new amount, or the customer adds money or switches to pay after delivery. A weekly delivery that was short goes back to the wallet once the wallet covers it, if it is not yet being prepared and its delivery day has not come.
- If an apartment stops delivering on a plan's weekday, the plan moves to the apartment's next delivery day (skips and pauses move with their deliveries), Deliveries says *<Day> deliveries have stopped for your apartment. Your next delivery is <date>.* with **Change day**, and the team gets a *day stopped* request. One-time orders already placed for that day are left as they are and each gets a *one-time order on stopped day* row with its order number. If the plan moved because the customer changed apartment, the notice reads *<Day> isn't a delivery day for <apartment>.* and the request reason is *changed apartment*. Repeat orders are only ever created on a day the apartment delivers on.
- Under the delivery days (checkout and Change day), **None of these days work?** saves a delivery-day request (preferred day and an optional note of up to 200 characters, `POST /api/day-requests`). It never blocks an order. The owner sees them under **Day requests** in `/admin`, each with a WhatsApp link.
- Browser checks: `node qa/check-nav-and-review-fixes.mjs` (Back sweep over every screen and sheet, double taps, reloads, and the review fixes).
## Wallet: add money inline (December 2026)
- The Wallet option (checkout, and Payment method in the weekly plan's Manage sheet) is never disabled. When the wallet doesn't cover the delivery it reads *₹<available> · Tap to add money*.
- Tapping it opens an **Add money** sheet over the same screen, using the wallet's own amount field and payment sheet (test mode included). A plan pre-fills enough for 3 deliveries, with chips for 1 delivery, 3 deliveries, ₹500 and ₹1,000; a one-time order pre-fills its shortfall, with ₹500 and ₹1,000. All amounts stay within the top-up limits.
- Only after the server confirms the payment do both sheets close and Wallet get selected (and saved, for a plan). Closed, pending or failed leaves the previous payment method. The server still requires the wallet to cover one delivery.

## App polish (December 2026)
- *Subscribe* is now **Fresh Paneer, Every Week** for customers (since December 2026 it lives in the *Deliveries* tab). Code and API names (`subs`, `/api/subs`) are unchanged.
- Each weekly plan card has **Skip next delivery** and **Pause**: *Pause 2 deliveries*, *Pause 3 deliveries* (each showing the real dates and the restart date) or *Until I resume*. A pause starts at the first delivery still before its cutoff, so one already being prepared still arrives. It covers exactly `subs.paused_from` to `paused_until` (the new `paused_from` column is added automatically on start; *Until I resume* uses `paused_until = 9999-12-31`). Older week-based pauses keep working. A paused card shows *Paused · Back on …* or *Paused until you resume* and one **Resume** button.
- Home: signed-out visitors pick their apartment and see its next delivery day (kept on the phone and preselected at sign-up); signed-in customers see their next weekly delivery with **Skip** and an **Order again** card for the last delivered order.
- Product claims: paneer shelf life is *Best within 7 days from date of packing. Store at 2-4°C.* Nutrition figures and the protein claim are hidden behind `SHOW_NUTRITION` in `public/index.html`.
- Screenshots: `node qa/check-app-polish.mjs` (needs desktop Chrome) writes 360 px screenshots to `qa/app-polish/`.

## Account / About Us section (Task 1)
Account tab > **Edit profile**, **Help & support**, **Refer & Earn**, plus a green WhatsApp help icon in the top bar of every screen.
- **Edit Profile**: name, email (optional), date of birth (phone calendar), family members (+ / -), community, flat number. The Update button stays grey until something changes.
- **Help & support**: shows +91 63859 11104 (tap to call) and opens a direct WhatsApp chat with Navera.
- **Refer & Earn**: unique code per customer, Tap to Copy, Share (phone share sheet) and Share on WhatsApp with a prefilled message and a link like `https://YOUR-DOMAIN/?ref=CODE`. Opening that link pre-fills the code on sign-up. The reward amount is Owner > Setup > Referral bonus (set 0 to hide the amount until the rules are final).
- The contact number lives in one place: `WA_NUM` / `WA_SHOW` at the top of the script in `public/index.html`.

## Data source: local server or Supabase (rounds A, B and C)
One setting in `public/config.js`: `DATA_SOURCE: 'local'` (default) or `'supabase'`.
- **local**: the app uses `/api` on `server.js` with SQLite, exactly as before.
- **supabase**: the app talks to the Supabase **DEV** project (`navera-dev`, `rnwsmaktsklyyceyjtga`) directly, using the publishable key in `config.js`. Never put a service_role key or any other secret in the app or the repo.

All Supabase calls are in `public/data-supabase.js`. It answers the same requests as `/api` with the same shapes, so the screens do not change.
- **Library:** `@supabase/supabase-js` **2.120.0**, browser build saved at `public/vendor/supabase-js-2.120.0.js` (MIT licence next to it). There is no CDN at runtime, so the Android app works offline-first. To update it, replace the file and the `<script>` tag in `index.html`, and change the version here.
- **Round A (connected):** sign-in by SMS code (`signInWithOtp` / `verifyOtp`, session kept in Supabase's own storage and cleared on this phone at sign-out even offline, the code is always checked, 60-second resend timer: Supabase's minimum), `app_link_account` with the new-customer form (name, apartment, flat, optional referral code), `app_update_profile`, `app_catalog` (packs, prices, apartments, delivery dates and cutoffs), one-time orders with `app_place_order` (pay after delivery, one `client_ref` per checkout attempt), the order list and tracker from the `orders` and `order_items` tables, and `app_cancel_order`. Messages from the database are shown to the customer as they are, for example a wrong referral code or the limit of 5 orders a day (orders in the last 24 hours; cancelled ones do not count). A wrong or expired sign-in code shows the app's own message: "That code didn't work or has expired. Please try again or tap Resend."
- **Round B (connected):** the wallet, with the same screens and words as local mode: the Wallet tab and its balance badge, Add money (on the Wallet page and the inline sheet in checkout), Recent transactions and See all, all from `app_wallet`. The low-balance notice follows its `is_low`. Limits, presets, the recommended amount and test mode come from `app_catalog.wallet`. Add money calls `app_topup_start` with one idempotency key per attempt, sent again on a retry or a double tap, so money is added once; while test mode is on, the test payment sheet's Success, Pending and Failed go to `app_topup_test_result`. Money is only ever added by the database. Checkout starts on Pay after delivery; Wallet can be chosen (tap to add money when it is short) and is sent to `app_place_order` as `p_payment_choice: 'wallet'`. The database holds the amount until delivery, charges it when the order is delivered, and refuses a wallet order the available amount does not cover. Transaction names: Added to wallet, Order NAV-…, Refund for NAV-…, Referral reward, Welcome credit, Adjustment (with its note).
- **Round C (connected):** the weekly plan, with the same screens and words as local mode: Every week at checkout (`app_plan_save` with `p_start_date`, the date chosen; ghee in the same cart is a one-time order on that first date through `p_extra_items` in the same call, so the plan and the ghee are saved together or not at all), the Deliveries tab's plan card and weekly dates with Skip and Undo (`app_plan_skip`), Manage (Change items and Payment method through `app_plan_save`, with the inline Add money for the wallet; Need a break: `app_plan_pause` for 2 or 3 deliveries or until Resume, `app_plan_resume`, `app_plan_cancel`), Home's next-delivery line, the plan-moved notice with Change day (the database moves a plan when the apartment's days change or the customer changes apartment; changing day carries skips and pauses), "None of these days work?" (`app_day_request`) and Rate on delivered orders (`app_rate_order`; "Reviewed" comes from the customer's own `reviews` rows, and a second rating is refused). The plan and its next 5 dates from today come from `app_plan`; a date past its cutoff whose weekly order is still being made (state `preparing`) shows "Being prepared". The database makes weekly orders every 15 minutes after each cutoff; they show from the `orders` table, a plan date with its order shows as the order, and a date never shows twice. Prices are each pack's `weekly_price`; a saving shows only when it is lower than the normal price.
- **Not yet:** Refer & Earn says "Coming soon". UPI is hidden.
- **Checks** (need internet), in Supabase mode against DEV with the test number 9000000002 only (code 123456, no SMS is sent):
  - `node qa/check-supabase-round-a.mjs`: sign-in, profile, one-time orders. Screenshots in `qa/supabase-round-a/`. The orders it makes stay in DEV, cancelled. That another customer cannot see or cancel the order is checked only when `NAVERA_QA_OTHER_PHONE` names a second test number.
  - `node qa/check-supabase-round-c.mjs`: the weekly plan, day requests and ratings, with 9000000002. Screenshots in `qa/supabase-round-c/`. Each run adds one delivery's test money to that wallet the first time and a day request (the database takes 5 a day; after that the check expects its message); the plan and the ghee orders end cancelled. The plan-moved notice and "Being prepared" are shown from a changed `app_plan` answer, since no apartment in DEV stops a weekday; Change day from the notice is real.
  - `node qa/check-supabase-round-b.mjs`: the wallet, with 9000000002. Screenshots in `qa/supabase-round-b/`. Each run adds test money to that customer's DEV wallet (Rs 500 and the inline top-up) and leaves failed top-ups; its wallet order is cancelled. The first run on an empty wallet checks Rs 165 held and Rs 335 available exactly; later runs check the same amounts relative to the starting balance.
- These checks switch the app to Supabase for their own run, and the local-mode checks in `qa/` switch it to local (`NAVERA_DATA_SOURCE`, read by `server.js` only when set), whichever is saved in `config.js`.

## Sign-in code by SMS or WhatsApp (December 2026)
- `public/config.js` has `OTP_CHANNEL: 'whatsapp'` (or `'sms'`). Only the code screen's words change: Supabase makes, sends (its send hook decides SMS or WhatsApp) and checks the code either way, and `verifyOtp` is the same.
- WhatsApp: "We've sent a 6-digit code to your WhatsApp on the number ending in 1234." and "The code comes from our Navera verification number, not our support chat." SMS keeps "Enter the 6-digit code for +91 …".
- Both: Resend is off for 60 seconds ("Resend code in 0:45"), "Didn't get the code? WhatsApp us" under the code box opens the support chat (6385911104) with "Hi, I didn't get my Navera login code." "Code sent" shows only after the code was sent. If sending fails, the phone screen stays, with the reason in plain words and the same WhatsApp link.
- A wrong or expired code (Supabase expires codes after 5 minutes): "That code didn't work or has expired. Please try again or tap Resend."
- Check (local only, nothing is sent): `node qa/check-whatsapp-otp.mjs`. Screenshots in `qa/whatsapp-otp/`.

## Delete account (December 2026)
- **Account** has a **Privacy policy** row (opens https://naverafresh.in/privacy in the browser) and, under *Sign out*, a small **Delete account** link.
- Supabase mode: the sheet first calls `app_delete_account_check()`. While anything blocks deletion it lists only the reasons that apply (an order not delivered yet, an amount due for delivered orders, a wallet balance, with a WhatsApp button to ask for the refund) and has no delete button. Otherwise it explains what is removed and kept; **Delete my account** works once *I understand* is ticked and calls `app_delete_account()`. Database errors are shown as they are. After a delete the app signs out and the welcome screen says *Your account has been deleted.*
- Local mode (server.js + SQLite) shows the same sheet, but deletion only works when connected to Supabase.
- Browser check: `node qa/check-delete-account.mjs` (needs desktop Chrome and internet). It shows what the check really says for 9000000002, then tests every case with answers from the script; `app_delete_account` is never sent to the database.

## Pre-launch UX fixes (December 2026)
- **Home** weekly card: *Skip or pause before the order cutoff.* (the *Save X%* part shows only when a discount is set).
- **Checkout, Every week**: when the first delivery costs more than the weekly amount (ghee added once), one line above the main button says *First delivery ₹… · then ₹… every <weekday>*, from the packs' own weekly prices (`weekly_price` in Supabase mode).
- **Checkout, Pay from wallet** selected: *₹… is set aside now and taken from your wallet after delivery. Cancel before the cutoff and it's freed up again.* For a weekly plan: *Each delivery is paid from your wallet after it arrives. Skip before the cutoff and nothing is taken.*, after *₹… for the ghee is set aside now.* when ghee comes with the first delivery.
- **Deliveries**: Skip on a weekly delivery whose date also has a one-time order first asks *Skip <date>'s paneer? Your one-time order (…, ₹…) is still coming that day.* with *Skip paneer only* and *Go back*. The Undo toast follows the skip as before.
- **Manage** (weekly plan): + and − change a draft only. *New weekly amount ₹… (was ₹…), from <date>* with **Save changes** (one save call per changed plan) and **Undo changes**. Closing Manage drops unsaved changes.
- **Bottom nav**: the Wallet badge is hidden while the balance is ₹0 and the customer has never had anything in the wallet (`/me` returns `wallet_history`: any wallet transaction or top-up attempt).
- Skipping, pausing and cancelling are always worded as *before each order cutoff*, never *any time* (the plan-started screen included).
- Every amount the app suggests adding (*Add ₹…* on wallet notices and checkout, the Add money prefill and its *1 delivery / 3 deliveries* chips) is at least the top-up minimum (`wallet_topup_min`, ₹50; local `/api/catalog` now returns `wallet.min`) and rounded up to the next ₹10.
- **Cancel plan** (Manage > Need a break) asks in the app's own sheet, never the browser's `confirm()`: *Cancel your weekly plan? All upcoming deliveries will stop.* (plus *Your delivery on … is already being prepared and will still arrive.* when one is), with **Keep my plan** and **Cancel plan**. Android Back, Escape and a tap outside keep the plan. The owner dashboard's *Mark whole batch as made* asks in the page too; the app has no `confirm()` or `alert()` left.
- **Wallet shows what is available**: the bottom-nav badge and the top of the Wallet screen show *Available ₹X* (balance minus money held for orders not delivered yet). When something is held, underneath: *Total ₹Y · Held for upcoming orders ₹Z* and *Held money is taken when the order is delivered.* The badge still hides at ₹0 with no wallet history.
- **Checkout's default payment**: *Pay from wallet* when the customer's weekly plan pays from the wallet and what is available covers this checkout (it follows the cart until the customer picks); otherwise *Pay after delivery*. Wallet is never chosen by default when it does not cover the order.
- **Home (2026-12-22)**: no delivery calendar. A signed-in customer with something coming sees one line, *Next delivery: Sat, 26 Dec ›* (*Being prepared: …* once it is too late to change, *On the way: …* once it is out for delivery), which opens Deliveries; with nothing coming, the *Next available delivery* strip as before.
- **Deliveries (2026-12-22)**: *Coming up*, one card per date, earliest first, one-time orders and weekly dates together (a skipped date keeps its card with *Undo skip*); each card has the items, amount, *Change by Fri, 6:00 pm* and one button (Skip, Cancel, or the tracker once it is being prepared). The next 4 dates, then *Show more*. Under it one *Weekly plan* card with Manage (Resume when paused), then Past deliveries (browser checks: `node qa/check-simple-deliveries.mjs`, and against DEV `node qa/check-simple-deliveries-dev.mjs`).
- **One line per item on a day**: Home's day summary adds identical items across that day's orders and plan together (*2 × Ghee 250 ml*, not *1 × Ghee 250 ml, 1 × Ghee 250 ml*).
- **New-customer profile**: after the code is checked, a new customer gets *Where should we deliver?* on its own screen (no number, code or Resend). The name has a placeholder only (*Enter your name*; the label is for screen readers).
- **Apartment search** (sign-up, Edit profile, Saved addresses): type to find a community (every typed word starts a word of the name, case ignored), always ending with *Other: my apartment isn't listed*; the area named "Other" is never listed as itself. Supabase: `app_link_account` / `app_update_profile` get `p_area_id` = Other's id with `p_other_area_name` and `p_address` (always sent on profile updates, since the database clears them when left out). Local mode stores the same fields (`users.other_area_name`, `users.address_line`, `orders.delivery_address`) and seeds an "Other" area (browser check: `node qa/check-profile-signup.mjs`).
- **Only the apartment choice is needed**: the flat (*Flat / house no. (optional)*), the Other *Apartment / community name (optional)* and *Full address (optional)* can all be left empty, with no minimum length, in the app, the Supabase adapter and `server.js` (as in the DEV database's `app_link_account`, `app_update_profile`, `app_place_order` and `app_plan_save`). Under the fields: *Not sure what to fill in? Message us on WhatsApp and we'll note your address.*, opening WhatsApp to the business number from settings (`app_catalog.whatsapp_number`; locally the `whatsapp_number` setting) with *Hi, I'm signing up on the Navera app. Here's my delivery address: *. Wherever the address shows (Home, Account, Saved addresses, checkout, order details, the owner's delivery list), empty parts are left out; an Other customer who left everything blank reads *Other: address to be confirmed on WhatsApp*.
- Browser check: `node qa/check-ux-prelaunch.mjs` (local mode, desktop Chrome). Screenshots in `qa/ux-prelaunch/`.

## Round 3 wording and layout (December 2026)
- Customers never see "cutoff": a delivery's deadline reads *Order or change by Tue, 6:00 pm* (its own day and the live cutoff time); general rules read *by 6:00 pm the day before delivery*.
- Home's deadline is always the one of the delivery shown (`public/delivery-dates.js`, tested by `test-delivery-dates.js`). With nothing planned: *Next available delivery*. While dates load: *Checking delivery dates…*; *No open delivery days right now* only after the server returns none.
- Ghee is mentioned only while `app_catalog` has an active ghee product. Refer & Earn is hidden in Supabase mode.
- Sign-in and checkout link to naverafresh.in/terms, /refunds, /delivery (and /contact on sign-in). Checkout: *Pay now* and *Pay after delivery* (see "Paying at checkout"), *Evening delivery. We'll confirm the time on WhatsApp.*, a gentle flat-number nudge (never blocks the order), *Change address* opens Edit profile at the address.
- Weekly plan: a summary on confirmation, *Change day* on the plan card and in Manage (`app_plan_save` with a new weekday), *Pause or cancel weekly plan*.
- Browser check: `node qa/check-round-3.mjs` (DEV, 9000000001; screenshots in `qa/round-3/`). It never changes an existing plan: with one, the weekly-plan steps are skipped unless `QA_CANCEL_EXISTING_PLAN=1`, which cancels it first.

## Product photos (December 2026)
- Every paneer product uses `public/img/navera-paneer.webp` (alt "Fresh paneer"); every ghee product uses `public/img/navera-ghee.webp` (alt "Navera cow ghee"), shown only while `app_catalog` has an active ghee product. Same on the Home cards, the product details page and the checkout thumbnails (`photo()` in `index.html`); sizes unchanged.
- Browser check: `node qa/check-product-photos.mjs` (DEV, signed out, nothing written; screenshots in `qa/product-photos/`).

## Pay for orders in the app (December 2026)
- **The Pay bar**, above the bottom tabs on Home, Deliveries and Account, shows one thing at a time: "Did you pay ₹565?"
  (our UPI ID, QR or amount was copied for exactly these orders in the last 24 hours), "₹565 to pay", "Checking your payment",
  or "Payment received" once. Only delivered orders count. With items in the cart, Home shows the cart bar instead.
- **The Pay panel** opens from the bar, from **Pay ₹165** on an unpaid order, and from the order confirmation. Three taps:
  Pay, Copy UPI ID, I've paid. Ordering is never blocked, and pay after delivery stays the default.
- **Paying at checkout** (`test-checkout.js`): a one-time order offers **Pay now** (only while `pay_online_enabled` is on and the
  amount is over 0) and **Pay after delivery**, the default. Weekly plans offer only Pay after delivery. Pay now saves the order
  exactly like Pay after delivery (`cod`), then opens the Pay panel for that order and starts Cashfree (`payPlaced` in
  `pay.js`). Closed, failed or not started: the order stays placed, with *Try again* and *View in Deliveries*. The checkout's
  reference is kept for the browser tab, so a refresh while ordering cannot make a second order.
- **I've paid** only tells the team (`app_claim_paid`, no name asked); an admin checks the UPI app and marks the orders paid.
  It is not offered while a Pay now for the same orders is open or with the bank. No buttons or `upi://` links open a UPI app
  directly: Google Pay blocks them.
- **Pay now**: Cashfree (edge function `cashfree-order`), with the same checkout code as Add money
  (`public/cashfree-checkout.js`). Orders are marked paid by the server once Cashfree says PAID; the app shows only what
  the server's check says.
- Files: `public/pay-rules.js` (rules, tested in `test-pay.js`), `public/pay.js` (the bar and the panel), `public/pay.css`.
  Switches: Admin › Settings › Payments (`pay_direct_enabled`, `pay_online_enabled`). Both off: Pay shows nowhere.
- DEV check: `node qa/check-pay-orders-dev.mjs` (Cashfree sandbox, test number 9000000001).

## Build the Android app
The customer app (`public/`) is also an Android app, **Navera Fresh** (`in.naverafresh.app`), made with Capacitor. It runs on Supabase DEV (`DATA_SOURCE: 'supabase'` in `public/config.js`) and needs no `server.js`.

**Once, on your computer**
1. Install **Node 22.13 or newer** and **Android Studio** (accept its suggested setup; it downloads the Android SDK).
2. In this folder, run `npm install`.

**Once, on your phone**
1. Settings > About phone: tap **Build number** 7 times until it says you are a developer.
2. Settings > System > Developer options: turn on **USB debugging**.
3. Connect the phone with a USB cable. When the phone asks *Allow USB debugging?*, tap **Allow**.

**Every time you want the latest app on the phone**
1. Run `npm run android:sync` (copies `public/` into the Android project).
2. Run `npm run android:open` (opens the project in Android Studio). The first time, wait until the bottom bar stops showing Gradle work.
3. At the top of Android Studio, pick your phone in the device list, then press the green **Run** button (triangle, or Shift+F10). The app installs and opens on the phone.

How it behaves: the Android Back button closes an open sheet, then goes back one screen, then from another tab goes to Home, and from Home closes the app. The status bar is brand green with light icons. WhatsApp and phone links open in WhatsApp and the phone app. Icon and splash are the Navera logo on cream (made from `public/logo.png`).
Check: `node qa/check-android-app.mjs` (desktop Chrome, internet) serves `public/` without the server, checks Back, links, the status bar and that nothing calls `/api`. Screenshots in `qa/android-app/`.
`android/` is committed without build outputs or `local.properties`; Android Studio makes those on your computer.

## Switching on the real services
Copy `.env.example` to `.env` and fill in only what you have. The start-up line tells you what is live:
`Login codes: ... | Payments: ... | WhatsApp: ...`

| Service | What to do | Until then |
|---|---|---|
| **Wallet provider** | This local prototype uses the simulator described above. | With the simulator off, starting a top-up returns “Not configured”. |
| **MSG91** (login SMS) | Create an OTP template and get it DLT-approved (required for SMS in India). Put the auth key and template id in `.env`. | Code is shown on screen (test mode only). The app refuses to start in production without it. |
| **WhatsApp Business Cloud API** | Set up a WhatsApp Business account in Meta's developer dashboard, create one *Utility* template whose body is exactly `{{1}}`, wait for approval, then put the token, phone id and template name in `.env`. | Messages wait in Owner > Messages. One tap opens WhatsApp with the text ready. If an automatic send fails, the message also lands there. |

I could test these only against local mock servers that imitate the providers' documented behaviour.
**Do a real test with each provider's test or sandbox mode before taking real customers.**

## Going online
Run it on a host with a **persistent disk** (a small VPS, or Railway/Render with a volume). Serverless hosts that wipe the disk would lose orders.
Use HTTPS. Set `NODE_ENV=production`, `ADMIN_KEY` and the keys above in `.env` (or the host's environment settings).
Back up `navera.db` daily.

## Owner dashboard (/admin)
- **Batch**: kg of paneer, litres of milk, packs per size, *Mark whole batch as made*.
- **Deliveries**: grouped by community and flat. Made / Out for delivery / Delivered, Mark paid, WhatsApp and Call buttons, printable.
- **Messages**: anything not yet sent automatically.
- **Payments due**: delivered orders not yet paid.
- **Trust**: farm story, licences and certificates, hide or show reviews. Add an organic certificate line only once you hold one.
- **Setup**: paneer yield, milk buffer, cutoff hour, repeat saving %, referral bonus, prices, delivery communities and days, add money to a wallet.

## Still placeholders
- Ghee prices (₹350 / ₹680) and sizes.
- Paneer yield (0.16 kg per litre). Measure your real yield. The milk quantity depends on it.
- Farm story and certificates beyond FSSAI (add in Owner > Trust).
- Farm and kitchen photos (put them in `public/farm/`). Terms of use and privacy policy text (the Terms & policies page only summarises how ordering works).
- Delivery fee: shown as Free; add a fee rule if you decide to charge one.
- The word "organic" is not used anywhere. Add it only with certification.

## Files
`server.js` backend and API, `public/index.html` customer app (installable from the phone browser menu), `public/config.js` the data source setting, `public/data-supabase.js` the Supabase calls,
`public/admin.html` owner dashboard, `test.js` automatic checks, `.env.example` the keys you will need.
`capacitor.config.json` and `android/` the Android app, `public/native.js` its Back button, status bar and outside links.

## Website and Android app from the same code (December 2026)
- `public/` runs both as the Android app and as a website in a normal browser (naverafresh.in). `public/platform.js` decides
  once where it runs: `window.NAVERA_NATIVE` is true only inside the Android app (`Capacitor.isNativePlatform()`).
- In a browser no Capacitor plugin is loaded or called: no push notifications, no Cashfree screen, no phone settings, no
  Back-button or status-bar handling. Account › Notifications hides *Notifications on this phone* (and *Open settings*);
  the other three rows and the 🔔 list stay. If the wallet adds money through Cashfree, the website says to use the app.
- **Wallet switch:** when `app_catalog` returns `wallet.enabled = false` (`settings.wallet_enabled`), the Wallet tab, the
  wallet at checkout and in a plan's payment method, every wallet notice and Add money are hidden, on the website and in
  the app. Pay after delivery is then the only choice. Switched on again, it all comes back. Local mode has no such flag.
- Desktop screens show the phone layout, centred, at most 480 px wide, with the page colour around it.
- The Supabase URL and publishable key come only from `public/config.js` (DEV in this repo).
- Browser check: `node qa/check-web-safe.mjs` (desktop Chrome; DEV and local mode, 1280 px and 360 px) writes
  screenshots to `qa/web-safe/`. The order it places is cancelled at the end.

## Refer & Earn, version 1 (December 2026)
- **Off by default.** Owner switch: `settings.referral_enabled` (Supabase). Amounts: `settings.referral_referrer_reward` and `settings.referral_friend_reward` (₹20 each by default). The older `referral_bonus` column is not used.
- **Rewards are not wallet money.** They live in `reward_ledger` (append-only: + earned, − used, + released) and only ever come off an order. The app never sends an amount: `app_place_order` works out the discount (the smaller of the available reward and the products' total), saves it as `orders.reward_discount` and takes it off `orders.total`, so the owner and delivery staff see what to collect. Weekly plan orders take an available reward on their own when they are made.
- **Earning**: a friend signs up with a code (from the link `https://naverafresh.in/?ref=CODE`, which this phone remembers for 30 days, or typed in the optional sign-up box) while the feature is on. When the friend's first sale order is both delivered and paid (either order of updates), each person gets one "earned" row and an app notification. A cancelled or unpaid order never earns it. A wrong code is ignored and sign-up goes on. Existing customers cannot be referred.
- **Cancel** gives a used reward back ("released"), whoever cancels.
- Database: `db/refer-earn.sql` (copy to LIVE as is) and `db/refer-earn-test.sql` (runs every rule in one transaction and rolls it all back). Browser check: `node qa/check-refer-earn.mjs` (DEV, 9000000001, with the feature on and a test reward), then `REFER_OFF=1 node qa/check-refer-earn.mjs` with it off. Screenshots in `qa/refer-earn/`.
