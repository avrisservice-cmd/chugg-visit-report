# Connect the AVRIS Visit Report tool to Google Drive and Sheets

Do this once, signed in to the Google account that should own the records (avrisservice@gmail.com).
It takes about five minutes. After it, every generated report gets the next number and is filed automatically.

## 1. Add the script

1. Open script.google.com and choose **New project**.
2. Delete the sample code. Open `AVRIS_Register_Code.gs`, copy everything and paste it in.
3. Press **Save** (disk icon). Name the project "AVRIS Register".

## 2. Create the folder and register, and give permission

1. In the toolbar pick the function **setup** and press **Run**.
2. Choose **Review permissions** and pick your account.
3. Google says "Google hasn't verified this app". This is your own script. Choose **Advanced**, then **Go to AVRIS Register (unsafe)**, then **Allow**.
4. Check My Drive: a folder **AVRIS Visit Reports** now exists with a Sheet **AVRIS Visit Report Register** inside it.

## 3. Publish it as a web app

1. Choose **Deploy**, then **New deployment**. Click the gear and pick **Web app**.
2. Set **Execute as: Me** and **Who has access: Anyone**. Choose **Deploy**.
3. Copy the **Web app URL**. It ends in `/exec`.

## 4. Connect the tool (on every phone or computer that creates reports)

The tool now has this register's URL and key built in, so new devices are connected automatically. The steps below are only needed to point a device at a different script.


1. Open `AVRIS_Visit_Report.html`, tap your name on Home to open Settings.
2. Under **Google Drive** paste the Web app URL and the access key. The key is the value of the `ACCESS_KEY` line near the top of the script.
3. Tap **Save and test**. You should see "Connected to Google Drive".

## 5. Turn on Email to AVRIS team (once, after updating the script)

The report screen has an **Email to AVRIS team** button. It sends a ready-made email (subject, summary of the visit, optional note) with the report attached as PDF and Word. The script sends it from this Google account, so it needs the new code and one extra permission.

1. Open the AVRIS Register project on script.google.com. Select all the code, delete it, and paste the whole of `cloud/Code.gs` from this folder. The access key is already filled in. Press **Save**.
2. Pick **setup** in the toolbar and press **Run**. Google asks for permission again, now including **Send email as you**. Choose **Advanced**, **Go to AVRIS Register (unsafe)**, **Allow**.
3. **Deploy**, **Manage deployments**, the pencil, **Version: New version**, **Deploy**. The web app URL stays the same, so the tool keeps working.
4. In the tool, Settings, Google Drive, press **Test connection**. If it warns that the script is an older version, step 3 did not complete.

Emails can go to any address (`ALLOW_ANY_RECIPIENT = true` near the top of the script). Anyone with the tool's HTML file holds the access key and could send mail through this account, so share the file only inside AVRIS. To limit recipients again, set it to `false`: then only `EMAIL_DOMAINS`, this Google account and `EXTRA_EMAILS` are allowed. Deploy a new version after any change. Every email sent is logged in the register's **Emails** tab. A free Gmail account can send to about 100 recipients a day.

## 6. Update for report types, hour metre and customer email (November 2026)

The tool now has pre-installation and post-installation reports, an hour metre spreadsheet, and an email that tells the customer they approved the report. The script needs the new code once.

1. Open the AVRIS Register project. Select all the code, delete it, and paste the whole of `cloud/Code.gs`. Press **Save**.
2. Pick **setup** and press **Run**. Allow it if Google asks again.
3. **Deploy**, **Manage deployments**, the pencil, **Version: New version**, **Deploy**. The URL stays the same.
4. In the tool, Settings, Google Drive, press **Test connection**. It shows links to the register and to **Hour metre readings**.

What changes:
- Post-installation reports are numbered `Avris/CHUGG/P.I/001/26-27`, with their own counter. Pre-installation stays `Avris/CHUGG/S.A/...`. Their Drive folders start with `PI` so the two series never clash.
- The **Reports** tab gets six new columns at the end: Type, Report date, Approved by (customer), Customer mobile, Customer email, Customer notified. Old rows stay as they are.
- A new tab, **Hour metre readings**, gets one row per post-installation report: reading, previous reading, hours since then, average hours per day, and a link to the meter photo.
- The customer email (subject `AVRIS visit report <number> approved`, their copy of the PDF attached) goes to any address and is logged in the **Emails** tab as "Customer approval".

## What happens at Generate

