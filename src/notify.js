'use strict';
// Best-effort desktop notification, so a pending approval is not missed in a background tab.
// Agent-controlled text only ever travels as an argument or an environment variable, never inside a script string.
const { spawn } = require('child_process');

const clip = (s, n) => String(s).replace(/[\r\n]+/g, ' ').slice(0, n);

function notify(title, body) {
  title = clip(title, 80); body = clip(body, 160);
  try {
    let p;
    if (process.platform === 'darwin') p = spawn('osascript', ['-e', `display notification ${JSON.stringify(body)} with title ${JSON.stringify(title)}`], { stdio: 'ignore' });
    else if (process.platform === 'win32') {
      const ps = "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $n=New-Object System.Windows.Forms.NotifyIcon; $n.Icon=[System.Drawing.SystemIcons]::Shield; $n.Visible=$true; $n.ShowBalloonTip(6000,$env:GATE_T,$env:GATE_B,'Warning'); Start-Sleep 7; $n.Dispose()";
      p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'ignore', windowsHide: true, env: { ...process.env, GATE_T: title, GATE_B: body } });
    } else p = spawn('notify-send', [title, body], { stdio: 'ignore' });
    p.on('error', () => {}); p.unref();
  } catch { /* notifications are optional */ }
}

module.exports = { notify };
