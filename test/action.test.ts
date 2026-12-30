import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const hasActionlint = spawnSync('actionlint', ['--version']).status === 0;

// Plain-text checks: this repo has no YAML parser on purpose (no npm packages).
function steps(text: string): string[] {
  return text.split(/\n {4}- /).slice(1);
}

describe('given each composite action', () => {
  for (const [file, inputs] of [
    ['action.yml', ['project-dir', 'forge-ref', 'node-version', 'artifact-name', 'target', 'snap', 'snap-required', 'locale']],
    ['publish/action.yml', ['tag', 'forge-ref', 'pattern', 'token']],
  ] as const) {
    it(`when ${file} is read, then it is a composite action with the documented inputs`, () => {
      assert.ok(existsSync(file), `${file} is missing`);
      const text = readFileSync(file, 'utf8');
      assert.match(text, /using: composite/);
      for (const input of inputs) assert.match(text, new RegExp(`\\n  ${input}:`), `input ${input}`);
    });

    it(`when every step of ${file} that runs a command is inspected, then it declares a shell`, () => {
      const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const runSteps = steps(text).filter((step) => /\n {6}run:/.test(step) || step.startsWith('run:'));
      assert.ok(runSteps.length > 0, 'expected at least one run step');
      for (const step of runSteps) assert.match(step, /\n {6}shell: bash/, step.split('\n')[0]);
    });
  }
});

describe('given the self-test workflow', () => {
  it('when linted with actionlint, then it reports nothing (inputs match action.yml)', { skip: !hasActionlint && 'actionlint not installed' }, () => {
    assert.ok(existsSync('.github/workflows/self-test.yml'), 'self-test.yml is missing');
    const result = spawnSync('actionlint', ['.github/workflows/self-test.yml'], { encoding: 'utf8' });
    assert.equal(result.stdout + result.stderr, '');
    assert.equal(result.status, 0);
  });
});

describe('given the build action packages and uploads', () => {
  it('when action.yml is read, then CPack stages outside dist and only the release files are uploaded', () => {
    const text = readFileSync('action.yml', 'utf8');
    // CPack's DragNDrop staging dir contains a symlink to /Applications; uploading dist/* would follow it.
    assert.ok(!/cpack[^\n]*-B "\$GITHUB_WORKSPACE\/dist"/.test(text), 'cpack must not use dist as its build directory');
    assert.ok(!/path: dist\/\*\s*$/m.test(text), 'upload only dist/*.dmg and dist/*.zip');
  });
});

describe('given the build action needs the app name and version', () => {
  it('when action.yml is read, then it asks forge info and no longer reads forge.json', () => {
    const text = readFileSync('action.yml', 'utf8');
    assert.ok(!text.includes('forge.json'), 'forge.json no longer exists');
    assert.ok(text.includes('.forge/bin/forge info --project "$PROJECT_DIR" --field name'));
    assert.ok(text.includes('.forge/bin/forge info --project "$PROJECT_DIR" --field version'));
  });
});

describe('given the build action signs and notarizes', () => {
  it('when action.yml is read, then signing goes through macos-sign.sh and the secrets are optional inputs', () => {
    const text = readFileSync('action.yml', 'utf8');
    assert.ok(!text.includes('codesign --force --deep -s -'), 'signing must go through the script');
    for (const step of ['import-certificate', 'sign "$RUNNER_TEMP/forge-out/${name}.app"', 'notarize "$RUNNER_TEMP/forge-out/${name}.app"', 'staple "$RUNNER_TEMP/forge-out/${name}.app"']) {
      assert.ok(text.includes(`.forge/scripts/macos-sign.sh ${step}`), step);
    }
    for (const input of ['macos-certificate-p12', 'macos-certificate-password', 'macos-signing-identity', 'notary-key-p8', 'notary-key-id', 'notary-issuer-id']) {
      assert.match(text, new RegExp(`\\n  ${input}:`), `input ${input}`);
    }
  });
});

