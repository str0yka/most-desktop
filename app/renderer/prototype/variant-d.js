function renderTunnelPrototype(state, ui) {
  const { status, servers, selected } = state;
  const canChooseServer = status === "off";
  const hasServers = servers.length > 0;
  const isGlass = state.layout === "glass";

  const subscriptionButton = `
    <button class="next-subscription" type="button" data-action="import"
      aria-controls="inline-import" aria-expanded="false"
      aria-label="${hasServers ? "Replace subscription" : "Add subscription"}"
      ${canChooseServer ? "" : "disabled"}>
      ${ui.icon("plus")}
      ${hasServers ? "" : '<span class="next-subscription-label">Add subscription</span>'}
    </button>`;

  const serversTitle = `
    <h2 id="next-servers-title">Servers</h2>
    ${status === "on" ? "<p>Disconnect to switch servers</p>" : ""}`;

  const serversHeading = `
    <div class="next-servers-heading">
      ${isGlass ? `
        <div class="next-servers-caption">${serversTitle}</div>
        <div class="next-server-actions">
          <button class="next-speedometer" type="button" aria-label="Speed test" disabled>${ui.icon("gauge")}</button>
          ${subscriptionButton}
        </div>` : serversTitle}
    </div>`;

  const serverRows = servers.map((server) => {
    const isSelected = server.id === selected?.id;

    return `
      <li>
        <button class="next-server" type="button" data-action="select" data-server="${server.id}"
          aria-pressed="${isSelected}" ${canChooseServer ? "" : "disabled"}>
          ${ui.flag(server)}
          <span class="next-location">
            <span class="next-country">${server.country}</span>
            <span class="next-city">${server.city}</span>
          </span>
        </button>
      </li>`;
  }).join("");

  const serverList = `<ul class="next-server-list" role="list">${serverRows}</ul>`;
  const footer = `
    <footer class="next-footer">
      <a class="next-author-link" href="https://github.com/stroykov" target="_blank" rel="noopener noreferrer">
        <img class="next-author-mark" src="author-logo.svg" alt="">
        <span>by stroykov</span>
      </a>
      <small class="next-copyright">© 2026</small>
    </footer>`;

  return `
    <div class="next-top">
      <header class="next-header">
        <h1 class="next-brand"><img class="next-wordmark" src="most-logo.svg" alt="Most"></h1>
        ${hasServers && !isGlass ? subscriptionButton : ""}
      </header>
      ${hasServers && !isGlass ? '<div data-import-slot="header"></div>' : ""}
    </div>

    <section class="next-connection" aria-label="VPN connection">
      <canvas class="next-ascii" aria-hidden="true"></canvas>
      <button class="next-power" type="button" data-action="power">
        <span class="next-power-face">
          <span class="next-power-symbol">
            <span class="next-power-glyph next-power-glyph-toggle">${ui.icon("power")}</span>
            <span class="next-power-glyph next-power-glyph-cancel">${ui.icon("close")}</span>
          </span>
          <time class="next-power-time" data-elapsed aria-hidden="true">00:00:00</time>
        </span>
      </button>
      <span class="next-status-announcement" role="status"></span>
    </section>

    <div class="next-bottom">
      ${isGlass ? `
        <div class="next-servers-panel">
          ${serversHeading}
          <div data-import-slot="header"></div>
        </div>` : ""}
      ${hasServers ? `
        <section class="next-servers" aria-labelledby="next-servers-title">
          ${isGlass ? "" : serversHeading}
          <div class="next-server-scroll" role="region" aria-labelledby="next-servers-title" tabindex="0">
            ${serverList}
            ${isGlass ? "" : footer}
          </div>
        </section>` : isGlass ? "" : `
        <div data-import-slot="bottom"></div>
        <div class="next-first-run">
          <div class="next-first-run-content">
            <button class="next-add" type="button" data-action="import" aria-controls="inline-import" aria-expanded="false">
              ${ui.icon("plus")}
              Add subscription
            </button>
          </div>
        </div>
        ${footer}`}
    </div>
    ${isGlass ? footer : ""}
  `;
}
