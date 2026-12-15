# Recording the demo

A 30-second GIF for the README and the landing page. One take, no cuts.

## Setup

- A gateway with Supabase and three accounts logged in (for example `personal`, `acme`, `client`).
- Claude Duet or Claude Code connected to it, a fresh chat, browser zoom at 125% so text is readable.
- A light theme, to match the page's look.

## Script

1. "List my Supabase projects." The result ends with `(supabase account: personal)`.
2. "Now the ones in acme." Same chat, no reconnect; the result ends with `(supabase account: acme)`.
3. "Switch Supabase to client and list the tables of its first project." It switches and answers from `client`.
4. Optional: "Run `delete from orders` in supabase." The write guard asks which account, and nothing runs.

## Recording

- macOS: QuickTime (File > New Screen Recording), select just the chat area. Windows: Xbox Game Bar or ShareX.
- Convert to a GIF under 8 MB, 960 px wide, 12 fps:
  ```bash
  ffmpeg -i demo.mov -vf "fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse" docs/assets/demo.gif
  ```
- Motion in any edits follows the project's rules: fade up 12px with `cubic-bezier(0.22, 1, 0.36, 1)`, no blur, bounce or sideways moves.
- Check the GIF shows no tokens, emails or project secrets before committing it.