- The report gets the next number from one shared counter, for example `Avris/CHUGG/S.A/014/26-27`. The count restarts at 001 on 1 April.
- Drive: `AVRIS Visit Reports / 26-27 / 014 - Customer Name /` holds the PDF, Word file, CSV, `report data.json` and a `Photos` folder.
- The Sheet **Reports** tab gets one row per report with a link to the folder and the PDF. The **Numbers** tab logs every number issued.
- Deleting a report marks its row **Void**. Its number is never reused.
- Generate needs an internet connection. If the upload fails after the number is issued, the report shows "Not saved to Google Drive yet" with a **Retry** button, and the tool retries by itself when the phone is back online.

## Good to know

- Drafts show `---` as the number until Generate. The number field is read-only once connected.
- Reports generated before you connected are not uploaded and keep their old numbers.
- `report data.json` has the same format as Settings, Download backup. Restore it from Settings to reopen a report on another device.
- Keep the web app URL and the access key private. To change the key, edit `ACCESS_KEY` in the script, then **Deploy, Manage deployments, Edit, New version, Deploy**, and enter the new key in each device's Settings.
- Changing the script later: the same **Manage deployments** steps keep the same URL.
- Open the tool in Chrome, Edge or Safari. Some preview panes block connections to Google.
- Share the Drive folder or the Sheet with colleagues from Drive in the normal way. The script's data stays private to your account until you do.

## 7. Update for the master login and CRM in Cc (December 2026, protocol 4)

1. Open the script, select everything in Code.gs and paste the new `cloud/Code.gs` over it.
2. Check the line `const ADMIN_PASSWORD = '...'`. This is the master login password. Change it to your own if you like (at least 8 characters), and keep it private.
3. Save. Choose Deploy, Manage deployments, the pencil icon, Version: New version, Deploy. The URL stays the same.
4. In the app: Profile, Master login, type the password. The register list should appear.

## 8. Update for installation reports and the shared testing switch (December 2026, protocol 5)

1. Open the script, select everything in Code.gs and paste the new `cloud/Code.gs` over it. Keep your own `ADMIN_PASSWORD` line if you changed it.
2. Save. Choose Deploy, Manage deployments, the pencil icon, Version: New version, Deploy. The URL stays the same.
3. In the app: sign in as Bharath V, open the master tools and press Test connection. It should say script version 5.

What changes:
- Installation reports are numbered `Avris/CHUGG/I.R/001/26-27`, with their own counter. Their Drive folders start with `IR`. Until the script is updated, installation reports can be filled in and previewed but not generated.
- Test data for employees is allowed or blocked in the script. When Bharath V changes it in the master tools, every device follows the next time it opens the tool or the home screen. Until he blocks it, employees may use test data.

## 9. Three registers, one per report type (December 2026, protocol 6)

1. Open the script, select everything in Code.gs and paste the new `cloud/Code.gs` over it. Keep your own `ADMIN_PASSWORD` line.
2. Save. Pick the function `setup` and press Run. The log shows the links to the three new spreadsheets.
3. Choose Deploy, Manage deployments, the pencil icon, Version: New version, Deploy. The URL stays the same.
4. In the app: sign in as Bharath V and press Test connection. It should say script version 6, and the master tools show one link per register.

What changes:
- Pre-installation, Installation and Post-installation reports each go to their own spreadsheet in the `AVRIS Visit Reports` folder:
  `AVRIS Visit Report Register - Pre-installation`, `- Installation` and `- Post-installation`.
- Each spreadsheet has its own Reports, Numbers and Emails tabs. Hour metre readings are in the Post-installation one.
- A register from an earlier version (the single `AVRIS Visit Report Register`) is left as it is and no longer written to.
  Reports generated before this update stay in it; reports generated after it go to the new spreadsheets.

## 10. One master register built around customers (December 2026, protocol 8)

The three registers are replaced by one spreadsheet, **AVRIS CHUGG Master Register**, in the `CHUGG Visit Reports`
folder. It is already filled in: 64 customers (60 from the customer list, Flora Canteen, Hyundai Mobis and two TEST
customers) and all 14 reports issued so far. The old registers are kept as they are (copies are in
`Register backups 2026-12-16`) and are no longer written to after this update.

Do the steps in this order. Until step 3 is done the app keeps saving to the old registers as before.

1. **Move the secrets out of the code** (once). In the script editor open **Project Settings** (gear icon), scroll to
   **Script Properties**, choose **Add script property** and add two:
   - `ACCESS_KEY`: the value between the quotes on the line `const ACCESS_KEY = '...'` of the code that is there now.
   - `ADMIN_PASSWORD`: the value on the line `const ADMIN_PASSWORD = '...'`.
   Press **Save script properties**. The new code reads them from here, so they never appear in GitHub again.
