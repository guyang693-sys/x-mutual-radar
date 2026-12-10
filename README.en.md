# X Mutual Radar (互关雷达 for X)

**English** | [简体中文](./README.md)

> A **100% local-first, zero-dependency Chrome / Edge browser extension (Manifest V3)** for X (formerly Twitter). Detect accounts that **used to follow you back and later unfollowed**, precisely classify **real unfollowers**, **restricted/cleared accounts**, **suspended / deactivated / blocked / disconnected** missing mutuals, and **username renames** (`@old → @new`), and manage cleanups safely with built-in rate-limit protection, whitelisting, multi-dimensional filters, and JSON baseline backups.

> [!WARNING]
> **Unofficial tool — use responsibly.** Aggressive bulk unfollowing violates X's rules on *follow churn* and can trigger temporary locks or rate limits. Always keep safe random delays and daily caps enabled.

---

## Key Enhancements

- **Baseline Diff & Rename Tracking**: Builds a local mutual-follow baseline with profile snapshots (`@handle`, display name, avatar) and automatically catches username changes (`@old → @new`) without extra requests.
- **Real vs. Anomaly vs. Missing Attribution**: Separates **Real Unfollowers** from **Restricted/Zero-Following** accounts, and probes missing mutuals by numeric ID (`UserByRestId`) to distinguish **Suspended**, **Deactivated**, **Blocked You**, and **Disconnected**.
- **Anti-Rate-Limit Safety Center** (in-panel settings, no code edits required):
  - Configurable randomized delay (`5–12s` by default)
  - Daily unfollow quota tracker & hard stop (`50/day` by default)
  - Quick safe batch selection (`Select Top 20` / `Top 50`) instead of risky select-all
  - Automatic circuit breaker on HTTP `429` or consecutive errors
- **Multi-Dimensional Filtering & Sorting**: Filter by Verified status, follower buckets (`<1k`, `1k–10k`, `10k–100k`, `>100k`), and bot/inactive signals (`0 tweets`, `no bio`, `default avatar`, `protected`, `high following/follower ratio`).
- **Manageable Whitelist & Action Log**: Protect accounts permanently (with one-click restore) and review the latest 300 unfollow records with quick profile links.
- **CSV Export & JSON Backup/Merge**: Export filtered lists to UTF-8 CSV or back up your mutual baseline and whitelist to JSON for cross-device migration.
- **Adaptive X Themes & Hover Cards**: Matches X Light, Dim, and Lights Out themes, with hover profile cards showing bio, tweet count, and mutual followers.

---

## Installation (Chrome / Edge / Brave)

1. Download or clone this repository.
2. Open `chrome://extensions/` (or `edge://extensions/`).
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the `extension` folder inside this repository.
5. Pin **X Mutual Radar** to your browser toolbar.

Helper scripts are also available in `scripts/` (`install-windows.bat`, `install-mac.command`, `install-linux.sh`).

---

## Architecture & Unit Tests

- `extension/lib/engine.js`: Pure-function core logic (baseline reconciliation, account flagging, filters, daily quota, CSV/JSON serialization).
- `extension/page-bridge.js`: MAIN-world read-only network observer, GraphQL `queryId` discovery, fast paginated scanner with scroll fallback, and unfollow actions.
- `extension/content.js` & `extension/content.css`: Floating radar dock, side panel UI, hover cards, and safety-throttled batch runner.
- `extension/background.js`: Toolbar toggle and background-tab unfollow fallback.

Run unit tests (Node.js >= 18):

```bash
node --test tests/engine.test.js
```

---

## Privacy

All scanning, comparison, and storage happen strictly inside your browser (`chrome.storage.local`). Zero external servers or analytics. See [PRIVACY.md](./PRIVACY.md).

## Acknowledgements & License

- Inspired by [lonly2010/x-mutual-checker](https://github.com/lonly2010/x-mutual-checker) and open-source X follow management tools in the community.
- Released under the [MIT License](./LICENSE).
