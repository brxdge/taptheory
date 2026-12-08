# Tap Theory on Railway

Files: server.js, package.json, public/ (the website), private/campaign.html (the hidden Jackpot City page), apps-script.gs (goes in Google, not Railway).

## 1. Google Sheet (your spreadsheet and your email alerts)
1. Open your Google Sheet > Extensions > Apps Script.
2. Replace everything with the contents of `apps-script.gs`, then put YOUR secret back on the SECRET line (same text as Railway's SHEET_SECRET).
3. In the editor's function dropdown pick `authorize`, click Run, and allow access (Drive + email). Do this once.
4. Deploy > Manage deployments > pencil icon > Version: New version > Deploy. The Web app URL stays the same.

## 2. Railway
Variables: `SHEET_WEBHOOK_URL`, `SHEET_SECRET`. Optional: `CAMPAIGN_SLUG` (changes the secret campaign link).
Push the files to GitHub; Railway redeploys automatically.

## Hidden Jackpot City page
Link: https://YOUR-DOMAIN/jackpot-city-k7q2  (not in the menu, not linked anywhere, marked noindex)
Edit the steps and the Jackpot City link at the top of the <script> in private/campaign.html (JC_URL and STEPS).
