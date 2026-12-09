# Hey! Studio 0.9.0 beta: getting started

Hey! Studio lets you record your own voice for characters in *The Legend of Zelda: Ocarina of Time* (Switch 2) and
play it in the game through Longshot. You record, mix and build the mod in the app, and it installs straight into
Longshot.

Thanks for testing it. This is a beta, so things may break: please tell me when they do (see the end).

## What you need

- **Windows 10 or 11** (64-bit).
- **Your own copy of the game**, as the `.nup` file you already use with Longshot. Game version **1.1.1** only, English
  voices. Hey! Studio reads its voice lines from that file; no game files come with the app.
- **Longshot**, nightly-920 or newer (older versions don't load mod audio).
- **A microphone.** A USB mic or an audio interface is best. Headphones help too, so the original doesn't get into
  your recording.

## 1. Download and install it

Download **`Hey-Studio-v0.9.0-setup.exe`** from the release page and run it. It installs for you only (no
administrator password needed) and puts **Hey! Studio** in your Start menu.

Windows will probably say **"Windows protected your PC"** first. That's because the beta isn't signed with a paid
certificate. Click **More info**, then **Run anyway**.

When there's a new version, a bar at the top of the app says so. Click **Update now**: it installs the new version and
reopens, and your recordings and mods are kept.

## 2. Set up your game

![The Setup tab](docs/images/setup.png)

On the **Setup** tab, click **Choose .nup file…** and pick your game's `.nup` (the one you use with Longshot).
Then click **Extract voice lines**. It takes about 20 seconds, and you only do it once.

Your work is saved in `%LOCALAPPDATA%\Hey! Studio`. The Setup tab shows the folder, with **Show folder** to open it.

**Mods:** you can work on several mods side by side (say, a new Navi and a whole-cast overhaul). Make, rename and switch
between them at the top of Setup.

## 3. Record

On the **Record** tab:

1. In the top bar, choose your **Mic** and your **Output** (speakers or headphones). The microphone is on while
   you're on the Record tab, and the bar next to it shows your level.
2. Choose a character, or switch to **By scene** to go through a cutscene in order.
3. Pick a line. **Space** plays the original, so you can hear the timing.
4. Press **R** to record, and **R** again to stop. Each take is trimmed automatically, and every take is kept.
5. Listen back with **P**. If the take is too long, either cut it, or choose **Let it run long** under the waveform.

**Keys:**

| Key | Does |
| --- | --- |
| R | record / stop |
| Space | play the original |
| P | play your take |
| M | play it mixed |
| ↑ ↓ | move between lines |
| U | the next line you haven't recorded |
| A | auto-trim |
| Backspace | delete the highlighted part |
| Del | replace the highlighted part with silence |
| T | keep only the highlighted part |
| Ctrl+Z | undo |

To highlight a part of your take, drag on its waveform.

**▶ Play scene** (under a cutscene line's words) plays the whole scene, with your lines among everyone else's. It
helps you judge the flow.

Already recorded somewhere else? You can drop a WAV file onto any line to use it for that line.

## 4. Mix (optional)

The **Mix** tab has an EQ, compressor, de-esser, reverb and "Game fit", which matches your loudness to the game's. Mixes
start from presets. Each character (or line) can have its own mix. You can skip this and use the default.

**Clean up in your own editor** (bottom left of the Mix tab): if you use iZotope RX, Audition, Reaper or similar for noise
removal, first trim your takes on the Record tab, then export a character's recordings (or all characters, in one file or
one file each) as one long WAV with a marker for each line. Clean it up, keeping the length exactly the same, then **Bring back the edited file**: Hey! Studio cuts it
back into the lines.

## 5. Build and play

![The Build mod tab](docs/images/build.png)

On the **Build mod** tab, give your mod a name (and your name as the author). Then click **Build and install into
Longshot**.

Start Longshot. The first time, **switch your mod on** in Longshot's mod list. Then play.

**To share your mod**, tick **Also save a .zip to share** before building. You get one `.zip`: whoever downloads it
unzips it into their Longshot mods folder, and they don't need Hey! Studio.

## Keep your work safe

Setup → **Back up this mod…** saves a whole mod as one `.zip`: recordings, takes, mixes and settings. **Restore a
backup…** brings it back (on this PC or another) as a new mod, without replacing anything.

## Good to know in this beta

- **A line longer than the original** can "run long", but the next line doesn't wait for it, so a lot of extra length
  overlaps.
- **Some short voice sounds** (many of Link's jumps, for example) can't be longer than the original. The app tells you
  which ones.
- **Some cutscene lines show "(no words)"**, because the game has no text for them.
- **Windows only** for now.

## Something went wrong?

Please report it on GitHub: **[Report a problem](https://github.com/JeanLucsLover/hey-studio/issues/new/choose)** (the
same link is at the bottom of the app's Setup tab). You need a free GitHub account. The form asks for:

- the version (top left of the app, e.g. "0.9.0 beta"),
- what you did,
- what happened instead (a screenshot helps).

Please don't attach game files or the game's own voice lines. Your own recordings are fine.

Thank you!
