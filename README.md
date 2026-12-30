# forge-action

GitHub Actions for [forge](https://github.com/camaleaun/forge) apps.

Each platform has its default packages, and the other formats are asked for by name:

| Platform | By default | On request |
|---|---|---|
| macOS (arm64) | `.dmg` | `.zip` with the `.app` |
| Linux (x86_64 and arm64) | `.deb`, `.rpm`, `.snap` | `.tar.gz`, `.AppImage` |
| Windows (x86_64 and arm64) | `.exe` | `.msi` |

## Build and package

```yaml
jobs:
  build:
    runs-on: macos-latest
    steps:
      - uses: actions/checkout@v4
      - uses: camaleaun/forge-action@v1
        with:
          project-dir: .          # holds package.json, App.tsx and App.css
          forge-ref: trunk        # commit, tag or branch of camaleaun/forge
```

Inputs: `project-dir`, `forge-ref`, `node-version` (default 24), `target` (`macos` default, `linux` or `windows`), `dmg` (macOS only, default `true`), `zip` (macOS only, default `false`), `pkg` (macOS only, default `false`) (an installer for /Applications, not signed), `deb` (Linux only, default `true`), `rpm` (Linux only, default `true`), `snap` (Linux only, default `true`), `targz` (Linux only, default `false`), `snap-required` (Linux only, default `true`), `appimage` (Linux only, default `false`), `msi` (Windows only, default `false`), `locale` (a language variant, default empty), `artifact-name` (default `dist`). Output: `version`.
The runner must match the target: the action fails early otherwise.
The job uploads `dist/` with `<app>-<version>-darwin-arm64.dmg`, and `.zip` with `zip: true`. Without signing inputs the app is signed ad-hoc and not notarized (macOS asks the user to confirm on first launch).

## Linux and build matrix

`target: linux` runs on `ubuntu-24.04` (x86_64) and `ubuntu-24.04-arm` (arm64). It installs GTK 4 and the build tools with apt, runs `forge build --target linux`, builds with cmake and packages with CPack plus forge's `scripts/linux-appimage.sh`. Files in `dist/`:
`<app>-<version>-linux-<x86_64|arm64>.deb`, `.rpm` and `.snap`, plus `.tar.gz` with `targz: true` and `.AppImage` with `appimage: true`, plus the `*.lang` packs of an app with i18n.
The `.snap` is built by `snapcore/action-build` (pinned by commit); pass `snap: false` to skip it. With `snap-required: false` a failed snap build (for example when the Snap Store is down) does not fail the job: the step shows a warning and the release simply has no `.snap`.

Artifact names must be unique per job, so give each matrix job its own `artifact-name` (`dist-macos`, `dist-linux-x86_64`, `dist-linux-arm64`):

```yaml
jobs:
  build:
    strategy:
      matrix:
        include:
          - { os: macos-latest, target: macos, artifact: dist-macos }
          - { os: ubuntu-24.04, target: linux, artifact: dist-linux-x86_64 }
          - { os: ubuntu-24.04-arm, target: linux, artifact: dist-linux-arm64 }
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v4
      - uses: camaleaun/forge-action@v1
        with:
          target: ${{ matrix.target }}
          artifact-name: ${{ matrix.artifact }}
  publish:
    needs: build
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: camaleaun/forge-action/publish@v1   # downloads dist* and merges them
```

## Windows

`target: windows` runs on `windows-2025` (x86_64) and `windows-11-arm` (arm64). It runs `forge build --target windows`, builds with the Visual C++ of the runner and with `msi: true` also packages the `.msi` with CPack and WiX 4 (installed by the action). Files in `dist/`:

| File | What it is |
|---|---|
| `<app>-<version>-windows-<x86_64\|arm64>.exe` | The app itself: runs without installing, or installs, updates and removes itself for the current user, no administrator needed (`--forge-install --quiet` does it without questions). An app with `"forge": { "install": false }` has no setup: the file is only the program. Windows 10 or newer |
| `<app>-<version>-windows-<x86_64\|arm64>.msi` | Only with `msi: true`: installer for the whole machine, needs an administrator |

The files are not signed: Windows shows a SmartScreen warning for a downloaded file (**More info**, then **Run anyway**).

```yaml
          - { os: windows-2025, target: windows, artifact: dist-windows-x86_64 }
          - { os: windows-11-arm, target: windows, artifact: dist-windows-arm64 }
```

With `target: windows` in a job, `locale` works as below and adds the same `-<tag>` suffix to both files.

## Language variants

The default package is English; it detects the system language and downloads the language pack. Set `locale` to build the variant for one locale instead: its pack (a file of the app's `languages/`) is embedded in the binary, so the app opens in that language out of the box, even offline, and the language menu still lets the user switch to English.

```yaml
      - uses: camaleaun/forge-action@v1
        with:
          target: ${{ matrix.target }}
          locale: pt-BR                       # forge build --bundle-locale pt-BR, cmake -DFORGE_VARIANT=pt-BR
          artifact-name: dist-macos-pt-BR     # artifact names stay yours; dist-<platform>-<tag> is the convention
```

Every file name gets `-<tag>` before the extension: `<app>-<version>-darwin-arm64-pt-BR.dmg` (and `-pt-BR.zip` with `zip: true`), and `<app>-<version>-linux-<x86_64|arm64>-pt-BR.deb`, `.rpm` and `.snap`, plus `.tar.gz` with `targz: true` and `.AppImage` with `appimage: true` (the internal package, snap and app names and the app id do not change). A variant job does not upload the `*.lang` packs again; the default job does. Name the variant artifacts so that `dist*` still matches them (`dist-macos-pt-BR`): the publish job merges them with the default files, and `forge manifest` lists them under `variants` in `latest.json`, leaving `platforms`, `packages` and `languages` as they were. The tag must look like a locale tag (`pt-BR`, `fr`, `zh-Hant-TW`) and be one of the app's language files, otherwise the build fails. With `locale` empty the build is the default one. Needs a forge that has `--bundle-locale` (`forge-ref` set to a recent commit).

## Signing and notarization (optional)
Pass the Apple credentials as inputs and the app and the `.dmg` are signed with a Developer ID, notarized and stapled:

```yaml
      - uses: camaleaun/forge-action@v1
        with:
          macos-certificate-p12: ${{ secrets.MACOS_CERTIFICATE_P12 }}
          macos-certificate-password: ${{ secrets.MACOS_CERTIFICATE_PASSWORD }}
          macos-signing-identity: ${{ secrets.MACOS_SIGNING_IDENTITY }}
          notary-key-p8: ${{ secrets.NOTARY_KEY_P8 }}
          notary-key-id: ${{ secrets.NOTARY_KEY_ID }}
          notary-issuer-id: ${{ secrets.NOTARY_ISSUER_ID }}
```
Needs a paid Apple Developer account. The steps live in forge's `scripts/macos-sign.sh`.

## Publish a release

```yaml
  publish:
    needs: build
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: camaleaun/forge-action/publish@v1
```

Input `pattern` (default `dist*`) selects the artifacts to download; all matches are merged (`merge-multiple`) into one release. It replaces the old `artifact-name` input.
It writes `latest.json` (sha256 and URL per platform, read by the app's auto-updater) and creates the release for the tag.
Tags with a hyphen (`v1.0.0-rc.1`) are published as prereleases. Since v1.2.1 the publish action needs no checkout of the app repository (it sets `GH_REPO` for `gh`).

## Tests
`npm test` checks the action metadata; `actionlint` lints the self-test workflow. No npm packages are installed.

## License
MIT
