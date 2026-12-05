# REIGN · ASCII design studio

```
                     .-"""""-.
                  .-'          '-.
                .'      ____      '.
               /     .-'    '-.     \
              ;     /   .--.   \     ;
              |    ;   /    \   ;    |
         ____ |    |  | (o)(o)|  |    | ____
       .'    ``;   ;   \  /\  /   ;  ;'    ``.
      /  .-'`.  \   \   `--'`   /   /  /`-.  \
     ;  /     \  '.  '.______.'  .'  /     \  ;
     | |  REIGN |   '._        _.'   | I G N | |
      \ \       /      `'----'`      \       / /
       '.`-.__.-'._                 _.'-.__.-'.'
                 `"'-----------'"'`
        never give up / the world belongs to you
```

**A WebGPU-first ASCII design studio**: glyph posters, dithered halftones and
client-side generators, themed as one system (`THEMES` × `CHARSETS`).
Zero dependencies, zero build step, zero uploads.

> Visual direction (checked into `assets/`):
> `ref-clouds.png` · `ref-bridge.png`: coarse dithered halftone photography
> `ref-whale-poster.png` · `ref-whale-pixels.png`: glowing glyph posters on deep sea

---

## Quick start

```bash
# any static server works (ES modules need http, not file://)
python3 -m http.server 8080 --directory ascii
# or: npx serve ascii
```

Open `/` for the studio, `/tools/` for the generators.

---

## What's inside

```
ascii/
├── index.html          ← studio: WebGPU hero + system + tools + references
├── css/theme.css       ← design tokens (deep-sea × Catppuccin accents)
├── js/
│   ├── core.js         ← CHARSETS · THEMES · BT.709 luminance · dithers
│   │                     (Bayer8/Atkinson/Floyd–Steinberg) · glyph atlas ·
│   │                     image→grid · ANSI/PNG export
│   ├── gpu.js          ← WebGPU renderer: one pass, analytic bloom,
│   │                     halftone mode, grain, scanlines, mouse falloff
│   ├── canvas2d.js     ← fallback renderer (same math, blurred-layer bloom)
│   └── app.js          ← hero scenes, dock controls, showcases
├── tools/
│   ├── index.html      ← tools hub
│   ├── generator.html  ← image → ASCII (txt / ANSI / PNG)
│   ├── pfp.html        ← circular avatar maker (512px PNG)
│   ├── banner.html     ← type poster generator
│   └── tools.js        ← shared pipeline
└── assets/             ← the four reference images (also shader sources)
```

### The math (one core, three renderers)

1. **Luminance**: sRGB → linear → BT.709 (`.2126 R + .7152 G + .0722 B`) → back
   to sRGB (`ascii-shader-tsx/rendering.md` recipe).
2. **Quantize**: `idx = floor(lum × (charsetLen − .5))` → glyph.
3. **Dither (optional)**: Bayer8×8 (in-shader for halftone), Atkinson,
   Floyd–Steinberg on the CPU path.
4. **Bloom**: GPU:5×5 cell luminance kernel, additive glow color.
   Canvas2D: blurred fg-layer re-tinted to `theme.glow`, composited `lighter`.
5. **Grade**: vignette · film grain · CRT scanlines · per-cell shimmer.

### Themes (a theme of its own)

| theme | bg | use |
|---|---|---|
| `poster` | `#050a16` | whale poster scenes (ref img3/4) |
| `halftone` | `#000000` | coarse dither photography (ref img1/2) |
| `deepsea` | `#04060c` | default studio |
| `terminal` / `amber` | green / amber | CRT + scanlines |
| `matrix` | black | rain + katakana-hex charset |
| `paper` / `mono` / `negative` | light / neutral / inverted | print & docs |

Every theme is pure data: shader, fallback and exports read the same tokens
(`js/core.js → THEMES`). Flip `invert`, tune `glowAmt`, `scanlines`, `grain`.

### Performance budget

- one render pass, no post-FX framebuffers (analytic bloom ≈25 texture taps)
- `devicePixelRatio` capped at2, cells ≥6px, rAF paused on `visibilitychange`
- `prefers-reduced-motion` freezes time (static poster, still fully rendered)
- atlas rebuilt only on charset switch; source texture only on scene switch

---

## 🛠 Toolbox: ASCII projects & skills to reuse

### Primary skills (the three this studio is built on)

