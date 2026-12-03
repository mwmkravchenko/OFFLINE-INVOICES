# Offline Invoices

A simple invoicing app for your phone. Make invoices and estimates, keep a client list, record payments, and send a PDF from the share sheet. It works with no internet connection, and nothing is sent to a server: your data stays on your phone.

Made for small Canadian businesses and sole proprietors, but any business can use it.

## Install on your phone

First open the app's web address (wherever it is hosted; see "Host it yourself" below to put up your own copy). Then add it to your home screen:

**Android, Firefox**
1. Open the site in Firefox.
2. Tap the menu (three dots).
3. Tap **More** if you don't see the next option.
4. Tap **Add app to Home screen**.
5. Tap **Add**.

**Android, Chrome**
1. Open the site in Chrome.
2. Tap the menu (three dots).
3. Tap **Add to Home screen** or **Install app**.
4. Tap **Install**.

**iPhone, Safari**
1. Open the site in Safari.
2. Tap **Share** (the square with an arrow pointing up).
3. Tap **Add to Home Screen**, then **Add**.

**Computer, Chrome or Edge**
1. Open the site.
2. Click the install icon at the right end of the address bar.
3. Click **Install**.

Open it from the home screen. The first screen asks for your business details.

**Your data lives only on that device, in that browser.** Nothing is sent to a server. Back up regularly (More → Back up / restore) and keep the file somewhere safe, such as Google Drive or Proton Drive. In Firefox the backup is saved to Downloads instead of opening the share sheet.

## What it does

- Invoices and estimates, with one tap to turn an estimate into an invoice
- Clients, saved items you reuse, several payments per invoice (part paid, paid, overdue)
- PDF invoice made on the phone, with your logo, business number and payment info
- Canadian sales tax for every province and territory, plus "No tax" and a custom rate:
  - GST 5%: Alberta, Northwest Territories, Nunavut, Yukon
  - HST 13%: Ontario. HST 14%: Nova Scotia (since April 1, 2025). HST 15%: New Brunswick, Newfoundland and Labrador, Prince Edward Island
  - GST 5% + QST 9.975%: Quebec
  - GST 5% + PST 7%: British Columbia. GST 5% + RST 7%: Manitoba. GST 5% + PST 6%: Saskatchewan
  - Each part prints on its own line (for example GST and QST). Rates are from the CRA's "GST/HST calculator (and rates)" page; check it if rates change.
- "0% export" button for clients outside Canada
- Sales tax report by quarter, and a summary CSV for your accountant
- Import clients (CSV) and an Invoice Simple summary export
- Backups through the share sheet

## Host it yourself

1. Put the `app/` folder on any https web host (for example GitHub Pages, Cloudflare Pages or Netlify). There is no build step.
2. Open the address on the phone and add it to the home screen (see "Install on your phone" above).
3. Open it from the home screen. The first screen asks for your business details: name, tax number, address, logo, payment info, tax province, currency and invoice numbering. You can change all of it later under More → Settings.

After the first load it works with no signal.

To try it on a computer: `cd app && python3 -m http.server 8080`, then open http://localhost:8080.

## Your data

- Everything is kept in the browser's storage on that phone (IndexedDB). Nothing is uploaded anywhere.
- If you clear Chrome's data for the site, uninstall the app, or lose the phone, the data is gone unless you have a backup.

## Backups

More → Back up / restore → **Back up now** opens the share sheet. Pick Google Drive, Proton Drive, email or any app that can save a file. You can include a PDF of every invoice. The app reminds you when the last backup is more than 7 days old (you can change the number of days).

To move to a new phone, install the app there and tap **Restore a backup** on the first screen.

## Tests

The tests drive the real app in headless Chromium with made-up sample data:

```
npm install
npx playwright install chromium
node test/run-tests.js
```

They need `pdftotext`, `pdfinfo`, `pdftoppm` and `pdfimages` (poppler-utils). Output goes to `test-output/`, which git ignores.

## Licence

MIT, see `LICENSE`. Bundled libraries keep their own licences: jsPDF (`app/vendor/jspdf.LICENSE`, MIT) and fflate (`app/vendor/fflate.LICENSE`, MIT).

This app is not tax or accounting advice. Check which tax applies to your sales with the CRA or your accountant.
