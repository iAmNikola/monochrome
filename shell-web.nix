# Lightweight dev shell (web build only — no Android SDK download).
{ pkgs ? import <nixpkgs> {} }:

pkgs.mkShell {
  buildInputs = with pkgs; [ nodejs_22 bun ];
}