# VID adder

Simple web app to **merge multiple videos into one** MP4. Everything runs in your browser (FFmpeg.wasm); you do not need FFmpeg installed on your computer.

## Requirements

- [Node.js](https://nodejs.org/) 18+ (includes `npm`)

## How to run

1. Open a terminal in this folder.

2. Install dependencies (first time only):

   ```bash
   npm install
   ```

3. Start the dev server:

   ```bash
   npm run dev
   ```

4. Open the URL shown in the terminal (usually `http://localhost:5173`).

Do **not** open `index.html` directly from the file system — the app needs the Vite dev server.

## Production build (optional)

```bash
npm run build
npm run preview
```

Then open the URL from `preview` (often `http://localhost:4173`).

## Usage tips

- Add two or more videos, set **playback order** (top = first), then **Merge into one video**.
- Reorder with the **⋮⋮** grip (drag) or **↑ / ↓** on each row; the grip can be focused and moved with arrow keys. **Reverse order** flips the entire list in one click.
- Output **resolution** follows the **largest** clip in your list (up to 4K on the long side); it is no longer forced to 720p.
- The first merge downloads FFmpeg (~25 MB) from the CDN; later runs reuse the cache.
- **Include audio** only if every clip has an audio track.
- Many clips (e.g. 20+) are merged in steps; very large files may still hit browser memory limits.
