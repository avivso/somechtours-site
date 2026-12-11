# somechtours-site: rules for anyone changing the site

This repository is the public site somechtours.com. **It is public, and so is every file in it** (see `.gitignore`):
no secrets, no customer data, no supplier or seller names, not even in a comment.

## The working rules

The ten working rules Aviv approved on 9.12.2026 are at the top of `../CLAUDE.md` (the project folder on the Mac) and
bind every change here: change it where it is born, removed means a search finds nothing, ended means removed at that
moment, every switch has an owner and an end date, one decision one place, tests check facts, a builder owns a part,
only Main writes RULES.md, data goes to Aviv as charts in percent, each push says what it removed. They are written
once, there; this is a pointer, not a copy.

## A push to `main` goes live only after its check passed (since 2.12.2026)

GitHub runs `node check-site.mjs` on every push to `main` and publishes only when it passed
(`.github/workflows/site-check.yml`: the "check" job, then the "deploy" job; about two minutes in all). A failed check
publishes nothing: the live site stays as it was and the commit gets a red mark. That file's head says which two GitHub
settings make it so and the two commands that go back to the old way (GitHub publishing `main` by itself).

1. **Before every push, run `node check-site.mjs`.** It must end with `OK`. It reads files only (no browser, no
   network) and takes about a second. Each problem is one line that starts with `FAIL`.
2. **Once on every computer that pushes, run `node tools/install-hooks.mjs`.** After that git itself checks the
   commit before any push to `main` and stops the push when the check fails. `git push --no-verify` skips the hook
   only: GitHub still checks and still refuses to publish a failing commit.
3. **After a push, see that it arrived:** `gh run watch` (or `gh run list -L 3`), then look at the live page. A red run
   means your change is NOT live and neither is anything pushed after it until the check passes again.
4. A run whose "Check the site" is green and whose "Publish the site" is red means GitHub tripped, not your commit
   (it happened on the first night, 2.12.2026; the job now tries twice by itself). The live site is still the version
   before. Publish again with `gh run rerun <run id> --failed`, or `gh workflow run site-check.yml --ref main`.

## The weekly price refresh (installed 2.12.2026)

The route pages' "מ-₪X" is read again once a week by `scripts/weekly-refresh.sh`, on the bot's server (it can do the
fare searches; this repository cannot). The script's head is the full description. In short:

- **When:** Sunday 23:30 UTC (Monday 01:30 in Israel in winter, 02:30 in summer), from the server user's crontab, niced.
- **What:** it resets its own copy of this repository (`~/site-refresh/site`, nobody works there) to `origin/main`,
  reads all routes with `scripts/route-prices.mjs`, rebuilds the pages, runs `node check-site.mjs`, commits, pushes to
  `main` with its own key (the deploy key "box1 weekly price refresh" on this repository, nothing else), and waits to
  see a changed route page live. The push goes through the same gate as everyone's.
- **It pushes nothing** when a route could not be read twice, when the check fails, or when the reading looks broken
  (many routes losing their price or jumping at once). The site then stays as it was.
- **A big move** (a page's figure moving more than 40%, or leaving ₪10 to ₪2,000) is held: that route keeps its
  figure and its old date until a second reading, at least 5 days later, lands within 15% of the first. To let one
  through by hand after looking: `SITE_REFRESH_ACCEPT=slug,slug ~/site-refresh/site/scripts/weekly-refresh.sh`.
- **The date** on a page ("נבדק ב-") is the day the price was last verified, also when the figure did not change.
- **Cost:** fare searches and one exchange-rate lookup (about 560 calls, 15 to 40 minutes). No model calls.
- **Where to look:** on the server, `~/site-refresh/log/refresh.log` (one line per run, `OK` or `FAILED` with the
  reason), `~/site-refresh/log/run-<day>-<time>.log` (everything that run printed), `~/site-refresh/status.json` (the
  last run). A failed run, a push that did not go live, and a route unread for 14 days each put one line on the
  business's status page (page only, no phone). The last net is rule 3 below: prices older than 25 days fail the check.
- **By hand:** `nice -n 19 ~/site-refresh/site/scripts/weekly-refresh.sh` on the server (never on a laptop: the script
  refuses to run outside its own copy). `SITE_REFRESH_NO_PUSH=1` stops after the check.
- **To stop it:** remove its line from the server's crontab (`crontab -e`). To cut its access: delete the deploy key
  "box1 weekly price refresh" in this repository's settings on GitHub.
- The reader's settings (the fare source's address, the markup, the order minimum, operators never offered) are not
  in this public repository: a private helper on the server takes them from the bot before every run.

`node check-site.mjs --self-test` proves the checker itself still works: it plants one fault per rule in a temporary
copy and expects each to be caught. Run it after changing `check-site.mjs`.

## What the check enforces

1. **WhatsApp.** Every page loads `/brand/track.js` and has a WhatsApp link to the bot with a ready message. The
   number is `WA_NUMBER` in `build-routes.mjs`, `build-pages.mjs` and `build-go.mjs`; they must agree and every link
   must use it. `brand/track.js` handles every WhatsApp tap on the site: the check runs it and taps a pretend link. The
   phones' chat page (the `.cx` block of `index.html`) must still send its box to WhatsApp.
2. **Links.** No link, picture, script, stylesheet or font on our own site may lead to a missing file. The terms,
   privacy, cancellation, cookies and passenger-rights pages exist, and every indexable page links terms and privacy.
   `sitemap.xml` lists exactly the indexable pages and `robots.txt` blocks none of them. No build tool or data file is
   served: **a new tool file or folder goes on the `exclude` list in `_config.yml`.**
3. **Prices.** A route page's "מ-₪X" in the title, the description and the body equals `build-data/route-prices.json`.
   A price is ₪10 to ₪2,000 and at most **25 days** old by its own `checked` date. When the check says prices are too
   old, the weekly refresh above has been failing: read its log, fix the cause and run it by hand; never edit the
   dates by hand.
4. **Wording.** No long dash (use a colon or rewrite), never "ספרו לנו", the shekel sign before the amount (₪12,000),
   no supplier or seller name anywhere, no AI company's name in text a customer reads. The names are stored as
   fingerprints; add one with `node check-site.mjs --hash NAME`.
   The business address is written one way, as on the exempt-dealer certificate at street level (owner, 8.12.2026):
   "סוקולוב 3, ירושלים" / "Sokolov 3, Jerusalem". No apartment number, no other street, no other punctuation.
5. **Page basics.** `lang="he"` and `dir="rtl"`, a title on every page, no two indexable pages with one title, and
   structured data that parses.
6. **Route pages, deeper.** The stylesheet link carries the current hash of `routes/route.css`; the price box says the
   day of the reading; the WhatsApp message names the page's route; no Latin letter inside a Hebrew word; the flight
   section and its approved line; no two route pages too alike; `routes/index.html` lists every route page once.

It cannot see how a page looks, whether a real phone opens the WhatsApp app, or whether a price is still true today.
A visible change still needs eyes on a real phone and a real computer.

## Building

Pages are generated, so change the builder, not the page:

    node build-routes.mjs && node build-pages.mjs && node build-sitemap.mjs && node check-site.mjs

`build-go.mjs` writes the referral pages. `build-moved.mjs` writes the small pages that send an old address on to its new one (noindex,
out of the sitemap; its head lists which old addresses stay a 404 on purpose). `index.html` and the legal pages are written by hand. The computer layout
of `index.html` is frozen: any visible change to it is shown to the owner before it goes live. Phones (up to 820px)
see only the chat page inside it.
