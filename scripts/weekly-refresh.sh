#!/bin/bash
# THE WEEKLY PRICE REFRESH (the owner, 2.12.2026: install it). Once a week the server that can do the fare searches
# reads every route's starting price again and, only when everything is right, puts the result on the site:
#
#   read every route (scripts/route-prices.mjs) -> rebuild the pages -> node check-site.mjs -> commit -> push to main
#   -> GitHub runs the same check and only then publishes (.github/workflows/site-check.yml) -> the job looks at the
#   live page to see that it arrived.
#
# IT PUSHES NOTHING when: a route could not be read (after one more try), the reader stopped, more routes lost their
# price or made a big move than is believable, a builder failed, the site check failed, the build touched a file it has
# no business touching, or the push was refused. The live site then stays exactly as it was and the reason is one line
# in the log. Prices are valid for 25 days, so one bad week harms nothing; three in a row make the site check fail.
#
# It costs no model money: fare searches and one exchange-rate lookup only, about 560 calls, one at a time, 15 to 40 minutes.
#
# WHERE IT LIVES. On the server, in its own folder (default ~/site-refresh, or $SITE_REFRESH_HOME):
#   site/            the job's OWN copy of this repository. The job resets it to origin/main on every run, so nobody
#                    works in it. It is marked by the file site/.git/site-refresh-clone; without that mark this script
#                    refuses to run, so it can never reset a person's working copy.
#   env              the reader's settings (ROUTE_PRICE_...). Private: the repository is public, they are not in it.
#   precheck.sh      optional, private: must exit 0 before a run (the server uses it to see the settings still match
#                    the bot's own).
#   notify.sh        optional, private: notify.sh <act|info> <head> <line>... puts one line where the business reads
#                    its periodic jobs. Page only: it must never phone, push or message anyone.
#   held.json        big price moves waiting for a second reading (see route-prices.mjs, BIG MOVES).
#   status.json      the last run in one line: ok or not, when, why, which commit.
#   log/refresh.log  one line per run. log/run-<day>-<time>.log: everything that run printed.
#
# BY HAND (on the server):   nice -n 19 ~/site-refresh/site/scripts/weekly-refresh.sh
#   SITE_REFRESH_NO_PUSH=1 ...   everything up to and including the check, then stop (the copy is left as built)
#   SITE_REFRESH_ACCEPT=slug,slug ...   let these routes' big moves through after a person looked
set -uo pipefail
umask 077

SITE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
ROOT=${SITE_REFRESH_HOME:-$(dirname "$SITE")}
LOGDIR=$ROOT/log
LOG=$LOGDIR/refresh.log
RUN=${SITE_REFRESH_RUN_LOG:-$LOGDIR/run-$(date -u +%Y%m%d-%H%M).log}
export SITE_REFRESH_RUN_LOG=$RUN
MAX_LOST=${SITE_REFRESH_MAX_LOST:-3}      # more routes than this losing their price in one run is a broken reading
MAX_HELD=${SITE_REFRESH_MAX_HELD:-10}     # and so is this many big moves at once
WARN_AGE_DAYS=14                          # a route unread this long gets a line while there is still time (the check fails at 25)
LIVE_WAIT_MIN=15

[ -f "$SITE/.git/site-refresh-clone" ] || {
  echo "weekly-refresh: this is not the refresh job's own copy of the site (no .git/site-refresh-clone)." >&2
  echo "It resets its copy to origin/main, so it refuses to run anywhere else." >&2
  exit 2
}
mkdir -p "$LOGDIR"
exec 9>"$ROOT/lock"
flock -n 9 || { echo "$(date -u +%FT%TZ) skipped: another refresh is running" >> "$LOG"; exit 0; }
renice -n 19 $$ >/dev/null 2>&1
ionice -c3 -p $$ >/dev/null 2>&1
cd "$SITE" || exit 2

