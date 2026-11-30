// A classic script in <head>: it applies the saved theme and panel choices before the first paint, so neither flashes.
(function () {
  // galley was diffview: carry the page's saved choices over to their new keys, once, before anything reads them.
  for (var i = localStorage.length - 1; i >= 0; i--) {
    var key = localStorage.key(i);
    if (key && key.indexOf("diffview.") === 0) {
      var renamed = "galley." + key.slice("diffview.".length);
      if (localStorage.getItem(renamed) === null) localStorage.setItem(renamed, localStorage.getItem(key));
      localStorage.removeItem(key);
    }
  }
  var pref = localStorage.getItem("galley.theme") || "auto";
  var dark = pref === "dark" || (pref === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  // Keep in step with PANELS in sidebar.js.
  if (localStorage.getItem("galley.panel.stack") === "hidden") document.documentElement.classList.add("no-stack");
  if (localStorage.getItem("galley.panel.files") === "hidden") document.documentElement.classList.add("no-files");
})();
