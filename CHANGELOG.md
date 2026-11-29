# Changelog

## 1.0.1

- Marketplace name is now "Botlens AI Crawler Check". No behaviour changes.

## 1.0.0

First release, bundled with botlens 1.2.0.

- **robots-guard**: checks robots.txt changes in pull requests and posts one sticky comment: which AI crawlers gain or lose access, a warning when AI search crawlers (the ones that send visitors) get blocked, and botlens's advice for the new file. Handles added, deleted and generated (Next.js `app/robots.ts`) files. `fail-on: search-blocked` or `any-change`.
- **monitor**: checks a live robots.txt on a schedule, keeps its state in one tracking issue, and comments when AI crawler access changes or breaks your `expect` policy. `fail-on: violation` or `change`.
- **report**: runs botlens on server logs from an earlier step and writes the AI crawler report to the job summary, optionally to an issue. Opt-in `verify` catches fake bots.
