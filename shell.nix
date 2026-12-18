# Development shell for Monochrome (web + Capacitor Android).
# Usage:
#   NIXPKGS_ALLOW_UNFREE=1 NIXPKGS_ACCEPT_ANDROID_SDK_LICENSE=1 nix-shell
# Web-only (no SDK): nix-shell shell-web.nix
#
# Android SDK paths are exposed for local `npx cap sync android` / Gradle builds.
{
  pkgs ? import <nixpkgs> {
    config.allowUnfree = true;
    android_sdk.accept_license = true;
  },
}:

let
  androidPackages = pkgs.androidenv.composeAndroidPackages {
    cmdLineToolsVersion = "12.0";
    platformToolsVersion = "37.0.3";
    buildToolsVersions = [ "35.0.0" ];
    platformVersions = [ "35" "36" ];
  };
in
pkgs.mkShell {
  buildInputs = with pkgs; [
    nodejs_22
    bun
    jdk21
    androidPackages.androidsdk
  ];

  ANDROID_SDK_ROOT = "${androidPackages.androidsdk}/libexec/android-sdk";
  ANDROID_HOME = "${androidPackages.androidsdk}/libexec/android-sdk";
  JAVA_HOME = "${pkgs.jdk21}";

  shellHook = ''
    echo "Monochrome dev shell — Node $(node -v), Java $(java -version 2>&1 | head -1)"
    echo "ANDROID_SDK_ROOT=$ANDROID_SDK_ROOT"
  '';
}