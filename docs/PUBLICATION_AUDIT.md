# Public release extraction audit

This repository is a clean, separately configured implementation. It is not a copy of the private production workspace.

## Included

- Standalone Node.js + Pi Agent Core runner.
- Bilibili candidate search, bounded video reads and subtitle extraction.
- Host-validated scoring and interaction proposals.
- Separate owner-facing and private diaries.
- Local, bounded memory with evidence checks, expiry, edit-conflict detection and restrictive file permissions.
- Offline fixtures and tests.
- Generic account setup and persona/preferences configuration.

## Explicitly excluded

- The private instance's name, persona, relationship text and identity.
- Original diaries, logs, sessions, message contents and migration archives.
- Bilibili account identifiers, cookies, CSRF values, device identifiers and model API keys.
- Private filesystem paths, Samba paths, systemd credentials and production service configuration.
- Character artwork, animation, audio, video overlays and other digital assets.
- Private production schedules, owner-specific preferences and personal video history.

## Permission model

The Agent receives only registered business tools. It has no generic shell, arbitrary filesystem, browser, URL fetch, installer or permission-management tool. The host validates video IDs, owner identity, quotas, reply sources and exact send targets independently of model proposals.

The public alpha keeps outbound interactions in a review-and-confirm workflow. A share is previewed and tied to one exact comment and approval code; this repository does not enable autonomous posting by default. Operating-system isolation remains the deployer's responsibility and must be configured separately from the Agent tool list.

## Evidence and limits

Memory unit tests use synthetic directories and synthetic evidence. The offline demo verifies the integration path without contacting Bilibili or sending messages. These checks do not constitute a live deployment or a full OS sandbox audit.

Before promoting this branch to a release, run the CI workflow, inspect the complete diff, verify the release archive contents, and perform a fresh install and offline demo on Linux. A Raspberry Pi deployment and live memory observation are separate acceptance steps.