2. Open **Editor**, select everything in Code.gs and paste the new `cloud/Code.gs` over it. Save.
3. Pick the function `setup` and press **Run**. The log shows the master register link and
   "Caught up: N report(s) copied". Any report generated between the migration and now is copied in and given a customer.
4. **Deploy, Manage deployments**, the pencil, **Version: New version**, **Deploy**. The URL stays the same.
5. In the app sign in as Bharath V and press **Test connection**. It should say script version 8, and every register
   link now opens the master register.

What changes:
- **Customers**: one row per customer site, ID `AVC-0001` onwards. IDs are issued by the script under a lock (two phones
  can never get the same one) and are never changed or reused. A merged customer keeps its ID with Status `Merged` and
  `Merged into` pointing at the surviving ID; its reports count towards the survivor.
  The grey-green columns on the right (pre-installation, installation, post-installation reports, last visit, next action)
  are formulas: do not type in them.
- **Reports**: one row per report with its customer, type (S.A / INST / P.I), number, status (Draft / Completed / Void),
  links to the PDF, Word file, report data and folder, and how the email and WhatsApp went.
- **Customer View**: pick a customer ID in the yellow box to see its details and every report, oldest first.
- **S.A details, INST details, P.I details, Hour metre readings, Numbers**: every field of every report, as in the old registers.
- **Staff, Outbox, Errors, Feedback**: Outbox logs every email sent; Errors logs every request the script refused.
- Until the app has a customer picker, a report is matched to a customer when the customer name AND mobile both match a
  customer. If not, the script makes a new **Provisional** customer for the master login to approve or merge.
- Every write finds its column by the header text in row 1, so moving a column by hand does not break saving.
  Header rows, Customer IDs and the formula columns are protected; only avrisservice@gmail.com can change them.

## Keeping it working

- **Never choose Deploy, New deployment again.** A new deployment gets a new URL, and every phone stops saving
  until the app is rebuilt with it. To change the script: Deploy, Manage deployments, the pencil icon,
  Version: New version, Deploy. The URL stays the same.
- Keep the `ACCESS_KEY` script property identical to the key in `src/cloud.js`. If one changes, the other must too.
- The script runs as avrisservice@gmail.com. Do not delete the `AVRIS Visit Reports` folder or the master register.
  The script finds the register by the `MASTER_ID` script property.
- Rename columns only together with the script: it finds every column by its header text.
- Tests: `node cloud/test/run.js` runs the script against in-memory stand-ins for Sheets and Drive, with made-up data only.
- The app retries on its own: requests that are safe to repeat are tried up to four times, reports not yet in Drive
  are retried every minute while the app is open, when it comes back on screen and when the internet returns.
  Emails are never repeated automatically, so nobody gets one twice.

## 11. Customer step in the app (December 2026, protocol 9)

1. Script properties (Project Settings, Script Properties), once:
   - `ADMIN_EMAIL`: where "New customer to approve" emails go (Bharath V). Without it they go to avrisservice@gmail.com.
   - `APP_URL`: the app's web address (the Cloudflare Pages address, or the custom domain; see step 15). The approval email then links straight to the customer in the app.
2. Paste the new `cloud/Code.gs`, Save, then **Deploy, Manage deployments**, the pencil, **New version**, **Deploy**.
3. Publish the app (merge the branch into `main`; Cloudflare Pages rebuilds). The app needs script version 9 for the customer step.

What changes:
- Every new report starts with **Which customer?**: type the customer ID, name or mobile number and tap the customer. The
  report starts with the customer's details, contact and CHUGG size filled in; a post-installation report also gets the
  plant serial number, installation and commissioning dates and the last hour metre reading from earlier reports.
  **Previous visits** lists the customer's S.A, INST and P.I reports with dates and links.
- Not in the list? **Add a new customer**: it is saved as Provisional and the report carries on at once. Without internet
  it waits on the phone (shown as NEW-xxxxxx) and is sent when the phone is back online; Generate sends it first.
  Bharath V gets an email with the details and a link to approve it.
- Every report carries its Customer ID to the register. A draft without a customer must have one picked before Generate.
- Master login, **Customers**: approve, edit or merge customers, and add customers directly (Active at once). Only the
  master login can do this; the script checks the password for every change.
- The customer list is kept on the phone, so search works offline. It refreshes when the app opens, when the internet
  returns and every 15 minutes.
- Browser test with the fake script and made-up data: `python3 build.py && python3 cloud/test/browser_clients.py`.

