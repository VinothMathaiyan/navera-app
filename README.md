# Navera Fresh app

## Open the customer preview in your browser

[Launch the Navera customer preview on GitHub](https://codespaces.new/VinothMathaiyan/navera-app/tree/codex/customer-preview-wallet-logo)

Choose **Create codespace**. The preview starts automatically. If the shop does not open, select **Ports** and click the globe beside **Navera customer preview** on port **3000**. For a returning session, resume your existing codespace from [Your codespaces](https://github.com/codespaces).

Sign in with the test code shown on screen. Wallet uses simulated credit. Data resets when the preview server restarts.

Ordering, repeat plans (subscribe and save), wallet with Razorpay, SMS login, WhatsApp updates,
batch calculator, order tracking, farm/trust page, reviews, referrals and an owner dashboard,
for paneer and ghee. No packages to install. Needs **Node 22.13 or newer**.

## Try phone sign-in in the preview

Use a fictional Indian mobile number such as `+91 98765 12345`. Select **Send code** and enter the six digits shown on screen. **Resend code** becomes available after 30 seconds. A new customer supplies their name after code verification. A returning customer signs in with the code alone. The preview resets its customer records whenever its server restarts, so try both flows in the same running session.

The verification field supports one-time-code suggestions. On supported HTTPS browsers the live SMS flow also requests WebOTP with the customer's consent. The SMS provider template must end with a line such as `@your-app-domain.example #123456`, using the actual sign-in hostname and the issued code. The preview uses an on-screen code.

## Test pack prices and accessibility in the customer preview

- Open each product photo with Enter. Paneer lists 200 g for ₹165 and 500 g for ₹400. Ghee lists 250 ml for ₹350 and 500 ml for ₹680. Each size has its own quantity control.
- Add two 500 g paneer packs. Open **View cart** with Space and check the ₹800 total. Remove one to see ₹400. Try the same controls on a phone.
- With a screen reader on, activate the empty cart or submit an empty mobile number. Listen for the cart message or validation error.
- To test a delivered order, sign in with **9000000001** and the code shown in the preview. Choose **Orders → Delivered**. The demo customer has one delivered ghee order each time the preview server starts.
- Open **View details** and **Invoice**. Check that the sheet title is announced, Tab stays in the sheet, and Escape closes it and returns focus to the order. The ghee tracker has four stages.
- Open **Rate**. Use Tab to reach the rating group and the arrow keys to select a rating. At three stars, the first three are filled and the last two are outlined. Submit the review and listen for confirmation.

## Run it (test mode, no keys needed)
```
npm start          # customer app: http://localhost:3000   owner dashboard: http://localhost:3000/admin
npm test           # full automatic check, using mock Razorpay / SMS / WhatsApp servers
```
Set `ADMIN_KEY` to enable the owner dashboard. The mock suite supplies its own key. The customer preview launcher uses an in-memory database, limits access to this computer and sets `NAVERA_PILOT=1` for wallet and pay-on-delivery orders. Use Account → Wallet to add simulated credit. Online payments are disabled in the pilot. Data is one file, `navera.db`. Back it up. To reset test data, stop the app and delete it.

## How an order flows (same process as an Akshayakalpa-style subscription app)
1. Customer signs in with an SMS code, saves address (community and flat).
2. Picks paneer / ghee, then *Just once* or *Repeat* (weekly, with the repeat saving applied), picks a delivery day.
3. Pays from the **wallet** (topped up by UPI/card through Razorpay) or on delivery.
4. Until the cutoff (6 PM the day before) the customer can skip, pause, edit or cancel. Repeat plans become real orders at the cutoff and are charged to the wallet automatically. If the wallet is short, that delivery switches to pay on delivery and the customer is told to top up.
5. Owner dashboard **Batch** shows kg of paneer and litres of milk to prepare. One tap, *Mark whole batch as made*, messages every customer.
6. Owner moves orders through **Made, Out for delivery, Delivered** (customer sees a live tracking timeline and gets a WhatsApp message at each step).
7. After delivery the customer can rate the order. Reviews show on the *Our farm* page (owner can hide any).
8. Referral: a new customer who signs up with a friend's code gets the bonus, and so does the friend, after the first delivery.

## Latest round of changes (customer feedback of 2 December)
- **Home**: products stacked one under the other with large photos, one price per pack and one quantity control; delivery banner, *Order again* and the subscribe benefit sit above them; a small FSSAI line links to Our farm & promise; sticky *View cart* bar. Referral moved to Account.
- **Cart** is always the top-right icon. The WhatsApp button moves out of the way if it would sit on a button, stepper or field.
- **One checkout page**: items with quantity, buy once or repeat, only open delivery dates, saved address, payment (UPI / pay on delivery / optional wallet), price summary. Paying never needs a wallet top-up. Tapping twice or retrying a failed payment cannot create a second order.
- **Browse before signing in**: the shop, product pages and cart work without an account; the SMS code is asked only at checkout (cart is kept).
- **Order confirmation page** with order ID and delivery date.
- **Subscribe**: build a plan with frequency and see regular vs subscription price. Plans with the same schedule are grouped, one consolidated delivery calendar with Skip / Undo before cutoff, pause for 1/2/4 weeks, change payment method, quantity changes show the date they start, cancel explains the impact, next payment date shown. A reminder message goes to the customer before each repeat order is processed (Owner > Setup > reminder hours, default 24).
- **Orders**: Upcoming / Delivered / Cancelled, order ID, delivery date, items, payment status, total, cancellation eligibility, View details, Invoice (print or save as PDF), help for that order, Order again. Ghee-only orders use a shorter tracker without the milk-sourcing step.
- **Wallet** (under Account): Transaction History with labels for money added, promotional credit, refunds and order payments; order rows open the order.
- **Account**: saved addresses, wallet, subscriptions, refer & earn, notification preferences, help, our farm, FSSAI & food safety, terms & policies.
- **Our farm & promise**: photos appear automatically from files placed in `public/farm/` (jpg, png, webp). Text follows the reviewed wording.
- Paneer 200 g price in the starting data is now ₹165 (matches the app screens). Your existing database keeps its own prices.
- Business number is now **+91 63859 11104** (call and WhatsApp on Help & support and the floating WhatsApp button): one place, `WA_NUM` / `WA_SHOW` in `public/index.html`.

## Account / About Us section (Task 1)
Account tab > **Edit profile**, **Help & support**, **Refer & Earn**, plus a floating green WhatsApp icon on every screen.
- **Edit Profile**: name, community, flat number. The Update button stays grey until something changes.
- **Help & support**: shows +91 63859 11104 (tap to call) and opens a direct WhatsApp chat with Navera.
- **Refer & Earn**: unique code per customer, Tap to Copy, Share (phone share sheet) and Share on WhatsApp with a prefilled message and a link like `https://YOUR-DOMAIN/?ref=CODE`. Opening that link pre-fills the code on sign-up. The reward amount is Owner > Setup > Referral bonus (set 0 to hide the amount until the rules are final).
- The contact number lives in one place: `WA_NUM` / `WA_SHOW` at the top of the script in `public/index.html`.

## Switching on the real services
Copy `.env.example` to `.env` and fill in only what you have. The start-up line tells you what is live:
`Login codes: ... | Payments: ... | WhatsApp: ...`

| Service | What to do | Until then |
|---|---|---|
| **Razorpay** (wallet top-ups) | Create a Razorpay account, complete business KYC (PAN, bank). Put the key id and secret in `.env`. In the Razorpay dashboard add a webhook to `https://YOUR-DOMAIN/api/pay/webhook` (events `payment.captured`, `order.paid`) with the same secret. Test with the `rzp_test_` keys first. | Wallet top-up is simulated. Or the owner adds money after a UPI payment (Owner > Setup). |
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
`server.js` backend and API, `public/index.html` customer app (installable from the phone browser menu),
`public/admin.html` owner dashboard, `test.js` automatic checks, `.env.example` the keys you will need.
