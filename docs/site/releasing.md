> Prepare a release from a tested commit and verify both package archives before publication.

# Release gates

## Check the candidate

Use `git describe --tags --abbrev=0` and compare the implementation with the preceding release. Match each changelog entry to changed files in `docs/release-evidence.json`. The check validates the tag, commit, entry hashes and paths. Review the wording against the diff to verify what each change does.

Run `node bin/turnweave.mjs release-check --ci` from a clean checkout. The latest CI run for that commit must finish successfully, including every job. Review any failures before continuing.

## Prepare the packages

Run `node bin/turnweave.mjs release-prepare` on the final commit before signing in to npm. It checks the test suite, syntax, deterministic evaluations, installed CLI and MCP packages, dependencies, CI, scoped GitHub packages and the native Claude Code to Codex import.

The stable profile also requires real answers from all five agents, configuration checks for all 20 directed routes and a live synthetic recall evaluation in Codex. These calls can use provider quota. Exercise repeated switches and a three-agent chain separately. A response to a test prompt cannot prove that a full handoff arrived.

Use `--beta` only for matching prerelease versions with the beta distribution tag. A beta receipt cannot authorize a stable release.

## Verify and publish

A successful run records a private receipt in the local Turnweave store. It binds the checkout, commit, Node and npm versions, platform, architecture and SHA-256 of both compressed packages. A failed run clears prior acceptance for that checkout.

```sh
node bin/turnweave.mjs release-check --evidence --json
npm run build:release
```

Keep the same checkout and toolchain. The npm publication hooks recheck the receipt locally. If the tree or package bytes change, or 24 hours pass since preparation started, run preparation again. Verify the generated checksums. Publish the MCP companion first, confirm its registry version and integrity, then publish the CLI. Check the distribution tags and install both packages in a clean prefix.