## 12. Upload reliability (December 2026, protocol 10)

1. Paste the new `cloud/Code.gs`, Save, pick `setup` and press **Run**. Google asks for one more permission
   ("allow this application to run when you are not present"): it is for the daily check. Allow it.
   The log says "Daily health check set for about 7 am every day".
2. **Deploy, Manage deployments**, the pencil, **New version**, **Deploy**.
3. Publish the app (merge the branch). The app checks on start that the script is version 10 or later and warns on Home if not.

What changes:
- **Generate works without internet.** The report is completed on the phone and waits in the outbox. When the phone is
  online it gets its number and uploads by itself (when the app opens, when the internet returns, and every minute while
  it is open). Sending to the customer waits until the number is issued.
- A **Waiting to upload (n)** badge at the top shows anything not yet in the register. Tap it for details, Upload now
  and Download backup. Closing the app while something is waiting asks for confirmation.
- Upload order: the register row first (small), then each file in its own request with the report's Submission ID,
  then the row again with the links. Files already uploaded are skipped after a closed tab or a lost connection.
- Photos are stored at 1600 px on the long side, JPEG quality 0.7 (about 100 to 450 KB each).
- A customer email whose answer was lost is never sent twice: each send carries a Send ID, and the script answers a repeat
  with the earlier result (column **Send ID** in Outbox).
- Text longer than 45,000 characters is cut in the sheet with a note; the full report is always in `report data.json`.
- **Daily check** (`dailyHealthCheck`, about 7 am): opens the master register, writes a test file to the Drive folder,
  checks Drive space (warns at 95%) and the email quota (warns under 10). Problems are emailed to `ADMIN_EMAIL` and
  avrisservice@gmail.com and logged in **Errors**. If the script's permission itself has expired, the check cannot run;
  Google then emails avrisservice@gmail.com that the trigger failed. Run `setup` again to renew the permission.
- Tests: `node cloud/test/run.js` (script) and `python3 cloud/test/browser_reliability.py` (airplane mode, closed tab,
  lost answers, 20 photos, two phones), made-up data only.

## 13. Visited by and the Staff list (December 2026, protocol 11)

1. Paste the new `cloud/Code.gs`, Save, **Deploy, Manage deployments**, the pencil, **New version**, **Deploy**.
2. Publish the app. Then, in the master login, open **Staff** and set each person's role (Technician, Report writer or Both).
   Technicians (and people whose role is not set yet) appear as buttons in the app.

What changes:
- **Prepared by** is the name the person signed in with. It is filled in when the report is made and cannot be changed.
- **Visit carried out by** (step 1 of pre- and post-installation reports): "I did this visit myself" is ticked. Untick it
  to tap one or more technicians from Staff, or Other to type names. Installation reports use "Who installed the plant?"
  for this, which now also offers the technicians from Staff.
- PDF, Word, email and WhatsApp: one line "Visited and prepared by: Name" when it is the same person; otherwise
  "Visited by: Names" and "Prepared by: Name", then "Approved by". The post-installation form's "Name" field shows who visited.
- The Reports tab and the three detail tabs get **Visited by** next to Prepared by (a new column at the end of the detail tabs).
- Master login, **Staff**: add people, change role, mobile and email, or untick Active. Nobody is deleted.
- Test: `python3 cloud/test/browser_visited.py` (made-up data only).

## 14. Failure alerts, WhatsApp check, Sentry and Feedback (December 2026, protocol 12)

1. In the LIVE script, fill the alert list near the top (it stays empty in GitHub because the repository is public):
   `const ADMIN_ALERT_EMAILS = ['someone@avristech.com', 'other@avristech.com'];`
   While it is empty, alerts go to avrisservice@gmail.com. It replaces the `ADMIN_EMAIL` script property (no longer used).
2. Paste the rest of the new `cloud/Code.gs` around it, Save, pick `setup` and press **Run** (it adds the 7 pm summary
   trigger next to the 7 am check), then **Deploy, Manage deployments**, the pencil, **New version**, **Deploy**.
3. Sentry (optional, free Developer plan), see below. Then publish the app.

What changes:
- **Failure alerts.** Every email send, Drive write and sheet write in the script is checked. A failure writes a row to
  **Errors** (time, user, customer ID, report number, what failed, the error, app version, device) and emails
  `ADMIN_ALERT_EMAILS`. The same error is emailed at most once every 10 minutes (the Alert column says "batched").
  Requests refused on purpose (bad input, no permission) are logged as "not alerted". At about **7 pm** a summary of the
  day's failures is emailed, only if there were any.
