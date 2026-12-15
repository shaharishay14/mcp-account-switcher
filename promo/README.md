# Promo video

A 46-second motion promo (1920x1080, 30 fps, no audio) built with [Remotion](https://www.remotion.dev). It uses the same look as the landing page and the accounts page: black and white, bold tight headlines, real tool logos orbiting on two dashed rings, state chips (green Connected, amber Not logged in, red Expired) and account chips. Motion follows the project's rules: `cubic-bezier(0.22, 1, 0.36, 1)`, fade up 12px, media scale 0.98 to 1, 0.1 s between siblings, press scale 0.99, no blur, bounce or sideways moves.

Scenes:

1. The problem: 3 Supabase orgs, 1 connector login.
2. Disconnect, reconnect, repeat: a connector card flipping between Signed out and Connected.
3. "Every account, one connector." with the Install free and View on GitHub buttons.
4. The logo orbit around the gateway card; "Use acme for Supabase" moves the active chip and a beam reaches the Supabase tile.
5. A chat that tags each result with its account and stops an unnamed write.
6. The Connections table: logging in the client account, then renaming acme from its ··· menu.
7. Adding a tool from the logo chips.
8. Features and the 0.7 ms figure.
9. Sign-off with the install command.

```bash
cd promo
npm install
npm run studio   # preview and edit in the browser
npm run render   # writes out/promo.mp4
```

Make the README GIF from the MP4 (kept under GitHub's 10 MB image limit):

```bash
ffmpeg -i out/promo.mp4 -vf "fps=10,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=80[p];[b][p]paletteuse=dither=bayer:bayer_scale=4" ../docs/assets/promo.gif
```

Timing for each scene is the `SCENES` table at the top of `src/Promo.tsx`; the motion helpers and colors are in `src/motion.tsx`. The logos in `src/logos.ts` are the same ones the landing page uses; they are trademarks of their owners and are shown only to name each tool. Example account and project names are neutral (personal, acme, client). Remotion is free for individuals and companies of up to three people; bigger companies need its company license.
