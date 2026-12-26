{
  description = "DeepSeek Harness (dsh) packaged for Nix";

  nixConfig = {
    extra-substituters = [ "https://nix-cache.ojii3.dev" ];
    extra-trusted-public-keys = [ "dsh:jtVNNzZh0VZhkSoY8z5Ad6dIP7177dOwNWgc7HY8LDw=" ];
  };

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs =
    { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;

      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];

      pkgsFor = system: nixpkgs.legacyPackages.${system};

      version = (lib.importJSON ./package.json).version;

      revision =
        let
          rev = self.rev or self.dirtyRev or "0000000";
        in
        if builtins.isString rev
          && builtins.match "[0-9a-fA-F]{7,40}.*" rev != null
        then
          builtins.substring 0 7 rev
        else
          "0000000";

      mkDsh =
        pkgs:
        let
          inherit (pkgs) lib nodejs pnpm_11;
          pnpm = pnpm_11;
        in
        pkgs.stdenv.mkDerivation (finalAttrs: {
          pname = "dsh";
          inherit version;
          src = ./.;

          pnpmDeps = pkgs.fetchPnpmDeps {
            inherit (finalAttrs) pname version src;
            inherit pnpm;
            fetcherVersion = 5;
            hash = "sha256-Gr+3T34yrRCov2f+UoIR3Rd0NizdwplHS/PyqNt1W7o=";
          };

          nativeBuildInputs = [
            nodejs
            pnpm
            pkgs.pnpmConfigHook
            pkgs.makeWrapper
            pkgs.python3
          ];

          env = {
            DSH_CLIENT_COMMIT_HASH = revision;
            DSH_GATE_CONCURRENCY = "2";
            DSH_GATE_FAIL_FAST = "1";
            # The TypeScript 7 compilers ship prebuilt native binaries whose
            # dynamic loader is unavailable in the Nix build sandbox.
            DSH_LEGACY_TYPESCRIPT_COMPILER = "1";
          };

          buildPhase = ''
            runHook preBuild

            pnpm exec tsx scripts/build.ts \
              --scope artifacts \
              --profile official \
              --stage-dsh-docs

            runHook postBuild
          '';

          installPhase = ''
            runHook preInstall

            runtime=$out/lib/node_modules/@deepseek-ai/dsh
            mkdir -p "$(dirname "$runtime")"

            manifest_backup=$(mktemp)
            clean_manifest=$(mktemp)
            cp apps/cli/package.json "$manifest_backup"
            python3 - "$manifest_backup" "$clean_manifest" <<'PY'
import glob
import json
import os
import platform
import re
import sys

original_path, clean_path = sys.argv[1], sys.argv[2]
manifests = {}
for path in sorted(
    glob.glob('packages/*/*/package.json')
    + glob.glob('vendor/*/package.json')
    + glob.glob('vendor/im/*/package.json')
    + glob.glob('apps/*/package.json')
    + ['native/system/package.json']
    + glob.glob('native/system/packages/*/package.json')
):
    try:
        with open(path) as handle:
            manifest = json.load(handle)
    except (OSError, ValueError):
        continue
    name = manifest.get('name')
    if name:
        manifests[name] = (os.path.dirname(path), manifest)

node_os = {'linux': 'linux', 'darwin': 'darwin', 'win32': 'win32'}.get(
    sys.platform, sys.platform
)
node_arch = {
    'x86_64': 'x64',
    'AMD64': 'x64',
    'aarch64': 'arm64',
    'arm64': 'arm64',
}.get(platform.machine(), platform.machine())
libc = 'glibc' if platform.libc_ver()[0] == 'glibc' else (
    'musl' if sys.platform == 'linux' else None
)


def allowed(values, current):
    if not values:
        return True
    allow = [value for value in values if not value.startswith('!')]
    deny = [value[1:] for value in values if value.startswith('!')]
    if current in deny:
        return False
    return not allow or current in allow


def compatible(manifest):
    return (
        allowed(manifest.get('os'), node_os)
        and allowed(manifest.get('cpu'), node_arch)
        and allowed(manifest.get('libc'), libc)
    )


closure = set()
pending = ['@deepseek-ai/dsh']
while pending:
    name = pending.pop()
    if name in closure or name not in manifests:
        continue
    _, manifest = manifests[name]
    if not compatible(manifest):
        continue
    closure.add(name)
    for section in ('dependencies', 'optionalDependencies', 'peerDependencies'):
        for dependency in manifest.get(section, {}):
            if dependency in manifests:
                pending.append(dependency)

with open(original_path) as handle:
    original = json.load(handle)

deploy_manifest = json.loads(json.dumps(original))
dependencies = deploy_manifest.setdefault('dependencies', {})
added = {}
for name in sorted(closure):
    if name != '@deepseek-ai/dsh' and name not in dependencies:
        dependencies[name] = 'workspace:*'
        added[name] = os.path.relpath(manifests[name][0], 'apps/cli')
with open('apps/cli/package.json', 'w') as handle:
    json.dump(deploy_manifest, handle, indent=2)
    handle.write('\n')

lockfile_path = 'pnpm-lock.yaml'
with open(lockfile_path) as handle:
    lockfile = handle.read()
marker = '\n  apps/cli:\n'
start = lockfile.index(marker) + 1
end = lockfile.index('\n  apps/desktop', start)
block = lockfile[start:end]
lines = block.splitlines()
dep_start = lines.index('    dependencies:') + 1
dev_start = lines.index('    devDependencies:')
existing = set()
for line in lines[dep_start:dev_start]:
    match = re.match(r"^      '?([^':]+)'?:$", line)
    if match:
        existing.add(match.group(1))
inserted = []
for name in sorted(added):
    if name in existing:
        continue
    inserted.extend([
        f"      '{name}':",
        '        specifier: workspace:*',
        f'        version: link:{added[name]}',
    ])
new_block = '\n'.join(lines[:dev_start] + inserted + lines[dev_start:])
with open(lockfile_path, 'w') as handle:
    handle.write(lockfile[:start] + new_block + lockfile[end:])

clean = json.loads(json.dumps(original))
clean.pop('devDependencies', None)
for section in ('dependencies', 'optionalDependencies', 'peerDependencies'):
    entries = clean.get(section, {})
    for name, spec in list(entries.items()):
        if not isinstance(spec, str) or not spec.startswith('workspace:'):
            continue
        entry = manifests.get(name)
        version = entry[1].get('version') if entry is not None else None
        if not isinstance(version, str):
            raise SystemExit(f'nix deploy: unknown workspace package {name}')
        kind = spec[len('workspace:'):]
        if kind == '*':
            entries[name] = version
        elif kind in ('^', '~'):
            entries[name] = kind + version
        else:
            entries[name] = kind
with open(clean_path, 'w') as handle:
    json.dump(clean, handle, indent=2)
    handle.write('\n')
PY

            export pnpm_config_offline=true
            export pnpm_config_trust_lockfile=true
            export pnpm_config_strict_dep_builds=false
            export pnpm_config_pm_on_fail=ignore
            pnpm --filter @deepseek-ai/dsh deploy --prod "$runtime"
            cp "$clean_manifest" "$runtime/package.json"

            rm -f \
              "$runtime/pnpm-lock.yaml" \
              "$runtime/pnpm-workspace.yaml" \
              "$runtime/node_modules/.modules.yaml" \
              "$runtime/node_modules/.pnpm-workspace-state-v1.json"

            helper=$(find "$runtime" -type f \
              -path '*/dsh-subprocess-local/scripts/ensure-spawn-helper.mjs' -print -quit)
            if [ -z "$helper" ]; then
              echo "dsh-subprocess-local helper not found in deploy output" >&2
              exit 1
            fi
            subprocess_pkg=$(dirname "$(dirname "$helper")")
            (cd "$subprocess_pkg" && node scripts/ensure-spawn-helper.mjs)

            patchShebangs "$runtime"

            # /bin/bash does not exist on NixOS.
            while IFS= read -r -d "" file; do
              substituteInPlace "$file" \
                --replace-fail '"/bin/bash"' '"${lib.getExe pkgs.bashInteractive}"'
            done < <(find "$runtime" -type f \
              -path '*/dsh-terminal-bash/lib/index.js' -print0)

            # The addon decodes V8 machine code, which nixpkgs' Node breaks.
            # --expose-internals makes plain require() work instead.
            while IFS= read -r -d "" file; do
              substituteInPlace "$file" \
                --replace-fail 'createRequire(import.meta.url)("node-addon-require-builtin")' \
                '{ requireBuiltin: createRequire(import.meta.url) }'
            done < <(find "$runtime" -type f \
              \( -path '*/dsh-app-boot/lib/index.js' \
                -o -path '*/dsh-app-boot/lib/worker/profile-resolution-bootstrap.js' \) -print0)

            # The inspector worker does not inherit the wrapper's --expose-internals.
            while IFS= read -r -d "" file; do
              substituteInPlace "$file" \
                --replace-fail 'execArgv: []' 'execArgv: ["--expose-internals"]'
            done < <(find "$runtime" -type f \
              -path '*/dsh-experimental-inspector/lib/index.js' -print0)

            mkdir -p "$out/bin"
            # The plugin manager resolves pnpm through PATH when installing
            # profile bundles, so the packaged CLI must find it at runtime.
            makeWrapper ${lib.getExe nodejs} "$out/bin/dsh" \
              --argv0 dsh \
              --add-flags "--expose-internals" \
              --add-flags "$runtime/lib/bin.js" \
              --suffix PATH : ${lib.makeBinPath [ pnpm ]}

            runHook postInstall
          '';

          doInstallCheck = true;
          nativeInstallCheckInputs = [
            pkgs.versionCheckHook
          ];
          versionCheckProgramArg = "--version";

          meta = {
            description = "Open-source agent harness developed by DeepSeek AI";
            homepage = "https://github.com/deepseek-ai/deepseek-harness";
            changelog = "https://github.com/deepseek-ai/deepseek-harness/releases";
            downloadPage = "https://www.npmjs.com/package/@deepseek-ai/dsh";
            license = lib.licenses.mit;
            mainProgram = "dsh";
            platforms = lib.platforms.all;
          };
        });

      mkPackages =
        system:
        let
          dsh = mkDsh (pkgsFor system);
        in
        {
          inherit dsh;
          default = dsh;
        };

      allPackages = lib.genAttrs systems mkPackages;
    in
    {
      packages = allPackages;

      overlays.default = final: _prev: {
        dsh = mkDsh final;
      };

      homeManagerModules.default = import ./nix/home-manager-module.nix {
        defaultPackage = system: allPackages.${system}.dsh;
      };

      apps = lib.genAttrs systems (system: {
        default = {
          type = "app";
          program = "${self.packages.${system}.default}/bin/dsh";
          meta.description = "Run DeepSeek Harness (dsh)";
        };
      });

      devShells = lib.genAttrs systems (system: {
        default = (pkgsFor system).mkShell {
          packages = with pkgsFor system; [
            nodejs
            pnpm
          ];
        };
      });

      formatter = lib.genAttrs systems (system: (pkgsFor system).nixfmt);
    };
}