describe('given the build action builds the DMG', () => {
  it('when action.yml is read, then the DMG goes through macos-dmg.sh (it retries when the Finder keeps the volume busy)', () => {
    const text = readFileSync('action.yml', 'utf8');
    assert.ok(text.includes('.forge/scripts/macos-dmg.sh "$RUNNER_TEMP/forge-out/CPackConfig.cmake" "$RUNNER_TEMP/forge-cpack" "$shown"'));
    const macosPackage = steps(text).find((step) => step.startsWith('name: Package\n')) ?? '';
    assert.ok(macosPackage.length > 0 && !/^\s*cpack /m.test(macosPackage), 'the macOS package step must not call cpack directly (Linux does, with CPack generators)');
  });
});

describe('given an app with language packs', () => {
  it('when action.yml is read, then the build is strict about translations and the packs travel with the release files', () => {
    const text = readFileSync('action.yml', 'utf8');
    assert.ok(text.includes('forge build --project "$PROJECT_DIR" --out "$RUNNER_TEMP/forge-src" --strict-i18n'));
    assert.ok(text.includes('cp "$RUNNER_TEMP/forge-src/lang/"*.lang "$GITHUB_WORKSPACE/dist/"'), 'the packs are copied next to the dmg and the zip');
    assert.match(text, /path: \|\n\s+dist\/\*\.dmg\n\s+dist\/\*\.zip\n\s+dist\/\*\.lang/);
  });
});

describe('given the build action supports Linux', () => {
  const text = readFileSync('action.yml', 'utf8');
  const stepNamed = (fragment: string): string => steps(text).find((step) => step.includes(fragment)) ?? '';

  it('when action.yml is read, then it has the target input (macos by default) and the snap input (true by default)', () => {
    assert.match(text, /\n {2}target:\n(?: {4}.*\n)*? {4}default: macos/);
    assert.match(text, /\n {2}snap:\n(?: {4}.*\n)*? {4}default: 'true'/);
  });

  it('when action.yml is read, then the macOS-only requirement is replaced by a runner and target consistency check', () => {
    assert.ok(!text.includes('Require macOS'));
    const check = stepNamed('runner and target');
    assert.ok(check, 'a step that checks the runner against the target');
    assert.match(check, /runner\.os/);
    assert.match(check, /exit 1/);
    assert.ok(text.indexOf('runner and target') < text.indexOf('uses: actions/checkout@v4'), 'the check runs first');
  });

  it('when the macOS steps are inspected, then they run only for target macos', () => {
    for (const fragment of ['Import the signing certificate', 'Generate sources', 'Sign, notarize', 'name: Package\n', 'name: Build\n']) {
      assert.match(stepNamed(fragment), /if: inputs\.target == 'macos'/, fragment);
    }
  });

  it('when the Linux steps are inspected, then they run only for target linux and use the tools forge CI proved', () => {
    const linuxSteps = steps(text).filter((step) => /^name: .*\(Linux\)/.test(step));
    assert.ok(linuxSteps.length >= 5, 'expected the Linux steps to be named "(Linux)"');
    for (const step of linuxSteps) assert.match(step, /if: inputs\.target == 'linux'/, step.split('\n')[0]);
    const joined = linuxSteps.join('\n');
    for (const pkg of ['cmake', 'g++', 'pkg-config', 'libgtk-4-dev', 'libsoup-3.0-dev', 'rpm', 'squashfs-tools']) assert.ok(joined.includes(pkg), pkg);
    assert.ok(joined.includes('--strict-i18n --target linux'));
    assert.ok(joined.includes('cmake --build'));
    assert.match(joined, /cpack -G "\$\(IFS=';'; echo "\$\{generators\[\*\]\}"\)" --config "\$RUNNER_TEMP\/forge-out\/CPackConfig\.cmake" -B "\$RUNNER_TEMP\/forge-cpack"/);
    assert.ok(joined.includes('.forge/scripts/linux-appimage.sh'));
    assert.ok(joined.includes('cp "$RUNNER_TEMP/forge-src/lang/"*.lang "$GITHUB_WORKSPACE/dist/"'));
  });

  it('when the Linux outputs are named, then they follow <name>-<version>-linux-<x86_64|arm64> and the AppImage is built from a DESTDIR install', () => {
    assert.ok(text.includes('linux-${arch}'));
    assert.match(text, /x86_64\)\s+arch=x86_64/);
    assert.match(text, /aarch64\|arm64\)\s+arch=arm64/);
    assert.ok(text.includes('DESTDIR="$RUNNER_TEMP/forge-root" cmake --install'));
    assert.ok(text.includes('${name}-${version}-linux-${arch}${suffix}.AppImage'));
    assert.ok(text.includes('${name}-${version}-linux-${arch}${suffix}.snap'));
  });

  it('when snap-required is "false", then a snap build failure (for example a Snap Store outage) does not fail the job: the snap is not named or uploaded and a warning says so', () => {
    const text = readFileSync('action.yml', 'utf8');
    assert.match(text, /\n {2}snap-required:\n(?: {4}.*\n)*? {4}default: 'true'/);
    const snap = stepNamed('snapcore/action-build');
    assert.match(snap, /continue-on-error: \$\{\{ inputs\.snap-required != 'true' \}\}/);
    assert.match(stepNamed('Name the snap (Linux)'), /steps\.snapcraft\.outcome == 'success'/);
    const warning = stepNamed('Warn that the snap was skipped');
    assert.match(warning, /steps\.snapcraft\.outcome == 'failure'/);
    assert.match(warning, /::warning::/);
    assert.match(readFileSync('README.md', 'utf8'), /snap-required/);
  });

  it('when the snap step is inspected, then it is optional and uses snapcore/action-build pinned by a commit sha', () => {
    const snap = stepNamed('snapcore/action-build');
    assert.match(snap, /if: inputs\.target == 'linux' && inputs\.snap == 'true'/);
    assert.match(snap, /uses: snapcore\/action-build@[0-9a-f]{40}/);
  });

  it('when the upload is inspected, then it also carries the Linux release files and the version output covers every target', () => {
    for (const glob of ['dist/*.deb', 'dist/*.rpm', 'dist/*.tar.gz', 'dist/*.AppImage', 'dist/*.snap']) assert.ok(text.includes(glob), glob);
    assert.match(text, /value: \$\{\{ steps\.package\.outputs\.version \|\| steps\.package-linux\.outputs\.version \|\| steps\.package-windows\.outputs\.version \}\}/);
  });
});

