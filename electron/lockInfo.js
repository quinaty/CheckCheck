const { execFile } = require('child_process');
const path = require('path');

/**
 * 用 Windows Restart Manager 查文件当前被哪些进程占用（仅用于失败诊断）。
 * 返回形如 "1512|electron.exe|C:\\...\\electron.exe --type=renderer" 的文本，失败返回 null。
 */
function whoHoldsFile(filePath) {
  return new Promise((resolve) => {
    const script = path.join(__dirname, 'lockinfo', 'lockinfo.ps1');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Path', filePath],
      { windowsHide: true, timeout: 20000 },
      (err, stdout) => {
        if (err) return resolve(null);
        const text = String(stdout || '').trim();
        resolve(text || 'NONE');
      }
    );
  });
}

module.exports = { whoHoldsFile };
