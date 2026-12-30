# Quiet Focus for Brave

Quiet Focus is a local browser extension for hiding distracting page sections, pausing before you visit a site, setting daily time limits, and blocking sites. It runs in desktop Brave on Windows and Linux with no build step.

## Install

1. Download the ZIP from **Releases**. You can also use **Code → Download ZIP** to get the latest repository snapshot.
2. Extract the ZIP somewhere you plan to keep it. Open the extracted folder and check that it contains `manifest.json`.
3. In Brave, open `brave://extensions`, turn on **Developer mode**, and select **Load unpacked**. Choose the folder that contains `manifest.json`.
4. Pin Quiet Focus from Brave’s Extensions menu for toolbar access.

## Use Quiet Focus

- Open the toolbar popup on a site to block it, set a wait before opening it, or set a daily allowance.
- Time-limited websites and active Focus sessions display a floating countdown badge that can be clicked to move corners.
- Entry pauses require staying on the pause tab with Brave open; switching tabs or minimizing restarts the wait timer.
- Media focus automatically pauses video and audio when you switch away from a tab or minimize Brave (configurable under **Settings → Preferences**).
- Use **Settings → Visibility** to hide sections such as YouTube Shorts, Facebook Reels, comments, and end-of-video recommendations.
- Use **Settings → Site rules** for schedules and page-specific exceptions.

Quiet Focus stores settings and activity in the Brave profile. Visibility rules work locally. An optional HTTPS source can provide updated selectors.

## Update an existing installation

Download the latest release and copy its files into the same folder you loaded in Brave. Click **Reload** on the existing Quiet Focus card at `brave://extensions` and refresh affected tabs. Brave keeps your saved settings when you update that installation in place.

Changes to `visibility-rules.json` apply to open tabs after Quiet Focus’s next local rules check, which runs about every five minutes while page-hiding is enabled.

## AI Contributors

This project was developed with assistance from [ChatGPT](https://chatgpt.com/) and [Codex](https://github.com/codex).