describe('given a publish job that has not checked out the app repository', () => {
  it('when the release step is read, then it sets GH_REPO to the current repository so gh needs no checkout, and the README says so', () => {
    const text = readFileSync('publish/action.yml', 'utf8');
    const step = text.slice(text.indexOf('- name: Create the release'));
    assert.match(step, /GH_REPO: \$\{\{ github\.repository \}\}/);
    const readme = readFileSync('README.md', 'utf8');
    assert.match(readme, /needs no checkout/i);
  });
});

describe('given artifacts from a build matrix', () => {
  it('when publish/action.yml is read, then it downloads by pattern (default dist*) and merges them into dist', () => {
    const text = readFileSync('publish/action.yml', 'utf8');
    assert.match(text, /\n {2}pattern:\n(?: {4}.*\n)*? {4}default: dist\*/);
    assert.ok(text.includes('pattern: ${{ inputs.pattern }}'));
    assert.ok(text.includes('merge-multiple: true'));
    assert.ok(!text.includes('name: ${{ inputs.artifact-name }}'), 'no single-name download');
  });

  it('when the README is read, then it documents Linux and the matrix artifact names', () => {
    const text = readFileSync('README.md', 'utf8');
    for (const word of ['target: linux', 'dist-linux-arm64', 'pattern', 'ubuntu-24.04-arm', 'snap']) assert.ok(text.includes(word), word);
  });

  it('when the self-test is read, then it builds hello-world on both Linux runners and the check passes actionlint', () => {
    const text = readFileSync('.github/workflows/self-test.yml', 'utf8');
    assert.ok(text.includes('ubuntu-24.04-arm') && text.includes('ubuntu-24.04'));
    assert.ok(text.includes('target: linux'));
  });
});

