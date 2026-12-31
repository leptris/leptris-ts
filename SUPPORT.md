# Support Policy

This document describes how long leptris-ts releases are supported,
how security fixes are delivered, and where to get help. It applies to
the `leptris` npm package, its JavaScript API, and the embedded
WebAssembly engine it pins. The engine (`libleptris`) and the other
lockstep bindings — `leptris-ruby`, `leptris-py`, `leptris-rs` — follow
the same policy.

## Supported versions

The npm package follows its own `0.x` release line; the engine it
compiles into the wasm asset is pinned in `leptris-runtime.toml`
(`engine_version`, currently `1.10.32`). Each engine release rides a new
`leptris` npm release.

| Line / release | Status | Security updates |
|---|---|---|
| `0.x` — latest patch (e.g. the newest `0.1.z`) | **Current** | until at least **5 years** from the release date of the first release of the line, while it remains the current line |
| older patches of `0.x` | Superseded | no — upgrade to the latest patch |
| anything older than the current line | End of life | no — upgrade to the current line |

The line is **patch-only**: fixes ship as patch releases, there are no
scheduled minor or major churn releases, and security fixes are never
held for a feature release. Releases are listed in the GitHub releases
at https://github.com/leptris/leptris-ts/releases and on npm.

### Support window and security updates

- **Support period: at least 5 years** from the date each release line
  is first released (EU Cyber Resilience Act, Reg. (EU) 2024/2847,
  support-period expectation), and we intend to provide security
  updates for **up to 10 years where feasible**.
- **Security fixes** land on the latest patch of the current line and
  are released through the normal release workflow (see
  [SECURITY.md](SECURITY.md) for the vulnerability-reporting process and
  response targets).
- Because the wasm bundle embeds the pinned engine, a fix is delivered
  when the npm release that carries the fixed engine is published — the
  lockstep ride shared by all leptris bindings.
- **End-of-life notice:** a release line is marked end-of-life in this
  file when it stops receiving security updates; we aim to give at least
  one release cycle of notice before that.

## Release contents

Every release ships:

- the package on npm (`leptris`, with the `dist/leptris.mjs` glue and
  the `leptris.wasm` asset built from the pinned engine by the shared
  `npm-wasm-release` workflow),
- a GitHub release with the wasm assets and generated notes,
- the tag `v<package_version>`,
- `sbom.cdx.json` — the CycloneDX 1.5 software bill of materials (the
  npm package + the pinned engine version), generated deterministically
  and offline by `.github/scripts/sbom.py` via `.github/workflows/sbom.yml`.

The engine version pinned by each release is visible in
`leptris-runtime.toml` (`engine_version`); the engine's release notes
and `build-manifest.json` live at
https://github.com/leptris/leptris/releases.

## Getting help

- **Bug reports and feature requests:** open an issue at
  https://github.com/leptris/leptris-ts/issues (include package version,
  engine version, Node/browser version and a minimal reproducer).
- **Security vulnerabilities:** do **not** open a public issue — use
  GitHub private vulnerability reporting, as described in
  [SECURITY.md](SECURITY.md).
- **Engine behavior/questions:** the shared engine repository is
  https://github.com/leptris/leptris; include both the package version
  and the engine version it pins.

## Scope of support

Support covers the documented public JavaScript API, the published npm
package and wasm assets, and the build scripts in this repository. Out
of scope: private or patched engine binaries, builds with sanitizers or
assertions disabled, and third-party npm dependencies (unless the
binding's handling of their output is unsafe — see
[SECURITY.md](SECURITY.md)).

## Related documents

- [SECURITY.md](SECURITY.md) — reporting, response targets, hardening.
- [Engine SUPPORT.md](https://github.com/leptris/leptris/blob/main/SUPPORT.md) —
  engine support window and release contents.
- [Engine memory-safety statement](https://github.com/leptris/leptris/blob/main/docs/MEMORY-SAFETY.md).
