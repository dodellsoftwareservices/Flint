// Renders scripts/icon/icon.html to a 1024px PNG with transparency. Run with electron.
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
app.setPath('userData', path.join(require('os').tmpdir(), 'flint-icon-render'));
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, webPreferences: { offscreen: true } });
  await w.loadFile(path.join(__dirname, 'icon.html'));
  await new Promise(r => setTimeout(r, 500));
  const img = await w.webContents.capturePage();
  fs.writeFileSync(process.argv[2], img.resize({ width: 1024, height: 1024 }).toPNG());
  app.quit();
});
