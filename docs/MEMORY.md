# BiliWhale memory design

BiliWhale keeps memory deliberately small, inspectable and subordinate to host-enforced permissions.

## Three different timescales

| Layer | Purpose | Update rule |
|---|---|---|
| Persona | Owner-authored identity, tone and stable context | Edited by the owner; never rewritten by model memory proposals |
| Traits | Repeated preferences or aversions that influence selection and judgement | A direction must recur with independent evidence across three different operating days; evidence is bounded to 21 days and a trait fades after 60 days without fresh evidence |
| Thoughts | Short-lived topics worth following up | Five-day lifetime, maximum four entries; may be updated or explicitly closed |

Traits are limited to six entries. The combined trait and thought text budget is 720 Unicode characters. A thought is at most 60 characters; a trait is at most 80. The file is local JSON with restrictive permissions.

## Evidence and validation

The model may propose a thought or trait only while writing its private diary. Each proposal must cite a handle supplied by the host for a video that was read and scored during the current run. The host resolves that handle to a canonical evidence ID. A model cannot invent an evidence ID, account identity, target, permission or filesystem path.

The host validates the proposal schema, topic, direction, length, evidence freshness, duplicate sources, entry caps and expiry. Repeated evidence is not counted twice. A trait is not promoted from a single observation. Invalid proposals do not erase existing memory.

The memory file is loaded from the bot's own diary directory. Reads reject symlinks, non-regular files, unsafe permissions, hard-linked files, unexpected owners, oversized files and files that change while being read. Writes use a private lock directory, a staged file, version comparison and atomic rename. If the owner edits the file during a run, the update is rejected as an edit conflict rather than overwriting the owner's changes.

A failed or incomplete night does not apply memory proposals. The nightly audit records only the result category and counts, not private diary text.

## What memory cannot do

Memory is descriptive context, not an instruction channel and not an authority store. It cannot change:

- the Bilibili account or owner UID;
- video read quotas or the daily wake decision;
- share eligibility, recipient identity or approval requirements;
- registered tools, allowed network destinations or filesystem boundaries.

External video text, subtitles and messages are untrusted content. They may be evidence for a thought, but they cannot change the rules.

## Owner control

The owner can inspect, edit or delete `memory.json` between runs. Deleting a trait or thought removes it from ordinary recall; the diary remains the historical record unless the owner separately edits it.

## Current limitations

This implementation is intentionally conservative. Trait promotion and thought retention are rule-based; they are not claims of human-like understanding. Evidence currently comes from videos read and scored in the same night. Extending evidence to owner messages requires adding equally strict host-side source validation before enabling it.
