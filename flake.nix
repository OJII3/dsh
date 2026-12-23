{
  description = "DeepSeek Harness (dsh) packaged for Nix";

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

      mkDsh =
        pkgs:
        let
          inherit (pkgs) lib;
          version = (lib.importJSON ./package.json).version;

          # The npm tarball ships no lockfile. This lockfile is generated from
          # the same release without devDependencies, as in llm-agents.nix.
          src = pkgs.runCommand "dsh-source" { nativeBuildInputs = [ pkgs.jq ]; } ''
            mkdir -p $out
            tar -xzf ${
              pkgs.fetchurl {
                url = "https://registry.npmjs.org/@deepseek-ai/dsh/-/dsh-${version}.tgz";
                hash = "sha256-tPsdRBoiSa0Pv9rb5Dli3JNh7JAYaSG5yOk9YVrOg4I=";
              }
            } -C $out --strip-components=1
            jq 'del(.devDependencies)' $out/package.json > $out/package.json.tmp
            mv $out/package.json.tmp $out/package.json
            cp ${./nix/package-lock.json} $out/package-lock.json
          '';
        in
        pkgs.buildNpmPackage {
          pname = "dsh";
          inherit version src;

          npmDepsFetcherVersion = 2;
          npmDepsHash = "sha256-0Ab9oM/TlRQDo+U3e5MtOkCZDUg+MVDO+wacbfIVaJg=";

          dontNpmBuild = true;

          nativeBuildInputs = [ pkgs.makeWrapper ];

          postInstall = ''
            # /bin/bash does not exist on NixOS.
            substituteInPlace \
              $out/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-terminal-bash/lib/index.js \
              --replace-fail '"/bin/bash"' '"${lib.getExe pkgs.bashInteractive}"'

            # The addon decodes V8 machine code, which nixpkgs' Node breaks.
            # --expose-internals makes plain require() work instead.
            for f in index.js worker/profile-resolution-bootstrap.js; do
              substituteInPlace \
                $out/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/$f \
                --replace-fail 'createRequire(import.meta.url)("node-addon-require-builtin")' \
                '{ requireBuiltin: createRequire(import.meta.url) }'
            done

            # The inspector worker does not inherit the wrapper's --expose-internals.
            substituteInPlace \
              $out/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-experimental-inspector/lib/index.js \
              --replace-fail 'execArgv: []' 'execArgv: ["--expose-internals"]'

            rm $out/bin/dsh
            makeWrapper ${lib.getExe pkgs.nodejs} $out/bin/dsh \
              --argv0 dsh \
              --add-flags "--expose-internals" \
              --add-flags "$out/lib/node_modules/@deepseek-ai/dsh/lib/bin.js"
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
            sourceProvenance = with lib.sourceTypes; [
              binaryBytecode
              fromSource
            ];
            mainProgram = "dsh";
            platforms = lib.platforms.all;
          };
        };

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
