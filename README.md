# LoveByte

A lightweight, zero-build browser NES emulator with predefined hack packs (Game Genie + RAM/ROM patches) and customizable keyboard controls.

## Folder Structure

```text
lovebyte/
├── index.html
├── style.css
├── app.js
├── logo.jpeg          <-- place your LoveByte logo image here
├── README.md
└── cheats/
    ├── index.json
    ├── Bomberman (USA).json
    ├── Mappy (Japan).json
    ├── Super C (USA).json
    ├── Super Mario Bros. (World).json
    └── Tank 1990 (Ch).json
```

## Run Locally

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Open `http://127.0.0.1:8000` in your browser and drag-and-drop any `.nes` ROM onto the screen.

## Default Controls

- **D-Pad:** `W` `A` `S` `D`
- **Start / Select:** `Enter` / `Space`
- **A / B:** `ArrowUp` / `ArrowLeft`
- **Turbo A / Turbo B:** `ArrowDown` / `ArrowRight`

## Deploy to Render

1. Push the folder contents (including `logo.jpeg` and `cheats/`) to a GitHub repository.
2. On Render, select **New -> Static Site** and connect the repository.
3. Leave **Build Command** empty and set **Publish Directory** to `.`.
