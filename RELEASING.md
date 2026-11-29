# Releasing

1. Make sure `dist/` is current: `npm run typecheck && npm test && npm run build`, then `git status` must be clean.
2. Push `main` to `github.com/ckgiri/botlens-action`.
3. On GitHub, **Releases → Draft a new release**:
   - Tag: `v1.0.0` (create it on publish), target `main`.
   - Tick **Publish this Action to the GitHub Marketplace**. Pick the categories (e.g. *Code quality*, *Monitoring*).
   - The first time, GitHub asks you to turn on two-factor authentication and accept the **GitHub Marketplace Developer Agreement**.
   - Publish.
4. Create or move the major tag, so `uses: ckgiri/botlens-action@v1` gets the release:

   ```sh
   git fetch --tags
   git tag -fa v1 -m "v1" v1.0.0
   git push origin v1 --force
   ```

For later releases, bump `version` in package.json, add a CHANGELOG entry, rebuild `dist/`, release `v1.x.y` the same way, and move `v1` again.

To update botlens: change its version in package.json (it's pinned), `npm install`, `npm run build`, run the tests, and release.
