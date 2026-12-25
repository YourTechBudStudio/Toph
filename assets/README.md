# Assets

The Toph logo, icon, wordmark, and related brand assets are not licensed under
the repository's Apache-2.0 code license. See `../TRADEMARKS.md` for brand usage
rules.

`logo.png` is the source for the packaged app icons. Generated outputs live in
`app-icons/` and are used by Electron Builder for macOS, Windows, and Linux.
For macOS packaging, `app-icons/icon.icon` is an Apple Icon Composer bundle
built from `waveform-transparent.png` on the deep indigo `#1a1d32` tile;
Electron Builder compiles it via `actool` (requires Xcode 26 or later) into
`Assets.car` for the native macOS 26+ Liquid Glass icon. Because `actool` emits
a reduced `.icns` (up to 256px), `apps/desktop/build/after-pack.cjs` copies our
full 10-representation `app-icons/icon.icns` (16px through 1024px) into
`Contents/Resources/icon.icns` before signing as the fallback for macOS 13–15.
The generated `icon-mac.png` centers the logo inside an `832x832` artwork safe
area on a `1024x1024` canvas for the unpackaged dev-mode Dock icon.

`waveform-transparent.png` is the waveform glyph on its own. It is the source for the Android icons in `app-icons/android/`, which the mobile app's `app.json` uses: `adaptive-background.png` matches the logo tile's deep indigo background, `adaptive-foreground.png` keeps the waveform inside the adaptive icon safe zone, `adaptive-monochrome.png` is the themed-icon mask, and `splash.png` is the trimmed waveform for the splash screen.

Regenerate the app icons when `logo.png` or `waveform-transparent.png` changes:

```sh
pnpm run icons:app
```

`tray-icon.svg` is the source for the monochrome system tray icons.

The tray PNGs are generated variants used by Electron:

- `tray-iconTemplate.png` and `tray-iconTemplate@2x.png`: black template images for macOS.
- `tray-icon-light.png` and `tray-icon-light@2x.png`: black icons for light tray backgrounds on Windows and Linux.
- `tray-icon-dark.png` and `tray-icon-dark@2x.png`: white icons for dark tray backgrounds on Windows and Linux.

Regenerate the PNGs from `tray-icon.svg` when the source SVG changes:

```sh
pnpm run icons:tray
```

Keep the 1x files at `18x18` and the `@2x` files at `36x36`.

`logo-concept.png` and `tray-icon-box.svg` are design references and are not currently loaded by the app.
