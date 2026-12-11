// OLD ADDRESSES THAT MOVED (Search Console, 3.12.2026: "Not found (404)" became a reason pages are not indexed).
// GitHub Pages cannot answer with a real redirect, so each old address gets a tiny page that sends the visitor on at
// once (meta refresh 0, which Google reads as a permanent redirect) and names the new address as canonical. The pages
// are noindex and stay out of sitemap.xml. Run: node build-moved.mjs (then node check-site.mjs).
//
// Only addresses whose page moved are here. Addresses removed on purpose stay a 404, which is the right answer for
// them: /accessibility/ (removed at Aviv's word, 26.8), /affiliate/ (Aviv 3.9: "delete the redirect", the partners use
// their own subdomain), the old brand images (Aviv 14.11: off Google), and a misspelt verification file.
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";

const MOVED = [
  ["preview-chat", "/"],     // the phone chat preview of 29.11 became the home page on phones the same day
  ["journey", "/"],          // the front door in August
  ["opali", "/opli/"],       // the referral link was renamed (30.8)
  ["go/opali", "/opli/"],    // its first address (29.8)
  ["privacy.html", "/privacy/"], // the July site's privacy page
];
const MARKER = "<!--somechtours-moved-->";
// The business's one phone number (the bot's WhatsApp), read from build-data/contact.json by every builder and the check.
const WA_NUMBER = JSON.parse(readFileSync("build-data/contact.json", "utf8")).whatsapp;
const WA = `https://wa.me/${WA_NUMBER}?text=` + encodeURIComponent("היי, אשמח להזמין כרטיס");

const page = (to) => `<!doctype html>${MARKER}<html lang="he" dir="rtl"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>הכתובת עברה | סוכן הטיול</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="https://somechtours.com${to}">
<meta http-equiv="refresh" content="0; url=${to}">
<link rel="icon" href="/favicon.ico" sizes="any">
<script defer src="/brand/track.js?v=5"></script>
</head><body style="font-family:system-ui,Arial,sans-serif;text-align:center;padding:40px 18px">
<p>העמוד עבר: <a href="${to}">להמשך</a></p>
<p><a href="${WA}">שלחו לי הודעה</a></p>
</body></html>
`;

for (const [from, to] of MOVED) {
  const file = from.endsWith(".html") ? from : `${from}/index.html`;
  // Never over a real page: only a file this script wrote (or none) is written.
  if (existsSync(file) && !readFileSync(file, "utf8").includes(MARKER)) throw new Error(`${file} is a real page; not replacing it`);
  if (!from.endsWith(".html")) mkdirSync(from, { recursive: true });
  writeFileSync(file, page(to));
  console.log(`  /${from}${from.endsWith(".html") ? "" : "/"}  ->  ${to}`);
}
console.log(`built ${MOVED.length} moved address(es)`);
