# 🛡️ Bunk Budget Battle

**Your attendance, turned into a survival game.**

Bunk Budget Battle transforms the everyday college attendance requirement (default 75%) into an interactive survival dashboard. Track how many classes you can safely skip ("bunk budget"), how many consecutive classes you need to recover, and simulate future bunks before making risky decisions.

## How to Run

No build step, server, or dependencies required:

1. Download or clone the folder containing `index.html`, `style.css`, and `script.js`.
2. Double-click `index.html` (or open it directly in any modern web browser via `File > Open File...`).
3. Create an account with a username and password (or log into an existing one) to open your personal survival board.

## Features

- **Per-User Accounts**: Sign up and log in with a username and password; each user's subjects, required %, and sort preference are saved separately in `localStorage`.
- **Custom Target %**: Adjust the required attendance percentage (`50%` to `100%`) and watch every card recalculate instantly.
- **7 Survival Tiers**: From `👑 LEGEND` down to `💀 FLATLINED`, with color-coded health bars, target marker lines, and playful status messages.
- **Quick Actions & Inline Editing**: Log `+ Attended` or `+ Bunked` in one click with smooth bar transitions and card flashes, or edit/delete any subject.
- **"What If" Simulator**: Preview the impact of bunking `x` upcoming classes right inside each card.
- **Shareable Survival Report**: Generate a summary modal and copy your survival score as text.
- **Automatic Persistence**: Saves subjects, required percentage, and sort order in `localStorage`.
