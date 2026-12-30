# Chroma â€” Spicetify Theme

A clean, airy, native-feeling **Spicetify** theme for Spotify Desktop (Windows) with dynamic cover-synced translucent surfaces.

![Chroma Main UI](assets/preview-main.jpg)

## Features
- **Native Layout Preserved:** Keeps Spotify's standard desktop ergonomics intact with refined translucency, iOS-inspired radii, and subtle hairlines.
- **Dynamic Track-Synced Background:** Two toggleable background modes (topbar button, profile menu, or Settings):
  - **Blurred Cover:** Multi-layer counter-rotating blurred cover-art shader.
  - **Ambient Gradient:** Liquid mesh gradient derived from `Spicetify.colorExtractor` + anti-muddy `<canvas>` fallback and pearl-white luminance detection.
- **Built-in Settings Section (`/preferences`):** Customize background mode, animation speed, color intensity, panel opacity, Canvas blending, podcast/audiobook hiding, dynamic accents, and Full Optimization Mode in real time.
- **Full Optimization Mode & Windows Micro-Watcher:** Zeroes out GPU blur, `backdrop-filter`, and animations manually, automatically when unfocused/minimized, or when playing fullscreen games / heavy apps via the optional lightweight PowerShell watcher (`watcher/`).

![Chroma Settings](assets/preview-settings.jpg)

## Installation

1. Clone this repository into your Spicetify `Themes` folder:
   ```powershell
   git clone https://github.com/MasterEC27/Chroma.git "$env:APPDATA\spicetify\Themes\Chroma"
   ```
2. Apply the theme via Spicetify CLI:
   ```powershell
   spicetify config current_theme Chroma color_scheme ChromaDark inject_css 1 inject_theme_js 1 replace_colors 1
   spicetify apply
   ```
3. *(Optional)* Enable the Windows Micro-Watcher for automatic gaming/heavy-app optimization by running `watcher/start-watcher-silent.vbs`.
