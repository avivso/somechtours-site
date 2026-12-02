# somechtours-site: rules for anyone changing the site

This repository is the public site somechtours.com. **It is public, and so is every file in it** (see `.gitignore`):
no secrets, no customer data, no supplier or seller names, not even in a comment.

## A push to `main` is live about a minute later

GitHub Pages publishes `main` by itself (Jekyll, `_config.yml`). Nothing on GitHub's side stops a bad push today, so:

1. **Before every push, run `node check-site.mjs`.** It must end with `OK`. It reads files only (no browser, no
   network) and takes about a second. Each problem is one line that starts with `FAIL`.
2. **Once on every computer that pushes, run `node tools/install-hooks.mjs`.** After that git itself checks the
   commit before any push to `main` and stops the push when the check fails. `git push --no-verify` skips it: only for
   an emergency, and fix it right after.
3. GitHub runs the same check on every push (`.github/workflows/site-check.yml`). A red mark there means the bad
   version is already live: fix it at once. That file also explains how the owner can turn the check into a real gate.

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
   old, they must be read again with `scripts/route-prices.mjs` and the pages rebuilt; never edit the dates by hand.
4. **Wording.** No long dash (use a colon or rewrite), never "ספרו לנו", the shekel sign before the amount (₪12,000),
   no supplier or seller name anywhere, no AI company's name in text a customer reads. The names are stored as
   fingerprints; add one with `node check-site.mjs --hash NAME`.
5. **Page basics.** `lang="he"` and `dir="rtl"`, a title on every page, no two indexable pages with one title, and
   structured data that parses.

Then it runs `check-routes.mjs`, the older and deeper check of the route pages.

It cannot see how a page looks, whether a real phone opens the WhatsApp app, or whether a price is still true today.
A visible change still needs eyes on a real phone and a real computer.

## Building

Pages are generated, so change the builder, not the page:

    node build-routes.mjs && node build-pages.mjs && node build-sitemap.mjs && node check-site.mjs

`build-go.mjs` writes the referral pages. `index.html` and the legal pages are written by hand. The computer layout
of `index.html` is frozen: any visible change to it is shown to the owner before it goes live. Phones (up to 820px)
see only the chat page inside it.