describe('given a language variant (the locale input)', () => {
  const text = readFileSync('action.yml', 'utf8');
  const stepNamed = (fragment: string): string => steps(text).find((step) => step.includes(fragment)) ?? '';

  it('when action.yml is read, then locale is optional and empty by default', () => {
    assert.match(text, /\n {2}locale:\n(?: {4}.*\n)*? {4}default: ''/);
  });

  it('when the check step runs, then a locale that is not a plain tag (pt-BR, fr, zh-Hant-TW) is refused before anything is built', () => {
    const check = stepNamed('runner and target');
    assert.match(check, /LOCALE: \$\{\{ inputs\.locale \}\}/);
    assert.match(check, /\[A-Za-z\]\{2,3\}/);
    assert.match(check, /exit 1/);
  });

  it('when forge build runs on either target, then the locale is passed as --bundle-locale only when it is set', () => {
    for (const fragment of ['name: Generate sources\n', 'name: Generate sources (Linux)']) {
      const step = stepNamed(fragment);
      assert.match(step, /LOCALE: \$\{\{ inputs\.locale \}\}/, fragment);
      assert.ok(step.includes('${LOCALE:+--bundle-locale "$LOCALE"}'), fragment);
    }
  });

  it('when cmake configures on either target, then FORGE_VARIANT carries the locale (empty means the default package)', () => {
    for (const fragment of ['name: Build\n', 'name: Build (Linux)']) {
      const step = stepNamed(fragment);
      assert.match(step, /LOCALE: \$\{\{ inputs\.locale \}\}/, fragment);
      assert.ok(step.includes('-DFORGE_VARIANT="$LOCALE"'), fragment);
    }
  });

  it('when the macOS files are named, then dmg and zip get the -<tag> suffix and nothing changes without a locale', () => {
    const step = stepNamed('name: Package\n');
    assert.ok(step.includes('suffix="${LOCALE:+-$LOCALE}"'));
    assert.ok(step.includes('${name}-${version}-darwin-arm64${suffix}.dmg'));
    assert.ok(step.includes('${name}-${version}-darwin-arm64${suffix}.zip'));
  });

  it('when the Linux files are named, then every package and the snap get the suffix', () => {
    const packaging = stepNamed('Package deb, rpm, tar.gz and AppImage (Linux)');
    assert.ok(packaging.includes('suffix="${LOCALE:+-$LOCALE}"'));
    assert.ok(packaging.includes('mv "$RUNNER_TEMP/forge-cpack/${name}-${version}-linux-${arch}${suffix}.${kind}" "$GITHUB_WORKSPACE/dist/"'));
    assert.ok(stepNamed('Name the snap (Linux)').includes('suffix="${LOCALE:+-$LOCALE}"'));
  });

  it('when a variant is built, then the language packs are not copied again (the default build publishes them)', () => {
    assert.equal((text.match(/if \[ -z "\$LOCALE" \] && compgen -G/g) ?? []).length, 3);
  });

  it('when the README is read, then it documents the locale input, the file names and the artifact names', () => {
    const readme = readFileSync('README.md', 'utf8');
    for (const word of ['locale: pt-BR', 'FORGE_VARIANT', 'dist-macos-pt-BR', '-pt-BR.dmg', 'variants']) assert.ok(readme.includes(word), word);
  });

  it('when the self-test is read, then it also builds a variant (locale: pt-BR) on macOS and Linux', () => {
    const selfTest = readFileSync('.github/workflows/self-test.yml', 'utf8');
    assert.match(selfTest, /locale: pt-BR/);
    assert.ok(selfTest.includes('macos-latest') && selfTest.includes('dist-macos-pt-BR') && selfTest.includes('dist-linux-x86_64-pt-BR'));
  });
});

