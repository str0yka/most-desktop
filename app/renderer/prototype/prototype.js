const demoServers = [
  { id: "nl", country: "Netherlands", city: "Amsterdam", code: "NL" },
  { id: "de", country: "Germany", city: "Frankfurt", code: "DE" },
  { id: "fi", country: "Finland", city: "Helsinki", code: "FI" },
  { id: "se", country: "Sweden", city: "Stockholm", code: "SE" },
  { id: "de-berlin", country: "Germany", city: "Berlin", code: "DE" },
  { id: "nl-rotterdam", country: "Netherlands", city: "Rotterdam", code: "NL" },
  { id: "fi-tampere", country: "Finland", city: "Tampere", code: "FI" },
  { id: "se-gothenburg", country: "Sweden", city: "Gothenburg", code: "SE" },
];

const icons = {
  power: '<path d="M12 2v10m5.65-7.65a8 8 0 1 1-11.3 0"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
};

const statusText = {
  off: "Disconnected",
  connecting: "Connecting…",
  on: "Connected",
  disconnecting: "Disconnecting…",
};

const powerText = {
  off: "Connect VPN",
  connecting: "Cancel connection",
  on: "Disconnect VPN",
  disconnecting: "Disconnecting…",
};

const ui = {
  icon(name) {
    return `<svg aria-hidden="true" focusable="false" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
  },
  flag(server) {
    return `<img class="server-flag" src="flags/${server.code.toLowerCase()}.svg" alt="">`;
  },
  status(state) {
    return statusText[state.status];
  },
  powerLabel(state) {
    return powerText[state.status];
  },
  elapsed(connectedAt) {
    const seconds = Math.max(0, Math.floor((Date.now() - connectedAt) / 1000));
    const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    return parts.map((part) => String(part).padStart(2, "0")).join(":");
  },
};

document.addEventListener("DOMContentLoaded", () => {
  const app = document.querySelector("#app");
  const stage = app.parentElement;
  const scenarioSelect = document.querySelector("#scenario");
  const widthInput = document.querySelector("#preview-width");
  const preferences = ["layout", "accent"].map((key) => ({
    key,
    select: document.querySelector(`#preview-${key}`),
  }));
  const inlinePanel = document.querySelector("#inline-import-template").content.firstElementChild.cloneNode(true);
  const form = inlinePanel.querySelector("#import-form");
  const importTitle = form.querySelector("#import-title");
  const subscription = form.querySelector("#subscription");
  const importError = form.querySelector("#subscription-error");
  const url = new URL(location.href);
  const requestedScenario = url.searchParams.get("scenario");
  for (const obsolete of ["variant", "signal", "import", "theme", "motion", "buttons"]) url.searchParams.delete(obsolete);
  let transition;
  const state = {
    status: "off",
    connectedAt: null,
    selected: demoServers[0],
    hasSubscription: true,
    importOpen: false,
  };

  function renderScreen() {
    const servers = state.hasSubscription ? demoServers : [];
    const layout = document.body.dataset.layout;
    const template = document.createElement("template");
    template.innerHTML = renderTunnelPrototype({ ...state, servers, layout }, ui);
    const connection = app.querySelector(".next-connection");
    const footer = app.querySelector(":scope > .next-footer");

    if (connection && Boolean(footer) === (layout === "glass")) {
      for (const selector of [".next-top", ".next-bottom"]) {
        app.querySelector(selector).replaceWith(template.content.querySelector(selector));
      }
    } else {
      if (connection) template.content.querySelector(".next-connection").replaceWith(connection);
      app.replaceChildren(template.content);
    }

    const power = app.querySelector(".next-power");
    const label = ui.powerLabel(state);
    power.disabled = !state.selected || state.status === "disconnecting";
    power.setAttribute("aria-label", label);
    power.title = label;
    const announcement = app.querySelector(".next-status-announcement");
    const status = ui.status(state);
    if (announcement.textContent !== status) announcement.textContent = status;
    if (state.connectedAt !== null) {
      power.querySelector("[data-elapsed]").textContent = ui.elapsed(state.connectedAt);
    }
  }

  function render(focusSelector) {
    const active = document.activeElement;
    const scrollAreaSelector = ".next-server-scroll";
    const previousScrollArea = app.querySelector(scrollAreaSelector);
    const scrollTop = previousScrollArea?.scrollTop ?? 0;
    if (!focusSelector && app.contains(active) && active.dataset.action) {
      focusSelector = `[data-action="${active.dataset.action}"]`;
      if (active.dataset.server) {
        focusSelector += `[data-server="${active.dataset.server}"]`;
      }
    }
    if (!focusSelector && active?.matches(".next-author-link")) focusSelector = ".next-author-link";

    app.dataset.status = state.status;
    renderScreen();

    const inlineSlot = app.querySelector("[data-import-slot]");
    inlinePanel.dataset.placement = inlineSlot.dataset.importSlot;
    inlineSlot.append(inlinePanel);
    syncInlineImport();

    const currentScrollArea = app.querySelector(scrollAreaSelector);
    if (currentScrollArea && previousScrollArea) {
      currentScrollArea.scrollTop = scrollTop;
      if (active === previousScrollArea) currentScrollArea.focus({ preventScroll: true });
    }

    if (focusSelector) {
      app.querySelector(focusSelector)?.focus({ preventScroll: true });
    }
  }

  function updateUrl() {
    for (const { key, select } of preferences) url.searchParams.set(key, select.value);
    if (widthInput.value === widthInput.defaultValue) {
      url.searchParams.delete("width");
    } else {
      url.searchParams.set("width", widthInput.value);
    }
    if (scenarioSelect.value === "ready") {
      url.searchParams.delete("scenario");
    } else {
      url.searchParams.set("scenario", scenarioSelect.value);
    }
    history.replaceState(null, "", url);
  }

  function resizePreview() {
    stage.style.setProperty("--preview-width", `${widthInput.value}px`);
  }

  function setStatus(status) {
    state.status = status;
    state.connectedAt = status === "on" ? Date.now() : null;
  }

  function selectScenario(scenario) {
    clearTimeout(transition);
    if (state.importOpen) setInlineImport(false);
    state.hasSubscription = scenario !== "empty";
    state.selected = state.hasSubscription ? demoServers[0] : null;
    setStatus(scenario === "on" ? "on" : "off");
    scenarioSelect.value = scenario;
  }

  function togglePower() {
    if (!state.selected || state.status === "disconnecting") return;
    if (state.importOpen) setInlineImport(false);
    clearTimeout(transition);

    if (state.status === "connecting") {
      setStatus("off");
    } else {
      const turningOn = state.status === "off";
      setStatus(turningOn ? "connecting" : "disconnecting");
      transition = setTimeout(() => {
        setStatus(turningOn ? "on" : "off");
        const power = document.activeElement === app ? '[data-action="power"]' : undefined;
        if (document.activeElement === app) app.removeAttribute("tabindex");
        render(power);
      }, turningOn ? 750 : 400);
    }

    const powerHadFocus = document.activeElement?.dataset.action === "power";
    render();
    if (state.status === "disconnecting" && powerHadFocus) {
      app.tabIndex = -1;
      app.focus({ preventScroll: true });
    }
  }

  function clearImportError() {
    importError.hidden = true;
    importError.textContent = "";
    subscription.removeAttribute("aria-invalid");
  }

  function syncInlineImport() {
    const trigger = app.querySelector('button[aria-controls="inline-import"]');
    const formTitle = state.hasSubscription ? "Replace subscription" : "Add subscription";
    inlinePanel.dataset.open = String(state.importOpen);
    inlinePanel.dataset.hasSubscription = String(state.hasSubscription);
    inlinePanel.inert = !state.importOpen;
    trigger?.setAttribute("aria-expanded", String(state.importOpen));
    if (trigger) {
      const label = state.importOpen ? "Close subscription form" : formTitle;
      trigger.setAttribute("aria-label", label);
      trigger.title = label;
      const visibleLabel = trigger.querySelector(".next-subscription-label");
      if (visibleLabel) visibleLabel.textContent = state.importOpen ? "Close form" : formTitle;
    }
    importTitle.textContent = formTitle;
    return trigger;
  }

  function setInlineImport(open, moveFocus = false) {
    state.importOpen = open;
    if (!open) {
      form.reset();
      clearImportError();
    }
    const trigger = syncInlineImport();
    if (moveFocus) (open ? subscription : trigger)?.focus({ preventScroll: true });
  }

  app.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button || button.disabled) return;

    switch (button.dataset.action) {
      case "power":
        togglePower();
        break;
      case "import":
        if (state.status === "off") setInlineImport(!state.importOpen, true);
        break;
      case "select": {
        if (state.status !== "off" || !state.hasSubscription) return;
        const server = demoServers.find(({ id }) => id === button.dataset.server);
        if (!server) return;
        state.selected = server;
        render();
        break;
      }
    }
  });

  function isSubscriptionLink(value) {
    try {
      const link = new URL(value);
      return link.protocol === "https:" && Boolean(link.hostname);
    } catch {
      return false;
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!isSubscriptionLink(subscription.value.trim())) {
      importError.textContent = "Enter a URL that starts with https://.";
      importError.hidden = false;
      subscription.setAttribute("aria-invalid", "true");
      subscription.focus();
      return;
    }

    form.reset();
    selectScenario("ready");
    updateUrl();
    render('[data-action="power"]');
  });

  subscription.addEventListener("input", clearImportError);
  form.querySelector("#close-import").addEventListener("click", () => setInlineImport(false, true));

  scenarioSelect.addEventListener("change", () => {
    selectScenario(scenarioSelect.value);
    updateUrl();
    render();
  });

  widthInput.value = Number(url.searchParams.get("width")) || widthInput.defaultValue;
  widthInput.addEventListener("input", resizePreview);
  widthInput.addEventListener("change", updateUrl);
  resizePreview();

  for (const { key, select } of preferences) {
    const value = url.searchParams.get(key);
    if ([...select.options].some((option) => option.value === value)) select.value = value;
    document.body.dataset[key] = select.value;
    select.addEventListener("change", () => {
      document.body.dataset[key] = select.value;
      updateUrl();
      if (key === "layout") render();
    });
  }

  setInterval(() => {
    const timer = app.querySelector("[data-elapsed]");
    if (timer && state.connectedAt !== null) timer.textContent = ui.elapsed(state.connectedAt);
  }, 1000);

  document.addEventListener("keydown", (event) => {
    if (state.importOpen && event.key === "Escape") {
      event.preventDefault();
      setInlineImport(false, true);
    }
  });

  selectScenario(["ready", "empty", "on"].includes(requestedScenario) ? requestedScenario : "ready");
  updateUrl();
  render();
});
