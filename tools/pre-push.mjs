#!/usr/bin/env node
// THE CHECK BEFORE A PUSH TO main (a push to main is live on somechtours.com about a minute later).
// Git runs this through .git/hooks/pre-push, which tools/install-hooks.mjs writes. It checks the COMMIT being pushed,
// not the working folder: the commit is unpacked into a temporary folder and its own check-site.mjs runs there, so
// half-finished edits lying around can neither hide a fault nor cause a false alarm. Pushes to other branches pass.
// To push anyway (an emergency you will fix right after): git push --no-verify
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// one line per branch: "<local ref> <local sha> <remote ref> <remote sha>"; a deleted branch has a local sha of zeros
const pushes = readFileSync(0, "utf8").split("\n").map((l) => l.trim().split(/\s+/))
  .filter(([, sha, remoteRef]) => remoteRef === "refs/heads/main" && /^[0-9a-f]{40,64}$/.test(sha ?? "") && !/^0+$/.test(sha));
let bad = 0;
for (const [, sha] of pushes) {
  const tmp = mkdtempSync(join(tmpdir(), "site-push-"));
  try {
    const site = join(tmp, "site");
    mkdirSync(site);
    execFileSync("git", ["archive", "--format=tar", "-o", join(tmp, "site.tar"), sha]);
    execFileSync("tar", ["-xf", join(tmp, "site.tar"), "-C", site]);
    if (!existsSync(join(site, "check-site.mjs"))) { console.error(`pre-push: commit ${sha.slice(0, 8)} has no check-site.mjs, so the site cannot be checked`); bad++; continue; }
    console.error(`pre-push: checking commit ${sha.slice(0, 8)} before it goes live...`);
    const r = spawnSync(process.execPath, [join(site, "check-site.mjs")], { cwd: site, stdio: ["ignore", 2, 2] });
    if (r.status !== 0) bad++;
  } catch (e) {
    console.error(`pre-push: could not check commit ${sha.slice(0, 8)}: ${e.message}`);
    bad++;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
if (bad) { console.error("\npre-push: PUSH STOPPED. Nothing went live. Fix the lines above and push again (to push anyway: git push --no-verify)."); process.exit(1); }
