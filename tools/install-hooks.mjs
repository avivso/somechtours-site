#!/usr/bin/env node
// Installs the pre-push check on this computer:   node tools/install-hooks.mjs   (--remove takes it out again)
//
// Git does not copy hooks with a clone, so every computer that pushes this site runs this once. The hook lands in the
// repository's shared hooks folder, so it covers every worktree of this clone. All it does is hand over to
// tools/pre-push.mjs of the folder you push from; that file checks the commit being pushed with check-site.mjs.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
const MARK = "# somechtours-site pre-push check";
let hooksDir;
try { hooksDir = git("config", "--get", "core.hooksPath"); } catch { /* not set: the usual place */ }
hooksDir = resolve(repo, hooksDir || join(git("rev-parse", "--git-common-dir"), "hooks"));
const file = join(hooksDir, "pre-push");
const ours = existsSync(file) && readFileSync(file, "utf8").includes(MARK);

if (process.argv.includes("--remove")) {
  if (ours) { rmSync(file); console.log(`removed ${file}`); } else console.log("the site's pre-push check is not installed here");
  process.exit(0);
}
if (existsSync(file) && !ours && !process.argv.includes("--force")) {
  console.error(`${file} already exists and is not ours. Look at it first; to replace it: node tools/install-hooks.mjs --force`);
  process.exit(1);
}
mkdirSync(hooksDir, { recursive: true });
writeFileSync(file, `#!/bin/sh
${MARK} (written by tools/install-hooks.mjs; remove with: node tools/install-hooks.mjs --remove)
# A push to main is live about a minute later, so the commit is checked first. To push anyway: git push --no-verify
top=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
[ -f "$top/tools/pre-push.mjs" ] || exit 0
command -v node >/dev/null 2>&1 || { echo "pre-push: node was not found, so the site cannot be checked. PUSH STOPPED (to push anyway: git push --no-verify)." >&2; exit 1; }
exec node "$top/tools/pre-push.mjs" "$@"
`);
chmodSync(file, 0o755);
console.log(`installed ${file}\nEvery push to main from this clone (all its worktrees) now runs check-site.mjs on the commit first.`);
