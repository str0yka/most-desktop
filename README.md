# ![Most logo with the stroykov mark](docs/most-banner.svg)

Most is a VPN client for Windows x64. Import a VLESS subscription from your provider, choose a server, and connect. Most routes IPv4 and IPv6 traffic through an Xray tunnel. It encrypts the saved server list with the Windows Data Protection API.

## Subscription compatibility

Most accepts HTTPS subscriptions containing a list of `vless://` links in plain text or Base64. TLS works with RAW (TCP), WebSocket, gRPC, and XHTTP. REALITY works with RAW (TCP), gRPC, and XHTTP.

If your provider gave you a `happ://crypto…` link, ask for a standard HTTPS subscription URL.

## Install on Windows

Download and run `Most-<version>-win-x64-setup.exe` from the [latest GitHub release](https://github.com/str0yka/most-desktop/releases/latest). Approve the Windows administrator prompt, then choose an installation folder and shortcuts. You can open Most from the last page of setup or run `Most.exe` from the installation folder. Approve the administrator prompt when Most opens.

Close Most before updating and run the new installer. Setup uses your current installation folder and shows your existing shortcut choices.

To remove Most, open **Installed apps** in Windows Settings. Setup keeps your subscriptions and selected server by default. Choose **Delete my Most data** to remove local Most data for the account identified on the uninstall page.

If you used the portable ZIP, close that copy before opening the installed app. Launch the installed app under the same Windows account to use your saved subscriptions.

## Run from source

On Windows x64, install Node.js 22.12 or later and Go 1.27 or later. Make sure both are on your PATH. [Download Node.js](https://nodejs.org/en/download) · [Download Go](https://go.dev/dl/)

Clone this repository and open PowerShell in its root. Install dependencies, then build and launch Most.

```powershell
npm.cmd ci
.\start.cmd
```

Approve the Windows administrator prompt. Most needs it to set up the virtual network adapter. To launch again without rebuilding, run `npm.cmd start`.

## Develop the client

Run `npm.cmd run dev` and open http://127.0.0.1:5173/ to preview the React interface with simulated data. Reload the page after editing the sources. The preview runs without Go or administrator privileges.

Run these checks on Windows x64 after installing dependencies.

```powershell
npx.cmd playwright install chromium --only-shell
npm.cmd run typecheck
npm.cmd run test:client
npm.cmd run test:ui
npm.cmd run test:electron
```

The tests use synthetic profiles. The Electron check loads the production renderer and preload with simulated VPN replies. To rebuild the client alone, run `npm.cmd run build:client`. It replaces `app/out` and leaves the native binaries in `dist` intact.

## Connect to a VPN

1. Select **Add subscription**, paste your provider's HTTPS URL, and submit the form.
2. Select a server.
3. Select the power button to connect. The connection timer starts once Most verifies the tunnel.

To switch servers while connected, select a different server. Most disconnects from the current server and connects to the selected one. Closing Most also disconnects the VPN.

## Contributing

Read the [contribution guide](CONTRIBUTING.md) for branch, commit, and pull request conventions.
Follow the [release guide](docs/releasing.md) to preview and publish a Windows installer on GitHub Releases.

Made by [stroykov](https://github.com/stroykov).
