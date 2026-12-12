# Publishing

The extension ID is `feddelegrand7.sicher-vscode`: publisher `feddelegrand7`, name `sicher-vscode` (both in `package.json`).

## Before every release

1. Bump `version` in `package.json` and add a section to `CHANGELOG.md`.
2. `npm test`: typecheck, unit tests, and the extension in a real VS Code.
3. If the UI changed, run `npm run recordings` and check the GIFs in `images/`.
4. `npm run package` builds `sicher-vscode-<version>.vsix`. Install it with
   `code --install-extension sicher-vscode-<version>.vsix` and try it once.
5. Commit and push. The README's images are served from GitHub (`vsce` rewrites `images/…` to
   `https://github.com/feddelegrand7/sichervscode/raw/HEAD/images/…`), so they must be on GitHub first.

## One-time setup

### VS Code Marketplace

1. Sign in to <https://dev.azure.com> with a Microsoft account. If you have no organization yet, create one (any name).
2. Create a Personal Access Token: User settings → Personal access tokens → New Token.
   - Organization: **All accessible organizations**
   - Scopes: Custom defined → **Marketplace → Manage**
   - Copy the token; it is shown once.
3. Create the publisher at <https://marketplace.visualstudio.com/manage/createpublisher>.
   The ID must be **feddelegrand7**, or change `publisher` in `package.json` to the ID you choose.
4. `npx vsce login feddelegrand7` and paste the token.

### Open VSX (Positron, VSCodium, Cursor, Gitpod)

Positron, the IDE many R users are moving to, installs extensions from Open VSX, not from Microsoft's Marketplace.

1. Sign in to <https://open-vsx.org> with GitHub, and link an Eclipse account in your profile settings. You must also sign the Publisher Agreement there.
2. Create an access token at <https://open-vsx.org/user-settings/tokens>.
3. `npx ovsx create-namespace feddelegrand7 -p <token>` (once).

## Publish

From your machine:

```sh
npm run package
npx vsce publish --no-dependencies --packagePath sicher-vscode-0.1.0.vsix
npx ovsx publish sicher-vscode-0.1.0.vsix -p <open-vsx token>
```

Or by hand: upload the `.vsix` at <https://marketplace.visualstudio.com/manage/publishers/feddelegrand7> (**New extension → Visual Studio Code**).

Or from GitHub Actions: add the secrets `VSCE_PAT` and `OVSX_PAT` to the repository, then
`git tag v0.1.0 && git push origin v0.1.0`. `.github/workflows/release.yml` tests, publishes to both
registries and creates a GitHub release with the `.vsix`.

The Marketplace runs a virus scan after upload. The page is live a few minutes later at
<https://marketplace.visualstudio.com/items?itemName=feddelegrand7.sicher-vscode>.
