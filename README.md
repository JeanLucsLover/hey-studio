<p align="center"><img src="src-tauri/icons/icon.png" width="112" alt="Hey! Studio icon"></p>

# Hey! Studio

**Put your own voice into *The Legend of Zelda: Ocarina of Time* (Switch 2).** Record new lines for any character,
mix them, and build a voice mod that plays in the game through Longshot, all in one free Windows app.

**Beta 0.9.0** · Windows 10 and 11 · game version 1.1.1, English voices · Longshot nightly-920 or newer

![The Record tab](docs/images/record.png)

## Get it

1. Download **`Hey-Studio-v0.9.0-setup.exe`** from the [releases page](https://github.com/JeanLucsLover/hey-studio/releases)
   and run it. It installs for you only, with no administrator password, and puts Hey! Studio in the Start menu.
2. Follow the **[getting-started guide](GETTING_STARTED.md)**. It takes you from your game file to hearing your voice
   in the game.

You need your own copy of the game (the `.nup` file you already use with Longshot), a microphone, and Longshot.
Hey! Studio comes with no game files, and nothing is uploaded.

## What it does

- **Every voice line in the game.** Hey! Studio reads them from your own game file: 895 cutscene lines, 658 call-outs
  and 45 in-game messages, each with who says it and the words on screen. It also reads 4,463 wordless voice sounds:
  the townsfolk, Kokiri, Gorons and Zoras, and Link's own shouts and grunts.
- **Browse by character or by scene**, in story order, from Kokiri Forest to the ending. Search the words, filter by
  kind, and play any original.
- **Record against the original.** Hear the original, press `R`, and record. Each take is trimmed for you and every
  take is kept. You can cut, silence or keep part of a take, undo, and see straight away if a take is longer than
  the original or clipped. **▶ Play scene** plays a whole cutscene with your lines in it, so you can hear how they flow.
- **Mix.** EQ, compressor, de-esser and reverb, with presets to start from. It includes reverbs measured from the
  game's own lines, and "Game fit", which matches your loudness to the game's. Each character, or each line, can have
  its own mix. A/B the original, your raw take and the mix.
- **Clean up in your own editor.** Export recordings as one long WAV with a marker for each line (for one character,
  or for everyone). Clean it up in iZotope RX, Audition or Reaper, then bring it back, and it's cut back into the lines.
- **Already recorded?** Drop WAV files onto the line list, or one WAV onto a line.
- **Build and install into Longshot** in one click. Each line is fitted to the original's timing and converted to the
  game's own audio formats. Tick **Also save a .zip to share** to get one file other players can unzip into their
  mods folder, without needing Hey! Studio.
- **Several mods side by side** (say, a new Navi and a whole-cast overhaul). Back up a mod as one `.zip` and restore it
  on this PC or another.

## Good to know in this beta

- A line can be longer than the original ("let it run long"), but the game doesn't wait for it: the next line can
  start on top of it.
- Some short voice sounds (many of Link's jumps, for example) can't be longer than the original. The app tells you
  which.
- Windows only for now.
- **Updates:** when it opens, the app asks GitHub whether there's a newer version. If there is, a bar at the top offers
  **Update now**: it downloads the new version, checks it really comes from this project, installs it and reopens.
  Your recordings and mods are kept. Nothing about you or your mods is sent.

## Found a problem? Have an idea?

Please [open an issue](https://github.com/JeanLucsLover/hey-studio/issues/new/choose). The form asks for the version
(top left of the app), what you did and what happened. Please don't attach game files or the game's own voice lines.

## For developers

Hey! Studio is a web app (plain HTML and JavaScript modules in `app/`, no build step) inside a small
[Tauri](https://tauri.app) desktop shell (`src-tauri/`). The shell adds what a browser can't do: real files on disk
(limited to the app's data folder, Longshot's mods folder and what you pick in a dialog), Windows' own Open and Save
dialogs, installing into Longshot, and Opus encoding with its own libopus.

**Build the Windows app** (needs [Rust](https://rustup.rs) and Microsoft's C++ Build Tools):

```
cd src-tauri
cargo build --release
```

The app is `src-tauri/target/release/hey-studio.exe`. The installer is made with Tauri's own tool
(`cargo install tauri-cli --version "^2"`, then `cargo tauri build` in `src-tauri`).

GitHub builds the installer too (`.github/workflows/desktop-app.yml`): a test installer for every push, and a draft
release for every `v*` tag, which must match `version` in `src-tauri/tauri.conf.json`. Updates are signed: the
workflow signs with the `TAURI_SIGNING_PRIVATE_KEY` secret, and the app (`src-tauri/src/update.rs`) only installs
updates signed with that key. Installed copies update from the newest *published* release (not drafts or
pre-releases), through its `latest.json`.

**Run it in a browser** with [Deno](https://deno.com): `deno run -A dev/serve.js`, then open <http://localhost:8137/> in
Chrome or Edge.

**Tests** read your own game files (they aren't shipped): `deno test -A tests/`. `HEY_NUP` sets the `.nup` path (or put `"nup"` in `dev/paths.local.json`, which is never uploaded) and
`HEY_IDX` Longshot's `longshot_romfs.idx` (a cross-check). Then `cargo test --release --lib` in `src-tauri` checks the
Opus encoder.

**Where things are** (in `app/js/`):

| Area | Files |
| --- | --- |
| Reading the game | `nup.js` (.nup files), `formats.js` (zstd, SARC, MSBT), `bwav.js` (game audio), `bars.js` (sound archives), `catalogue.js` (which files are voice lines, who says them), `voice-sounds.js`, `extract.js`, `scenes.js` |
| Recording | `record-ui.js`, `mic.js`, `edit.js` (trimming and cutting), `takes.js` (matching WAVs to lines), `scene-player.js` |
| Mixing | `mix-ui.js`, `plugins.js`, `plugin-views.js`, `eq-view.js`, `spectrum.js`, `mixer.js`, `mixes.js`, `mixdown.js`, `game-reverb.js` |
| Clean-up round trip | `roundtrip.js`, `roundtrip-ui.js` |
| Building | `build.js`, `dsp.js` (DSP-ADPCM encoder), `opus.js` (Opus: the app's libopus, or WebCodecs in a browser) |
| Your mods and files | `projects.js`, `library.js`, `backup.js`, `zip.js`, `native-fs.js` (the desktop app's files and dialogs) |

`app/data/speakers.json` lists who speaks each voiced cutscene line (line ids and names only). `legacy/` holds Navi
Studio, the app this grew from.

## Licence

Copyright (C) 2026 Voice Guy Chris

Hey! Studio is free software: you can redistribute it and/or modify it under the terms of the GNU General Public
License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later
version. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied
warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [`LICENSE`](LICENSE) for the full terms.

In short: anyone may use, share and change Hey! Studio, including for paid voice work, but anyone who passes it on,
changed or not, must pass on the full source code under the same licence. The recordings and mods you make with it are
yours and are not covered by this licence. Code from others is listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

Hey! Studio is a fan-made tool. It is not made by, endorsed by or connected with Nintendo. *The Legend of Zelda* and
*Ocarina of Time* are trademarks of Nintendo. Hey! Studio contains no game data: you need your own copy of the game.