describe('given the build action supports Windows', () => {
  const text = readFileSync('action.yml', 'utf8');
  const windowsSteps = steps(text).filter((step) => /^name: .*\(Windows\)/.test(step));
  const joined = windowsSteps.join('\n');

  it('when the runner is checked, then target windows needs a Windows runner', () => {
    const check = steps(text).find((step) => step.includes('runner and target')) ?? '';
    assert.match(check, /macos:macOS \| linux:Linux \| windows:Windows\)/);
    assert.match(check, /use macos, linux or windows/);
  });

  it('when the Windows steps are inspected, then they run only for target windows', () => {
    assert.ok(windowsSteps.length >= 4, 'expected the Windows steps to be named "(Windows)"');
    for (const step of windowsSteps) assert.match(step, /if: inputs\.target == 'windows'/, step.split('\n')[0]);
  });

  it('when the app is built, then it is strict about translations and takes the locale like the other targets', () => {
    assert.ok(joined.includes('--strict-i18n --target windows ${LOCALE:+--bundle-locale "$LOCALE"}'));
    assert.ok(joined.includes('-DFORGE_VARIANT="$LOCALE"'));
    assert.match(joined, /cmake --build "\$temp\/forge-out" --config Release/);
  });

  it('when the .msi tool is installed, then its version is pinned below 6, where WiX starts to ask for a license fee', () => {
    assert.match(joined, /dotnet tool update --global wix --version 4\.\d+\.\d+/);
    assert.match(joined, /WixToolset\.UI\.wixext\/4\.\d+\.\d+/);
  });

  it('when the files are packaged, then the program itself is the .exe, CPack makes only the .msi, and both carry the platform, the architecture and the suffix', () => {
    assert.ok(joined.includes('cpack -C Release -G WIX --config "$temp/forge-out/CPackConfig.cmake" -B "$temp/forge-cpack"'));
    assert.ok(joined.includes('file="${name}-${version}-windows-${arch}${suffix}"'));
    assert.ok(joined.includes('mv "$temp/forge-cpack/${file}.msi" dist/'));
    assert.doesNotMatch(joined, /inno|zip/i);
    for (const glob of ['dist/*.msi', 'dist/*.exe']) assert.ok(text.includes(glob), glob);
  });

  it('when paths of the runner are used, then their backslashes are turned first (bash would read them as escapes in a glob)', () => {
    assert.ok(!/RUNNER_TEMP\//.test(joined), 'use temp="$(cygpath -m "$RUNNER_TEMP")"');
  });

  it('when the README and the self-test are read, then they cover Windows on x64 and arm64', () => {
    const readme = readFileSync('README.md', 'utf8');
    for (const word of ['target: windows', 'windows-2025', 'windows-11-arm', 'dist-windows-x86_64', '.msi', 'SmartScreen', '--forge-install --quiet']) assert.ok(readme.includes(word), word);
    const selfTest = readFileSync('.github/workflows/self-test.yml', 'utf8');
    for (const word of ['target: windows', 'windows-2025', 'windows-11-arm', '--forge-install', '--forge-uninstall']) assert.ok(selfTest.includes(word), word);
  });
});

describe('given the AppImage and the .msi are opt-in', () => {
  const text = readFileSync('action.yml', 'utf8');
  const step = (name: string) => steps(text).find((s) => s.startsWith(`name: ${name}`)) ?? '';

  it('when the inputs are read, then appimage and msi are off by default', () => {
    for (const input of ['appimage', 'msi']) assert.match(text, new RegExp(`\\n {2}${input}:\\n(?: {4}.*\\n)*? {4}default: 'false'`), input);
  });

  it('when the Linux packages are made, then the AppImage is built only with appimage "true"', () => {
    const packaging = step('Package deb, rpm, tar.gz and AppImage (Linux)');
    assert.ok(packaging.includes('APPIMAGE: ${{ inputs.appimage }}'));
    assert.match(packaging, /if \[ "\$APPIMAGE" = true \]; then\n(?:.*\n){1,6}?.*linux-appimage\.sh/);
  });

  it('when the Windows files are made, then WiX is installed and the .msi packaged only with msi "true"; the .exe always', () => {
    assert.match(step('Install the .msi tool (Windows)'), /if: inputs\.target == 'windows' && inputs\.msi == 'true'/);
    const packaging = step('Package exe and msi (Windows)');
    assert.ok(packaging.includes('MSI: ${{ inputs.msi }}'));
    assert.match(packaging, /if \[ "\$MSI" = true \]; then\n(?:.*\n){0,4}?.*cpack -C Release -G WIX/);
    assert.match(packaging, /\n {8}mv "\$temp\/forge-out\/\$\{file\}\.exe" dist\/\n/);
  });

  it('when the self-test and the README are read, then both inputs are exercised and documented', () => {
    const selfTest = readFileSync('.github/workflows/self-test.yml', 'utf8');
    assert.match(selfTest, /appimage: 'true'/);
    assert.match(selfTest, /msi: \$\{\{ matrix\.locale == '' \}\}/);
    const readme = readFileSync('README.md', 'utf8');
    assert.match(readme, /`appimage` \(Linux only, default `false`\)/);
    assert.match(readme, /`msi` \(Windows only, default `false`\)/);
  });
});

