<p align="center">
  <img src="./assets/logo.png" width="96" height="96" alt="Toph logo" />
</p>

<h1 align="center">Toph</h1>

<p align="center"><code>// it just listens</code></p>

A free, open-source voice-to-text dictation app. Think WisprFlow or Granola,
but yours to use, modify, and improve.

## Why the name Toph?

In _Avatar: The Last Airbender_, [Toph](https://avatar.fandom.com/wiki/Toph_Beifong) is the blind earthbender who "sees" the
world through vibrations — every footstep, every heartbeat, every lie. She
doesn't need eyes; she just listens to the ground.

That felt like the right vibe for a dictation app. Toph hears what you say and
gives it shape, while staying invisibly out of the way until you need it.

(Also: short, memorable, not a stretched acronym. We're not sorry.)

## What Toph is built around

A few stubborn principles, in rough order of stubbornness:

1. **Bring your own subscription.** If you're already paying for ChatGPT (or
   whatever AI you've sworn loyalty to), Toph should just use that. No second
   meter running.
2. **Auto-edit like it cares.** Dictation that ships with `um`s, false starts,
   and "wait, actually..." trails is just transcription. Toph cleans up after
   you so the output reads like you meant to say it.
3. **No rant left behind.** Ramble for an hour straight and it should Just
   Work — no silent timeouts, no chunk limits, no "please speak in shorter
   bursts."
4. **Open source, in your hands.** Yours to read, fork, extend, embed. If you
   don't like how something works, the code is right there — go fix it.

## Getting started

Download Toph from the [latest release](https://github.com/YourTechBudStudio/Toph/releases/latest):

| Platform            | Download                       | Notes                                         |
| ------------------- | ------------------------------ | --------------------------------------------- |
| macOS Apple silicon | `Toph-*-mac-arm64.dmg`         | Open the DMG and drag Toph into Applications. |
| macOS Intel         | `Toph-*-mac-x64.dmg`           | Open the DMG and drag Toph into Applications. |
| Windows x64         | `Toph-*-win-x64-setup.exe`     | Run the installer; see the notes below.       |
| Linux x64           | `Toph-*-linux-x86_64.AppImage` | Use the install/update steps below.           |

Toph for macOS requires macOS 13 (Ventura) or later. A Mac on macOS 11 or 12
keeps the last Toph version that supports it and is not offered newer updates.

### Automatic updates

On every platform, Toph checks for updates shortly after launch and every
three hours after that. It downloads available updates in the background and
offers **Restart to update** when one is ready. Toph will not restart while
dictation is active. On Linux, if the running AppImage cannot be replaced
safely, Toph shows manual update steps in the app instead.

### Windows install/update

Download and run `Toph-*-win-x64-setup.exe`. Toph installs for the current
user, so administrator access is not required. The installer is currently
unsigned, which means Microsoft Defender SmartScreen may warn you the first
time you run it. Confirm that you downloaded it from Toph's official GitHub
release, then choose **More info** and **Run anyway**.

Launch Toph from the Start menu or desktop shortcut. It runs in the background
and is available from the system tray. Updates arrive automatically as
described above.

Toph stores its local data in `%USERPROFILE%\.toph`. To remove the app, open
**Settings > Apps > Installed apps**, find Toph, and choose **Uninstall**.

### Linux install/update

Install Toph into a user-owned location so in-app updates can replace the
AppImage without `sudo`. Toph's install script copies the AppImage to
`~/.local/share/toph`, adds Toph to your app launcher with its icon, and links
`toph` into `~/.local/bin`. It also removes the `toph.desktop` entry that older
install steps created. The commands below need `curl` and `wget`:

```bash
TOPH_VERSION="$(curl -fsSIL -o /dev/null -w '%{url_effective}' \
  https://github.com/YourTechBudStudio/Toph/releases/latest | sed 's#.*/v##')"

cd "$(mktemp -d)"
wget -O Toph.AppImage \
  "https://github.com/YourTechBudStudio/Toph/releases/download/v${TOPH_VERSION}/Toph-${TOPH_VERSION}-linux-x86_64.AppImage"
wget -O install-toph-linux.sh \
  "https://github.com/YourTechBudStudio/Toph/releases/download/v${TOPH_VERSION}/install-toph-linux.sh"

sh install-toph-linux.sh Toph.AppImage
```

After that, launch Toph from your app launcher or run `toph` from a terminal.
If Toph cannot safely update this AppImage later, it will show these steps in
the app before sending you back here.

## Updating your rules

Toph ships with three Polish presets — General, Engineer, and Email & Writing —
that get seeded into your local database the first time you open the app. After
that, **they're yours**. Rename them, rewrite them, scribble all over them in
Settings → Polish, and Toph will never silently overwrite your edits.

The flip side: when we improve a built-in preset (smarter heading detection,
better backtick rules, new structural commands), **your existing preset stays
exactly as it was**. We won't push the change down on top of your work.

If you want our latest cut, the source of truth lives in
[`packages/dictation-core/src/polish/rules/`](packages/dictation-core/src/polish/rules/).
Two ways to pull in an update:

- **Copy-paste.** Open the file (e.g., `engineer.ts`), grab the text inside
  the backticks, and paste it into the preset body in Settings → Polish.
- **Nuke and re-seed.** Delete the preset in Settings → Polish and restart the
  app. Toph will re-create it from the latest source. Caveat: this also drops
  any customizations you made to it.

We're still iterating on these prompts. Worth checking back every so often.

## Want to get your hands dirty?

Building from source is straightforward:

```bash
pnpm install
pnpm build
```

The build step takes care of compiling native modules against Electron
automatically. On macOS or Linux, launch the built app with `pnpm start`. On
Windows, use `pnpm --filter @toph/desktop preview`.

To create the Windows installer locally, run:

```powershell
pnpm run dist:win
```

The installer and its update metadata are written to `apps/desktop/dist`.

## Development notes

**Native modules** — The desktop app depends on `better-sqlite3`, which needs
to be compiled against Electron's Node.js runtime. This happens automatically
during `pnpm build`. If you change Electron, Node.js, or native dependency
versions and the app fails with a `NODE_MODULE_VERSION` mismatch, run:

```bash
pnpm --filter @toph/desktop run rebuild:native
```

**Database migrations** — Desktop and mobile share one schema in
`packages/dictation-core/src/db/schema.ts`, but each keeps its own migrations.
After changing the schema, generate a migration for both:

```bash
pnpm --filter @toph/desktop exec drizzle-kit generate
pnpm --filter @toph/mobile db:generate
```

Don't edit files in `apps/desktop/drizzle` or `apps/mobile/drizzle` directly —
those are generated.

## License

Toph source code is licensed under Apache 2.0. See `LICENSE` and `NOTICE` for
details.

The Toph name and logo aren't covered by that license — see `TRADEMARKS.md`
for the short version (it's friendly, we promise).
