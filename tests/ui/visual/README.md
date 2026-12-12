# Визуальный эталон Most 0.4.0

22 снимка, включая отдельный сценарий метаданных, получены из `app/renderer` на ревизии `e8a220eea6c8af26115ef5d52d596fa7773345d0`. Playwright подменяет `window.vpn` до загрузки страницы и обслуживает её ресурсы из рабочего дерева. Сценарии используют вымышленные подписки и серверы.

- Windows 11 Pro x64, 26H2, сборка 26300.10251.
- Playwright 1.66.0, Chromium Headless Shell 160.0.8195.19.
- Масштаб страницы 100%, коэффициент масштаба устройства 1, локаль `en-US`, часовой пояс `UTC`.
- Часы страницы остановлены на `2026-01-01T12:00:00Z`. Режим уменьшенного движения удерживает Canvas на первоначальной фазе, а Playwright отключает CSS-анимации при захвате. Каждый снимок дожидается загрузки Inter из проекта и декодирования изображений.

Для сравнения рабочей сборки с эталоном выполните два прогона 15 сценариев с нулевым порогом цветового различия.

```powershell
npm.cmd run test:ui -- visual metadata.spec --repeat-each=2
```

Для независимого воспроизведения извлеките прежнее окно из Git. В этой проверке Playwright читает код 0.4.0 из временного каталога и сверяет его с теми же PNG. Снимки в репозитории остаются без изменений.

```powershell
$legacy = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid()))
git archive --format=zip --output="$legacy/legacy.zip" e8a220eea6c8af26115ef5d52d596fa7773345d0 app/renderer
Expand-Archive -LiteralPath "$legacy/legacy.zip" -DestinationPath $legacy
$env:MOST_UI_BASELINE = "$legacy/app/renderer"
try {
  npx.cmd playwright test visual metadata.spec --repeat-each=2
} finally {
  Remove-Item Env:MOST_UI_BASELINE
}
```