describe('given the self-test also runs the default, without AppImage and .msi', () => {
  const selfTest = readFileSync('.github/workflows/self-test.yml', 'utf8');

  it('when the variant and pt-BR jobs run, then they leave both inputs off and check that neither file exists', () => {
    const variant = selfTest.slice(selfTest.indexOf('build-hello-world-variant:'));
    assert.doesNotMatch(variant, /appimage:|msi:/);
    assert.match(selfTest, /msi: \$\{\{ matrix\.locale == '' \}\}/);
    assert.ok(selfTest.includes('the default must not build an .msi'));
    assert.ok(selfTest.includes('the default must not build an AppImage'));
  });

  it('when the README lists the variant files, then the AppImage is marked as opt-in there too', () => {
    const line = readFileSync('README.md', 'utf8').split('\n').find((l) => l.startsWith('Every file name gets')) ?? '';
    assert.match(line, /-pt-BR\.deb/);
    assert.match(line, /\.tar\.gz` with `targz: true`/);
    assert.match(line, /\.AppImage` with `appimage: true`/);
  });
});

describe('given an app with a display name (the installed bundle and the DMG volume carry it)', () => {
  const packaging = readFileSync('action.yml', 'utf8').split(/\n {4}- /).find((s) => s.startsWith('name: Package\n')) ?? '';

  it('when macOS is packaged, then the visible name comes from the CPack configuration, or is the name', () => {
    assert.match(packaging, /shown="\$\(sed -n .*CPACK_DMG_VOLUME_NAME.*CPackConfig\.cmake"\)"/);
    assert.ok(packaging.includes('shown="${shown:-$name}"'));
  });

  it('when the DMG is retried, then the volume it detaches has the visible name', () => {
    assert.ok(packaging.includes('macos-dmg.sh "$RUNNER_TEMP/forge-out/CPackConfig.cmake" "$RUNNER_TEMP/forge-cpack" "$shown"'));
  });

  it('when the .zip is made, then the bundle in it has the visible name', () => {
    assert.ok(packaging.includes('ditto "$RUNNER_TEMP/forge-out/${name}.app" "$RUNNER_TEMP/forge-zip/${shown}.app"'));
    assert.ok(packaging.includes('ditto -c -k --keepParent "$RUNNER_TEMP/forge-zip/${shown}.app"'));
  });
});

describe('given each system has its own default packages', () => {
  const text = readFileSync('action.yml', 'utf8');
  const step = (name: string) => steps(text).find((s) => s.startsWith(`name: ${name}`)) ?? '';

  it('when the inputs are read, then the .dmg, .deb, .rpm and .snap are on and the rest is off', () => {
    for (const [value, inputs] of [['true', ['dmg', 'deb', 'rpm', 'snap']], ['false', ['zip', 'pkg', 'targz', 'appimage', 'msi']]] as const) {
      for (const input of inputs) assert.match(text, new RegExp(`\\n {2}${input}:\\n(?: {4}.*\\n)*? {4}default: '${value}'`), input);
    }
  });

  it('when macOS is packaged, then the .dmg is made and signed unless dmg is "false"; the .zip only with zip "true"', () => {
    const packaging = step('Package\n');
    assert.ok(packaging.includes('DMG: ${{ inputs.dmg }}'));
    const block = /\n {8}if \[ "\$DMG" = true \]; then\n([\s\S]*?)\n {8}fi\n/.exec(packaging)?.[1] ?? '';
    for (const part of ['macos-dmg.sh', 'macos-sign.sh sign "$dmg"', 'macos-sign.sh notarize "$dmg"', 'macos-sign.sh staple "$dmg"']) assert.ok(block.includes(part), part);
    assert.ok(!block.includes('.zip'));
    assert.ok(packaging.includes('ZIP: ${{ inputs.zip }}'));
    assert.match(packaging, /if \[ "\$ZIP" = true \]; then\n(?:.*\n){0,6}?.*ditto -c -k --keepParent/);
  });

  it('when Linux is packaged, then CPack makes only the requested .tar.gz, .deb and .rpm, and is not run for none', () => {
    const packaging = step('Package deb, rpm, tar.gz and AppImage (Linux)');
    for (const line of ['if [ "$TARGZ" = true ]; then generators+=(TGZ); kinds+=(tar.gz); fi', 'if [ "$DEB" = true ]; then generators+=(DEB); kinds+=(deb); fi', 'if [ "$RPM" = true ]; then generators+=(RPM); kinds+=(rpm); fi', 'if [ "${#kinds[@]}" -gt 0 ]; then', 'cpack -G "$(IFS=\';\'; echo "${generators[*]}")" --config']) assert.ok(packaging.includes(line), line);
  });

  it('when the Linux tools are installed, then rpm and squashfs-tools come only when their format is asked for', () => {
    const tools = step('Install the build tools (Linux)');
    assert.ok(tools.includes('if [ "$RPM" = true ]; then packages+=(rpm); fi'));
    assert.ok(tools.includes('if [ "$APPIMAGE" = true ]; then packages+=(squashfs-tools); fi'));
  });

  it('when the README is read, then it documents the inputs', () => {
    const readme = readFileSync('README.md', 'utf8');
    for (const [input, system, value] of [['dmg', 'macOS', 'true'], ['zip', 'macOS', 'false'], ['deb', 'Linux', 'true'], ['rpm', 'Linux', 'true'], ['snap', 'Linux', 'true'], ['targz', 'Linux', 'false']]) assert.ok(readme.includes(`\`${input}\` (${system} only, default \`${value}\`)`), input);
  });
});

