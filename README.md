# ACE public release artifacts

This repository distributes explicitly approved prebuilt ACE artifacts. Product source,
private engineering evidence and internal history remain in their private repositories.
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

## Provenance and limitations

The first MCPB is the exact already-published Agent Services bundle, SHA256
`e184a0d23085f411c4c5cd97123d9c1e73b0b0b1648b324903a736159a3e0f1c`,
1,361,785 bytes. This distribution process verifies custody and registry readback;
it does not invent new product tests or establish host compatibility.

Official references checked December 21, 2026:

- https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/package-types.mdx
- https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/github-actions.mdx
- https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#release