- Failures only the phone can see are sent to the script and alerted the same way: an upload that fails three times
  while online (for example a Google sign-in page instead of the register), and WhatsApp messages not confirmed.
- **WhatsApp** goes through a wa.me link, so the app cannot see delivery. When the person comes back to the app it asks
  "Did the WhatsApp message send?". No, or no answer within 10 minutes, is logged and alerted. The Reports tab shows the
  WhatsApp status (sent and confirmed, not sent, not confirmed within 10 minutes, or waiting). If the app is closed, the
  10 minutes are checked the next time it opens. No WhatsApp API is used, so there is no API response to check.
- **Feedback** button on every screen (right edge): Bug, Wrong data or Idea, a description and an optional picture.
  The app version, user, report number, device, outbox count and the last 20 log lines are attached. Saved in the
  **Feedback** tab (Status New), emailed to the admins, queued on the phone when offline. Master tools, **Feedback**: mark
  In progress or Fixed, with a reply.
- **App version** (build date and commit, for example 2026.12.16-80674df) is sent with every request and feedback.

### Sentry (crash reports from the phones)

1. Go to sentry.io and sign up (the free Developer plan is enough: one user, 5,000 errors a month).
2. Create a project: platform **Browser JavaScript**, name `avris-visit-report`, alerts "Alert me on every new issue".
3. Open **Settings, Projects, avris-visit-report, Customer Keys (DSN)** and copy the DSN
   (it looks like `https://abc123@o456.ingest.sentry.io/789`).
4. In **Settings, Projects, avris-visit-report, Security & Privacy** turn on **Data Scrubber**, **Use Default Scrubbers**
   and **Prevent Storing of IP Addresses** (a second safety net; the app already scrubs).
5. Put the DSN in `src/cloud.js` (`window.AVRIS_SENTRY_DSN = ... || 'https://...'`) and publish the app. The DSN is not a
   secret: every browser that loads the app can see it. With it empty, Sentry is off.

The app sends crashes and unhandled promise errors, tagged with app version, signed-in user, report type and report
number. It never sends customer names, phone numbers or emails: `sendDefaultPii` is off, click breadcrumbs are off,
and `beforeSend` replaces the open report's customer details, every customer name on the phone, and any phone number or
email address. The SDK (8.55.2) is built into the app file (`vendor/sentry/`), so it works with poor signal.

Tests: `node cloud/test/run.js` and `python3 cloud/test/browser_alerts.py` (made-up data only).

## 15. Hosting on Cloudflare Pages (December 2026)

1. dash.cloudflare.com, sign up (free) with avrisservice@gmail.com. **Workers & Pages**, **Create**, **Pages** tab,
   **Connect to Git**, GitHub, authorise only the repo `avrisservice-cmd/chugg-visit-report`.
2. Project name: e.g. `avris-visit-report` (address `https://avris-visit-report.pages.dev`). Production branch `main`.
   Framework preset: None. Build command `python3 build.py`. Build output directory `dist`.
   Environment variable `PYTHON_VERSION` = `3.13`. **Save and Deploy**.
3. Settings, Builds: **Preview deployments: None** (previews of other branches would talk to the live script).
4. In `src/cloud.js` set `window.AVRIS_HOME_URL` to the address and `AVRIS_OLD_UNTIL` to the last day of Netlify; push
   to `main`. Both sites rebuild; the Netlify one now shows the "new address" banner.
5. Script Properties: `APP_URL` = the new address.
6. Custom domain (optional): Pages project, **Custom domains**, **Set up a domain**, e.g. `reports.avristech.com`. If
   avristech.com's DNS stays with its current provider, add there: `CNAME  reports  avris-visit-report.pages.dev`
   (TTL auto/3600). Cloudflare issues the certificate itself; it shows Active within minutes to a few hours.
7. After the end date: Netlify, Site configuration, **Delete site** (or keep a `_redirects` file with
   `/*  https://<new address>/:splat  301` for a while instead).

## 16. "Client" becomes "Customer" (December 2026, protocol 13)

Paste the new `cloud/Code.gs`, Save, then **Deploy, Manage deployments**, the pencil, **New version**, **Deploy**.
On the first request after that, the script renames the tabs **Clients** to **Customers** and **Client View** to
**Customer View**, and the headers **Client ID** and **Client name** to **Customer ID** and **Customer name** (Customers,
Reports, Outbox, Errors). Rows, IDs (AVC-0001 ...), formulas and links are not touched; Google keeps every formula
pointing at the renamed tabs. A copy of the register was made first (Drive backup folder, 16 Dec 2026).
