const port = process.argv[2];
const mode = process.argv[3];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function findWindow() {
  let observedUrls = [];
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/json/list', {
        signal: AbortSignal.timeout(2000),
      });
      const pages = await response.json();
      observedUrls = pages.map(({ url }) => url);
      const page = pages.find(({ url }) => url === 'tunnel://app/index.html');
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await delay(500);
  }
  throw new Error('The Most window did not appear. Last targets ' + JSON.stringify(observedUrls));
}

async function verify() {
  const debuggerUrl = await findWindow();
  const socket = new WebSocket(debuggerUrl);
  try {
    const result = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('The window did not answer.')), 12000);
      socket.addEventListener('open', () => socket.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: {
          expression: `(async () => {
            for (let attempt = 0; attempt < 30 && (document.readyState !== 'complete' || !window.vpn?.getState); attempt++) {
              await new Promise((resolve) => setTimeout(resolve, 200));
            }
            const snapshot = await window.vpn.getState();
            const flag = new Image();
            flag.src = 'tunnel://app/flags/fi.svg';
            await flag.decode();
            ${mode === 'connect' ? "await window.vpn.connect();" : ""}
            return { selectedId: snapshot.state.selectedId, flag: flag.naturalWidth > 0, status: snapshot.state.status };
          })()`,
          awaitPromise: true,
          returnByValue: true,
        },
      })), { once: true });
      socket.addEventListener('message', ({ data }) => {
        const reply = JSON.parse(data);
        if (reply.id === 1) {
          clearTimeout(timeout);
          if (reply.error || reply.result?.exceptionDetails) reject(new Error(JSON.stringify(reply.error ?? reply.result.exceptionDetails)));
          else resolve(reply.result?.result?.value);
        }
      });
      socket.addEventListener('error', () => {
        clearTimeout(timeout);
        reject(new Error('The window closed its debugging connection.'));
      }, { once: true });
    });
    if (result?.selectedId !== 'smoke:one' || !result.flag) throw new Error(JSON.stringify(result));
    if (mode === 'connected' && result.status !== 'connected') process.exitCode = 3;
    console.log(JSON.stringify(result));
  } finally {
    socket.close();
  }
}

verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