describe('given the self-test', () => {
  const selfTest = readFileSync('.github/workflows/self-test.yml', 'utf8');
  const jobs = new Map(selfTest.split(/\n(?= {2}[a-z-]+:\n)/).map((job) => [/^ {2}([a-z-]+):/.exec(job)?.[1] ?? '', job]));

  it('when a job tests packages, languages or the setup, then it builds Hello at the tag that has them', () => {
    for (const name of ['build-hello-world', 'build-hello-world-linux', 'build-hello-world-windows', 'build-hello-world-variant']) {
      assert.match(jobs.get(name) ?? '', /repository: camaleaun\/forge-hello-world\n {10}ref: v0\.5\.0-rc\.3\n/, name);
    }
  });

  it('when the minimal Hello is built, then each system gets the program alone', () => {
    const job = jobs.get('build-minimal-hello') ?? '';
    assert.doesNotMatch(job, /ref: v|dmg:|zip:|targz:|deb:|rpm:|snap:|appimage:|msi:/);
    for (const word of ['macos-latest', 'ubuntu-24.04', 'ubuntu-24.04-arm', 'windows-2025', 'windows-11-arm', '.dmg', 'hdiutil attach', '.deb', '.rpm', '.snap', '.exe', '--forge-install']) assert.ok(job.includes(word), word);
  });
});

describe('given the macOS installer package is opt-in', () => {
  const text = readFileSync('action.yml', 'utf8');
  const packaging = text.split(/\n {4}- /).find((s) => s.startsWith('name: Package\n')) ?? '';

  it('when the inputs are read, then pkg is off by default', () => {
    assert.match(text, /\n {2}pkg:\n(?: {4}.*\n)*? {4}default: 'false'/);
  });

  it('when macOS is packaged with pkg "true", then pkgbuild makes a .pkg that installs the signed app in /Applications', () => {
    assert.ok(packaging.includes('PKG: ${{ inputs.pkg }}'));
    assert.match(packaging, /if \[ "\$PKG" = true \]; then\n(?:.*\n){0,6}?.*pkgbuild --component "\$RUNNER_TEMP\/forge-zip\/\$\{shown\}\.app" --install-location \/Applications/);
    assert.ok(packaging.includes('${name}-${version}-darwin-arm64${suffix}.pkg'));
    assert.match(text, /\n {10}dist\/\*\.pkg\n/);
  });

  it('when the README and the self-test are read, then they cover it', () => {
    assert.match(readFileSync('README.md', 'utf8'), /`pkg` \(macOS only, default `false`\)/);
    const selfTest = readFileSync('.github/workflows/self-test.yml', 'utf8');
    assert.match(selfTest, /pkg: 'true'/);
    assert.ok(selfTest.includes('pkgutil --payload-files'));
  });
});
