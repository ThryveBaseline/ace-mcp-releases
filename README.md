# ACE public release artifacts

This repository distributes explicitly approved prebuilt ACE artifacts. Private product
source, engineering evidence and internal history are excluded. This distribution
repository does not establish custody of the original native product sources.
No open-source license is granted by this distribution repository. Each archive retains
its own terms and third-party notices.

## Agent Services 0.2.0

Linux ARM64 developer preview, requiring glibc >=2.39 and `libgcc_s.so.1`.
Native stdio MCP with an offline `resolve_vendor` demonstration returning `no_candidates`.
No paid tools. This is not a hosted service or a claim of support for Claude Desktop
or other MCP clients. Download the `.mcpb` and SHA256 sidecar from Releases.

## Repeatable publication

Node 22+ and the existing authenticated GitHub CLI are sufficient. No new dependency,
API token or private source checkout is needed. `releases.json` is the reviewed allowlist;
each entry binds exact bytes, size, source URL, release tag and optional registry metadata.

1. Add the next approved public artifact to `releases.json`, preserving old entries.
2. Run `npm test`. Run `node scripts/release.mjs stage TAG` to download and verify exact
   bytes from the existing immutable public distribution path. Existing staging files
   are never overwritten. Inspect partial state before repeating a failed stage.
3. Create and push the release tag on the reviewed commit. Run
   `node scripts/release.mjs publish TAG`. This requires a clean commit, verifies the
   staged bytes, sidecar and public notes, uploads exactly two assets with the existing
   GitHub CLI, then independently checks the anonymous download. An existing release
   is verified without mutation; incomplete or different releases are refused.
   A failure is never automatically replayed. Do not replace an existing release or asset.
4. The release event verifies the anonymous GitHub asset before a pinned, Sigstore-verified
   official `mcp-publisher` authenticates using GitHub Actions OIDC. No long-lived token.
5. Registry name/version/package/hash are read back. A daily bounded monitor checks both
   the public bytes and registry identity; failures remain failed workflow runs.
   `node scripts/monitor-releases.mjs` checks every configured product, retains each
   successful or failed product receipt plus an aggregate report, and exits nonzero
   if any product or the release inventory fails. A failed first product cannot hide
   the second. Download and read-only Registry observations are collected independently.
   A release-list API outage remains a failure while public byte checks still run.
   Each product has a 45-second total monitor deadline across redirects and Registry
   readback, preserving time for remaining products and report upload in the existing job.

The GitHub OIDC namespace preserves account case: `io.github.ThryveBaseline/*`.
An explicit `Publish verified MCP release` workflow dispatch on `main` can finish a failed
registry step for an existing approved release. It verifies the public artifact first and
does not recreate tags or upload/replace release assets. Inspect previous outcomes before
dispatching; an uncertain publication must be reconciled against the registry first.

The Receipt Lens archive is a second approved product using the same stage/publish/verify
path. Its date-based tag identifies the delivery snapshot, not a new product version.
It is not registered as an MCPB because the approved artifact is a ZIP containing a tarball.

CI uses the free standard Linux runner on this public repository. Existing GitHub-to-Netlify
continuous deployment and direct downloads are independent and unchanged.

## Pinned public-site monitoring

The same daily public workflow also runs `node scripts/monitor-sites.mjs` against
`acefoundry.io` and `statementsheets.app`, plus limited static assets on StandbyClaim,
MCS150 and HalfMileHail. `site-monitors.json` holds independently
reviewed release identities and exact already-public response sizes/SHA-256 values.
Both markers, key pages, Statement to Sheets' app/export/parser/reconciler modules,
and the two ACE archives receive anonymous, bounded GET requests. No credentials,
private source checkout, customer statements, licence checks, billing calls or writes
are used. Requests carry `ace_check=internal-public-monitor` for internal-QA filtering.

The additional probes are StandbyClaim's exact public ZIP, MCS150's lookup/rule scripts,
and HalfMileHail's tracker script and accuracy image. Only public URL/size/hash metadata
is included. These three surfaces explicitly report `static-byte-continuity-only` with
no deployment identity: full deployment-commit, function and source qualification remain
unknown. No weather/date/homepage bytes are pinned for these three sites, and downloaded
scripts or packages are not executed. Closed products are not enrolled.

A changed, stale or missing marker, wrong release identity, HTTP failure, timeout,
redirect or changed byte is a failure. A newly fetched manifest never approves itself.
All site checks continue after a failure and retain raw JSON observations, expected/actual
hashes, status codes and timing in the existing `public-monitor` artifact for 90 days.
The original GitHub download/Registry checks still run if site monitoring fails.
Every product monitor also continues independently and retains its own failure receipt.
Only public response metadata is retained; no response bodies or secrets are captured.

To advance a release, independently verify the authorized deployment and its public
readback first. Update only the affected identity and byte pins in a reviewed PR,
recording the authorized source commit and evidence. Run tests and a read-only local
monitor; merge only after review, then dispatch the existing workflow and inspect
its receipt. An authorized deployment may temporarily alert until those reviewed
pins advance. Do not resolve a failure by teaching the job to trust the live marker,
deleting a check or replacing historical receipts. Stale bytes fail against the
current reviewed release; immutable prior revisions remain in Git history.

This is availability, public-byte and release-identity monitoring, not browser/PDF
workflow execution, deployed function attestation, licence verification, or native
product source custody. It checks 18 listed URLs across five sites, not every page.
The schedule remains daily at 09:19 UTC, subject to GitHub scheduling delays. The
same five-minute standard public Ubuntu job and existing report retention are reused.

## Provenance and limitations

The first MCPB is the exact already-published Agent Services bundle, SHA256
`e184a0d23085f411c4c5cd97123d9c1e73b0b0b1648b324903a736159a3e0f1c`,
1,361,785 bytes. This distribution process verifies custody and registry readback;
it does not invent new product tests or establish host compatibility.

Official references checked December 21, 2026:

- https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/package-types.mdx
- https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/github-actions.mdx
- https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#release
