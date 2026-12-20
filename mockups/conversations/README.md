# Rig conversation layouts

Open [index.html](index.html) directly in a browser. The HTML, CSS and JS files can travel together without the repository, a server or network access. All changes live in memory until reload.

Use the bottom bar to compare the three layouts on the same page. Switch to **Future · busy**, answer **Failure cases**, open **Network trace**, then inspect the branches beside **Refresh lock**. Right-click a conversation for more actions. Herdr, agent replies and watcher activity are simulated.

## Verify and capture

From the repository root with the locked npm dependencies installed, run the offline test with a local Chromium executable.

```sh
CHROMIUM_PATH=/usr/bin/chromium node --test mockups/conversations/demo.test.cjs
```

Omit `CHROMIUM_PATH` to use Playwright's installed Chromium. Set `SCREENSHOT_DIR` to a disposable directory to reproduce the [15 demo screenshots](screenshots/). Fonts and Chromium versions can affect rendering. The test checks for layout overflow at five widths, exercises interactions at three widths and rejects requests outside the isolated copy.