| project | what it does | install |
|---|---|---|
| [full-stack-skills/ascii-skills](https://github.com/full-stack-skills/ascii-skills) | **13 agent skills**: FIGlet banners, image→ascii, ANSI colorizer, box diagrams, mini charts, MOTD, tables, terminal animations | `npx skills add full-stack-skills/ascii-skills` |
| [neethanwu/ascii-art](https://github.com/neethanwu/ascii-art) | **converter skill**:9 styles · dithers (Floyd/Bayer/Atkinson) ·14 FIGlet fonts ·9 exports (txt/md/html/svg/png/gif/clipboard/interactive/tsx) · spring-physics interactive canvas ·5 animation presets | `npx skills add https://github.com/neethanwu/ascii-art --skill ascii-art` |
| [Codeptor/ascii-shader-tsx](https://github.com/Codeptor/ascii-shader-tsx) | **shader skill**: Glyph engine (BT.709 + sRGB LUT,8 dithers,6 FX: CRT/matrix/noise/beam/glitch,30+ charsets) + simplex/fBm/procedural fields + bloom/chromatic aberration/grain → single-file React/TSX | `claude install-skill https://github.com/Codeptor/ascii-shader-tsx` |

### Best generators found on GitHub (searched, ranked)

| ★ | project | use it for |
|---|---|---|
| 8.4k | [vietnh1009/ASCII-generator](https://github.com/vietnh1009/ASCII-generator) | the everything-bagel: image→text, image→image, video→video (Python) |
| 4.3k | [ChrisBuilds/terminaltexteffects](https://github.com/ChrisBuilds/terminaltexteffects) | cinematic **text animations** in the terminal (Python engine) |
| 3.6k | [TheZoraiz/ascii-image-converter](https://github.com/TheZoraiz/ascii-image-converter) | fast cross-platform **CLI** image→ascii (Rust) |
| 1.7k | [IonicaBizau/image-to-ascii](https://github.com/IonicaBizau/image-to-ascii) | Node module/CLI with chained image processing |
| 1.1k | [cslarsen/jp2a](https://github.com/cslarsen/jp2a) | classic C jpg→ascii, libcaca colors, battle-tested |
| 981 | [qeesung/image2ascii](https://github.com/qeesung/image2ascii) | PHP,8 rendering styles, terminal & image output |
| 955 | [hit9/img2txt](https://github.com/hit9/img2txt) | Go, color→ANSI/HTML, fast batch conversion |
| 527 | [oxidecomputer/mitos](https://github.com/oxidecomputer/mitos) | brand-asset ASCII (banners/logos), MIT |
| 394 | [LachlanArthur/Braille-ASCII-Art](https://github.com/LachlanArthur/Braille-ASCII-Art) | **braille density**: best detail-per-pixel for photos |
| 274 | [stong/gradscii-art](https://github.com/stong/gradscii-art) | ML-graded character selection, gorgeous gradients |
| 175 | [JuliaPoo/AsciiArtist](https://github.com/JuliaPoo/AsciiArtist) | edge detection + adaptive char choice, "actually good" |
| n/a | [enabled404/ascii-studio](https://github.com/enabled404/ascii-studio) | browser-native studio, video→ascii,750+ library |
|13 | [SiddDevZ/horizon](https://github.com/SiddDevZ/horizon) | WebGL2 black-hole ASCII raytracer for live-effect ideas |

### Pick-by-task (next time, don't re-search)

- **image → txt/ansi, in a script** → `TheZoraiz/ascii-image-converter` (CLI) or `IonicaBizau/image-to-ascii` (Node)
- **photo → poster quality, braille** → `LachlanArthur/Braille-ASCII-Art`
- **figlet/banner text** → `full-stack-skills/ascii-skills` (`ascii-cli-logo-banner-figletjs`)
- **interactive video/webcam ascii** → `neethanwu/ascii-art` (interactive mode) or `enabled404/ascii-studio`
- **animated web hero / shader look** → `Codeptor/ascii-shader-tsx` (Glyph), or copy the pipeline here (`js/gpu.js`)
- **terminal showpiece / login banner** → `ChrisBuilds/terminaltexteffects`
- **PFP/avatar** → this repo's `tools/pfp.html` (circular + ring + PNG)
- **README banner preview** → `tools/banner.html`, paste the `.txt`

### Techniques borrowed → where they live here

| from | technique | here |
|---|---|---|
| ascii-shader-tsx | BT.709 + sRGB linearization | `core.js luminance()` · `gpu.js bt709()` |
| ascii-shader-tsx | Bayer8/Atkinson/Floyd dithers | `core.js ditherLum()` · in-shader Bayer |
| ascii-shader-tsx | bloom · grain · scanlines · vignette · mouse falloff | `gpu.js` fragment pass |
| ascii-shader-tsx | ResizeObserver/DPR/reduced-motion contract | `gpu.js resize()` · `prefersReducedMotion` |
| neethanwu/ascii-art | style × dither × export matrix | tools exports (txt/ansi/png) |
| ascii-skills | banner + image→ascii skill conventions | `tools/banner.html` · charset ramps |

---

## Roadmap

- [x] WebGPU hero (poster / halftone / bridge / plasma / matrix / text scenes)
- [x] Canvas2D fallback with matching math
- [x] Tools: generator · pfp · banner (txt/ANSI/PNG)
- [ ] SVG export + animated GIF/GIF-like capture of scenes
- [ ] braille mode (2×4 subcells per cell) for photo detail
- [ ] webcam / video source mode (per neethanwu interactive parity)
- [ ] share-links (URL-encoded scene state)

---

*Part of [RavenHub-License-System](../README.md) · crafted with the foxforge
palette (peach `#fab387` · mauve `#cba6f7`) over deep sea.*
