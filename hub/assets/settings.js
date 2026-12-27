// Settings, made quicker where a browser runs scripts: a save bar that counts what changed, fields that show only when
// their choice is made, Restore, this browser's time zone, the name a new setup would get, and Show advanced settings
// kept in this browser. Every form works without
// it: the server draws every field, and each part's own Save posts it.
(() => {
  const root = document.documentElement;
  root.classList.add("js");
  const shell = document.querySelector(".set-shell, [data-page]");
  // A press answers at its own address; the page it drew is the tab's, so a reload or a shared link opens that tab.
  const url = shell && shell.getAttribute("data-url");
  if (url && location.pathname !== url) history.replaceState(null, "", url + location.hash);

  const valueOf = (form, name) => {
    const els = [...form.querySelectorAll(`[name="${CSS.escape(name)}"]`)];
    for (const el of els) {
      if (el.type === "radio" || el.type === "checkbox") { if (el.checked) return el.value; continue; }
      if (el.type === "hidden" && els.some((x) => x.type === "checkbox")) return el.value;
      if (el.type !== "hidden") return el.value;
    }
    return "";
  };
  const shown = (form) => {
    for (const el of form.querySelectorAll("[data-when]")) {
      const [name, value] = el.getAttribute("data-when").split("=");
      // A choice made on another tab is not on this page; what depends on it stays shown.
      el.hidden = form.querySelector(`[name="${CSS.escape(name)}"]`) !== null && !value.split("|").includes(valueOf(form, name));
    }
  };
  // What a form holds, one entry per name, so a count of changes counts settings, not inputs.
  const state = (form) => {
    const seen = {};
    for (const el of form.elements) {
      if (!el.name || el.type === "submit" || el.type === "button") continue;
      if ((el.type === "radio" || el.type === "checkbox") && !el.checked) continue;
      (seen[el.name] ??= []).push(el.value);
    }
    return seen;
  };
  const changes = (form, was) => {
    const now = state(form);
    const names = new Set([...Object.keys(was), ...Object.keys(now)]);
    let n = 0;
    for (const k of names) if ((was[k] || []).join("\n") !== (now[k] || []).join("\n")) n++;
    return n;
  };
  // The word beside a number is singular beside 1.
  document.addEventListener("input", (e) => {
    const unit = e.target.closest(".with-unit")?.querySelector("[data-one]");
    if (unit) unit.textContent = unit.getAttribute(e.target.value === "1" ? "data-one" : "data-many");
  });
  const forms = [...document.querySelectorAll("form[data-bar], form[data-group]")];
  const first = new Map(forms.map((f) => [f, state(f)]));
  let leaving = false;
  const update = (form) => {
    shown(form);
    const n = changes(form, first.get(form));
    // What a refused save typed is not saved, though nothing on this page changed yet.
    form.classList.toggle("dirty", n > 0 || form.hasAttribute("data-unsaved"));
    const count = form.querySelector("[data-count]");
    if (count) count.textContent = n === 1 ? count.getAttribute("data-one") : count.getAttribute("data-many").replace("{n}", String(n));
  };
  for (const form of forms) {
    form.addEventListener("input", () => update(form));
    form.addEventListener("change", () => update(form));
    form.addEventListener("submit", () => { leaving = true; });
    form.addEventListener("reset", () => setTimeout(() => update(form)));
    update(form);
  }
  for (const form of document.querySelectorAll("form:not([data-bar]):not([data-group])")) {
    if (form.querySelector("[data-when]")) { form.addEventListener("change", () => shown(form)); shown(form); }
    form.addEventListener("submit", () => { leaving = true; });
  }
  addEventListener("beforeunload", (e) => {
    if (!leaving && forms.some((f) => f.classList.contains("dirty"))) e.preventDefault();
  });

  // Show advanced settings is this browser's own choice, kept for every page; a page that ticked it for a refused or
  // kept value of an advanced row keeps it ticked, so that row is seen.
  const advanced = document.querySelector("[data-advanced]");
  if (advanced) {
    if (!advanced.checked) advanced.checked = localStorage.getItem("hubSettings.advanced") === "on";
    advanced.addEventListener("change", () => localStorage.setItem("hubSettings.advanced", advanced.checked ? "on" : "off"));
  }

  document.addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    const form = t.form || t.closest("form");
    if (t.hasAttribute("data-discard") && form) { form.reset(); return; }
    if (t.hasAttribute("data-restore") && form) {
      const field = form.querySelector(`[name="${CSS.escape(t.getAttribute("data-for"))}"]`);
      if (field) { field.value = t.getAttribute("data-restore"); update(form); }
      return;
    }
    if (t.hasAttribute("data-zone") && form) {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const select = form.querySelector('[name="timeZone"]');
      if (select && [...select.options].some((o) => o.value === zone)) { select.value = zone; update(form); }
    }
  });

  // A sign-in on its way: the page is read again every two seconds and drawn anew once the machine moved it on.
  const watched = [...document.querySelectorAll("[data-watch]")].map((el) => el.getAttribute("data-watch"));
  if (watched.length) {
    const look = setInterval(async () => {
      try {
        const r = await fetch(url, { headers: { accept: "text/html" } });
        if (!r.ok) return;
        const now = await r.text();
        if (watched.every((w) => now.includes(`data-watch="${w}"`))) return;
        clearInterval(look);
        leaving = true;
        location.replace(url);
      } catch { /* The Board is out of reach for a moment; the next look asks again. */ }
    }, 2000);
  }

  // Another model offers its own efforts and has its own price, which its option carries.
  for (const select of document.querySelectorAll('select[name="model"]')) {
    const effort = select.form.querySelector('select[name="effort"]');
    const price = select.form.querySelector("[data-price-now]");
    select.addEventListener("change", () => {
      const picked = select.selectedOptions[0];
      const takes = (picked.getAttribute("data-efforts") || "").split(" ").filter(Boolean);
      if (effort && takes.length) {
        const was = effort.value;
        effort.replaceChildren(...takes.map((e) => new Option(e === "default" ? effort.getAttribute("data-default") : e, e)));
        effort.value = takes.includes(was) ? was : takes.includes("medium") ? "medium" : takes[0];
      }
      if (price && picked.hasAttribute("data-price")) price.textContent = picked.getAttribute("data-price");
      if (forms.includes(select.form)) update(select.form);
    });
  }

  // The name a preset gets while Name is empty, as the choices made so far give it.
  for (const name of document.querySelectorAll("input[data-name]")) {
    const form = name.form;
    const fill = () => {
      const model = form.querySelector('select[name="model"]');
      const other = form.querySelector('input[name="model-other"]');
      const picked = model && model.value ? model.selectedOptions[0].getAttribute("data-words") || model.value : (other && other.value.trim()) || "";
      const provider = form.querySelector('select[name="provider"]');
      const words = provider ? provider.selectedOptions[0].textContent : "";
      if (picked) name.placeholder = name.getAttribute("data-name").replace("{model}", picked).replace("{provider}", words);
    };
    form.addEventListener("input", fill);
    form.addEventListener("change", fill);
  }
})();
