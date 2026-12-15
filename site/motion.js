// Entrances, per the motion rules: the hero fades up on load; every other group fades up once,
// when 15% of it is visible (0 for groups taller than the screen), 1s after a 0.1s delay.
// The three step cards start 0.1s apart, except on phones. Reduced motion shows everything at once,
// and the orbit stands still (CSS) with no pause button.
(function () {
  var groups = Array.prototype.slice.call(document.querySelectorAll(".reveal"));
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce || !("IntersectionObserver" in window)) {
    groups.forEach(function (el) { el.classList.add("in"); });
  } else {
    var phone = window.matchMedia("(max-width: 640px)").matches;
    if (!phone) {
      document.querySelectorAll(".step").forEach(function (el, i) {
        el.style.setProperty("--delay", (0.1 + i * 0.1).toFixed(1) + "s");
      });
    }
    var show = function (el) { el.classList.add("in"); };
    var make = function (threshold) {
      return new IntersectionObserver(function (entries, observer) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) { show(entry.target); observer.unobserve(entry.target); }
        });
      }, { threshold: threshold });
    };
    var normal = make(0.15);
    var tall = make(0);
    groups.forEach(function (el) {
      if (el.hasAttribute("data-hero")) {
        requestAnimationFrame(function () { requestAnimationFrame(function () { show(el); }); });
      } else if (el.getBoundingClientRect().height > window.innerHeight) {
        tall.observe(el);
      } else {
        normal.observe(el);
      }
    });
  }

  // Pause button for the orbit (motion that runs on its own needs a way to stop it).
  var orbit = document.getElementById("orbit");
  var pause = document.querySelector(".pause");
  if (orbit && pause) {
    pause.addEventListener("click", function () {
      var paused = orbit.classList.toggle("paused");
      pause.setAttribute("aria-pressed", String(paused));
      pause.setAttribute("aria-label", paused ? "Play animation" : "Pause animation");
      pause.innerHTML = paused
        ? '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 2l7 4-7 4z" fill="currentColor"/></svg>'
        : '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 2h2v8H3zM7 2h2v8H7z" fill="currentColor"/></svg>';
    });
  }

  // Copy button for the install command.
  document.querySelectorAll("button[data-copy]").forEach(function (button) {
    button.addEventListener("click", function () {
      var source = document.getElementById(button.getAttribute("data-copy"));
      var text = "git clone https://github.com/shaharishay14/mcp-account-switcher && cd mcp-account-switcher && ./scripts/install.sh";
      if (!source || !navigator.clipboard) return;
      navigator.clipboard.writeText(text).then(function () {
        button.textContent = "Copied";
        setTimeout(function () { button.textContent = "Copy"; }, 1500);
      });
    });
  });
})();