log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$LOG"; }
status() {  # $1 true|false, $2 note, $3 commit
  node -e 'const [ok, note, commit] = process.argv.slice(1);
    process.stdout.write(JSON.stringify({ ok: ok === "true", at: new Date().toISOString(), note, commit: commit || null }) + "\n")' "$1" "$2" "${3:-}" > "$ROOT/status.json"
}
notify() { [ -x "$ROOT/notify.sh" ] && "$ROOT/notify.sh" "$@" >> "$RUN" 2>&1; return 0; }
# The day of the oldest price on the site (from the pushed data, not from a failed run's leftovers), and D.M of a day.
oldest() { git show origin/main:build-data/route-prices.json 2>/dev/null | node -e 'let t = ""; process.stdin.on("data", (d) => t += d).on("end", () => {
  try { console.log(Object.values(JSON.parse(t).routes).map((e) => e.checked).filter(Boolean).sort()[0] ?? ""); } catch { console.log(""); } })'; }
dm() { node -e 'const d = new Date(Date.parse(process.argv[1]) + Number(process.argv[2] ?? 0) * 864e5); console.log(`${d.getUTCDate()}.${d.getUTCMonth() + 1}`)' "$1" "${2:-0}"; }
fail() {  # $1 for the log (English), $2 for the business page (Hebrew, plain)
  log "FAILED: $1. Nothing was pushed; the live site is as it was. Details: $RUN"
  status false "$1"
  local old; old=$(oldest)
  notify act "🔴 מערכת · מחירי האתר לא עודכנו השבוע" "$2" \
    "שום דבר לא עלה לאתר והוא נשאר כמו שהיה.${old:+ המחירים שבאתר נבדקו לאחרונה ב-$(dm "$old"), ובדיקת האתר תיכשל אחרי $(dm "$old" 25) אם הם לא ייקראו שוב.}" \
    "הפרטים ביומן של העדכון השבועי בשרת הבוט (site-refresh/log)."
  exit 1
}
field() { node -p 'const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const v = s[process.argv[2]];
  Array.isArray(v) ? v.map((x) => x.slug ?? x).join(",") : String(v ?? "")' "$1" "$2"; }
count() { local v; v=$(field "$1" "$2"); [ -z "$v" ] && echo 0 || echo "$v" | tr ',' '\n' | grep -c .; }

# 1. The job's copy becomes origin/main, then the script starts again from the fresh copy of itself.
if [ "${1:-}" != "--synced" ]; then
  : > "$RUN"
  { git fetch -q origin main && git checkout -qf main && git reset -q --hard origin/main && git clean -qfd; } >> "$RUN" 2>&1 \
    || fail "could not bring the job's copy of the site up to date from GitHub" "לא הצלחנו למשוך את הגרסה האחרונה של האתר מ-GitHub."
  exec bash "$SITE/scripts/weekly-refresh.sh" --synced
fi
BASE=$(git rev-parse --short=8 HEAD)
log "start at $BASE"
[ -n "$(git config user.email)" ] || fail "the job's copy has no git identity (git config user.name / user.email)" "לעותק של העדכון השבועי אין זהות ב-git."

# 2. The settings, and the private pre-check.
[ -f "$ROOT/env" ] || fail "the settings file $ROOT/env is missing" "קובץ ההגדרות של קורא המחירים חסר בשרת."
set -a; . "$ROOT/env"; set +a
if [ -x "$ROOT/precheck.sh" ]; then
  "$ROOT/precheck.sh" >> "$RUN" 2>&1 || fail "the pre-check refused: the reader's settings no longer match the bot's (see $RUN)" "הגדרות קורא המחירים כבר לא תואמות את ההגדרות של הבוט, אז לא קראנו מחירים."
fi

# 3. Read every route. A route that could not be read gets one more try; if it still fails, nothing is pushed.
SUM=$ROOT/last-summary.json; SUM2=$ROOT/last-summary-retry.json
rm -f "$SUM" "$SUM2"
node scripts/route-prices.mjs --held-file "$ROOT/held.json" --summary "$SUM" ${SITE_REFRESH_ACCEPT:+--accept "$SITE_REFRESH_ACCEPT"} >> "$RUN" 2>&1 \
  || fail "the price reader stopped with an error (see $RUN)" "קורא המחירים נעצר בשגיאה."
[ -f "$SUM" ] || fail "the price reader wrote no summary" "קורא המחירים נעצר בשגיאה."
ROUTES=$(field "$SUM" routes); CHANGED=$(count "$SUM" changed); CONFIRMED=$(field "$SUM" confirmed)
HELD=$(count "$SUM" held); LOST=$(count "$SUM" lost); HELD_SLUGS=$(field "$SUM" held)
FAILED=$(field "$SUM" failed)
if [ -n "$FAILED" ]; then
  log "could not read: $FAILED. One more try in two minutes"
  sleep 120
  node scripts/route-prices.mjs --only "$FAILED" --held-file "$ROOT/held.json" --summary "$SUM2" ${SITE_REFRESH_ACCEPT:+--accept "$SITE_REFRESH_ACCEPT"} >> "$RUN" 2>&1 \
    || fail "the price reader stopped with an error on the second try (see $RUN)" "קורא המחירים נעצר בשגיאה."
  FAILED=$(field "$SUM2" failed)
  [ -z "$FAILED" ] || fail "$(echo "$FAILED" | tr ',' '\n' | grep -c .) of $ROUTES routes could not be read, twice: $FAILED" "חלק מהמסלולים לא נקראו גם בניסיון שני ($(echo "$FAILED" | tr ',' '\n' | grep -c .) מתוך $ROUTES), אז לא עדכנו אף מחיר."
  CHANGED=$((CHANGED + $(count "$SUM2" changed))); CONFIRMED=$((CONFIRMED + $(field "$SUM2" confirmed)))
  HELD=$((HELD + $(count "$SUM2" held))); LOST=$((LOST + $(count "$SUM2" lost)))
  HELD_SLUGS=$(echo "$HELD_SLUGS,$(field "$SUM2" held)" | sed 's/^,//; s/,$//')
fi
log "read $ROUTES routes: $CHANGED changed, $CONFIRMED confirmed, $HELD held${HELD_SLUGS:+ ($HELD_SLUGS)}, $LOST lost their price"
[ "$LOST" -le "$MAX_LOST" ] || fail "$LOST routes lost their price in one run (more than $MAX_LOST): the reading looks broken" "$LOST מסלולים איבדו את המחיר בבת אחת. זה נראה כמו קריאה שבורה ולא כמו שינוי אמיתי, אז לא עדכנו."
[ "$HELD" -le "$MAX_HELD" ] || fail "$HELD routes made a big move in one run (more than $MAX_HELD): the reading looks broken" "$HELD מסלולים זזו ביותר מ-40% בבת אחת. זה נראה כמו קריאה שבורה ולא כמו שינוי אמיתי, אז לא עדכנו."

# 4. Rebuild and check.
build() { node build-routes.mjs && node build-pages.mjs && node build-sitemap.mjs; }
build >> "$RUN" 2>&1 || fail "a page builder failed (see $RUN)" "בניית הדפים נכשלה אחרי קריאת המחירים."
node check-site.mjs >> "$RUN" 2>&1 || fail "the site check failed on the rebuilt pages (see $RUN)" "בדיקת האתר נכשלה על הדפים החדשים."

if [ -z "$(git status --porcelain)" ]; then
  log "OK: nothing changed, nothing to push"
  status true "nothing changed" "$BASE"
  exit 0
fi
# Only the price data and generated pages may change here, and no new file may appear: anything else is not this job's.
[ -z "$(git status --porcelain | grep '^??')" ] || fail "the build made a new file: $(git status --porcelain | grep '^??' | head -3 | tr '\n' ' ')" "בניית הדפים יצרה קובץ חדש שלא ציפינו לו."
git add -u
STRAY=$(git diff --cached --name-only | grep -Ev '(\.html$|^sitemap\.xml$|^build-data/route-(prices|index)\.json$|^routes/route\.css$)' | head -5 | tr '\n' ' ')
[ -z "$STRAY" ] || fail "the run changed files it should not: $STRAY" "העדכון שינה קבצים שהוא לא אמור לגעת בהם."
if [ "${SITE_REFRESH_NO_PUSH:-}" = 1 ]; then
  log "OK so far; SITE_REFRESH_NO_PUSH=1, so stopping before the commit ($(git diff --cached --name-only | grep -c .) files staged in $SITE)"
  exit 0
fi

# 5. Commit and push. The pre-push hook checks the commit itself; GitHub checks it again before publishing.
TODAY=$(date -u +%F)
MSG="Route prices read again on $(dm "$TODAY").${TODAY:0:4}: $CHANGED changed, $CONFIRMED confirmed"
[ "$HELD" = 0 ] || MSG="$MSG, $HELD held for a second reading"
git commit -q -m "$MSG" ${SITE_REFRESH_TRAILER:+-m "$SITE_REFRESH_TRAILER"} >> "$RUN" 2>&1 || fail "git commit failed (see $RUN)" "שמירת השינוי ב-git נכשלה."
if ! git push -q origin HEAD:main >> "$RUN" 2>&1; then
  # Someone else pushed during the run: put this commit on top of theirs, build and check again, try once more.
  log "the push was refused; trying once on top of the newer main"
  { git fetch -q origin main && git rebase -q origin/main; } >> "$RUN" 2>&1 || { git rebase --abort >> "$RUN" 2>&1; fail "the push was refused and the commit does not sit on the newer main" "מישהו עדכן את האתר בזמן הקריאה והשינוי שלנו לא מתיישב על הגרסה שלו."; }
  build >> "$RUN" 2>&1 && node check-site.mjs >> "$RUN" 2>&1 || fail "the rebuild on the newer main failed (see $RUN)" "בדיקת האתר נכשלה אחרי שמישהו עדכן אותו בזמן הקריאה."
  [ -z "$(git status --porcelain | grep '^??')" ] || fail "the rebuild on the newer main made a new file" "בניית הדפים יצרה קובץ חדש שלא ציפינו לו."
  if [ -n "$(git status --porcelain)" ]; then git add -u && git commit -q --amend --no-edit >> "$RUN" 2>&1; fi
  git push -q origin HEAD:main >> "$RUN" 2>&1 || fail "the push was refused twice (see $RUN)" "GitHub סירב לקבל את העדכון פעמיים."
fi
HEAD=$(git rev-parse --short=8 HEAD)
log "pushed $HEAD: $MSG"

# 6. Did it arrive? One changed route page must be served exactly as committed.
PAGE=$(git diff --name-only "$BASE" HEAD -- 'routes/*/index.html' | head -1)
if [ -n "$PAGE" ]; then
  WANT=$(sha256sum < "$PAGE" | cut -d' ' -f1); URL="https://somechtours.com/${PAGE%index.html}"; LIVE=0
  for _ in $(seq "$LIVE_WAIT_MIN"); do
    sleep 60
    [ "$(curl -s -m 30 -H 'Cache-Control: no-cache' "$URL?r=$RANDOM" | sha256sum | cut -d' ' -f1)" = "$WANT" ] && { LIVE=1; break; }
  done
  if [ "$LIVE" != 1 ]; then
    log "FAILED: pushed $HEAD but $URL is not serving it after $LIVE_WAIT_MIN minutes. The commit is on main; look at the Site check run on GitHub"
    status false "pushed $HEAD but it is not live after $LIVE_WAIT_MIN minutes" "$HEAD"
    notify act "🔴 מערכת · מחירי האתר נשלחו אבל לא עלו" "העדכון השבועי נשמר ב-GitHub אבל האתר לא מציג אותו אחרי $LIVE_WAIT_MIN דקות." "האתר ממשיך להציג את הגרסה הקודמת. צריך להסתכל על בדיקת האתר ב-GitHub."
    exit 1
  fi
  log "live: $URL serves $HEAD"
fi

# 7. A route nobody managed to read for a long time (held again and again) gets a line while there is still time.
OLD=$(oldest)
if [ -n "$OLD" ]; then
  AGE=$(( ($(date -u -d "$TODAY" +%s) - $(date -u -d "$OLD" +%s)) / 86400 ))
  if [ "$AGE" -ge "$WARN_AGE_DAYS" ]; then
    log "WARNING: the oldest route price was last confirmed on $OLD ($AGE days ago); the site check fails after 25 days. Held now: ${HELD_SLUGS:-none}"
    notify act "🔴 מערכת · מחיר של מסלול באתר לא אושר כבר $AGE ימים" "יש מסלול שהמחיר שלו זז הרבה בכל קריאה ולכן לא עודכן מאז $(dm "$OLD")." "בדיקת האתר תיכשל אחרי $(dm "$OLD" 25) אם אף אחד לא יסתכל עליו. הפרטים ביומן של העדכון השבועי בשרת הבוט (site-refresh/log)."
  fi
fi
log "OK: $HEAD is live${HELD_SLUGS:+; held for a second reading: $HELD_SLUGS}"
status true "$MSG" "$HEAD"
