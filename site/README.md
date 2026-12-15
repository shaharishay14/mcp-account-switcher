# Landing page

A static page (`index.html`, `style.css`, `motion.js`), no build step and no framework.

Preview it on your computer:

```bash
python3 -m http.server -d site 8080   # then open http://127.0.0.1:8080
```

It isn't published anywhere yet. When the repository is public, either of these is free and needs no domain:

- **GitHub Pages:** Pages can serve only the repo root or `/docs` from a branch, so use a small Pages workflow that uploads `site/`, or rename this folder to `docs`.
- **Vercel:** import the repository and set the root directory to `site` (framework: Other).

Motion follows the project's rules: fade up 12px (8px on phones) with `cubic-bezier(0.22, 1, 0.36, 1)`, hero 0.8s on load, each later section 1s with a 0.1s delay once 15% of it is visible, the three step cards 0.1s apart (not on phones), the orbit and table pictures scale from 0.98, the logo rings turn once every 70s and 110s (with a pause button), buttons 1.01 on hover and 0.99 on press, and nothing moves under `prefers-reduced-motion` (the rings stand still and the pause button hides). Without JavaScript everything is simply visible.

The logos are inline SVG paths from Simple Icons (CC0); the brands are trademarks of their owners and only name each tool.
