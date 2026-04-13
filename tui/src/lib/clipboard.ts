/**
 * Clipboard utility -- read image from system clipboard.
 *
 * Platform-specific clipboard reading:
 * - Windows: PowerShell Get-Clipboard
 * - macOS: osascript + pngpaste
 * - Linux: xclip or wl-paste
 *
 * Returns a temp file path if clipboard contains an image, null otherwise.
 */

import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

const TEMP_DIR = path.join(os.tmpdir(), 'agent-core-clipboard');

function ensureTempDir(): void {
  if (!fs.existsSync(TEMP_DIR)) {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
  }
}

function tempFilePath(): string {
  return path.join(TEMP_DIR, `paste-${Date.now()}.png`);
}

/**
 * Check if clipboard contains an image and save it to a temp file.
 * Returns the temp file path, or null if clipboard has no image.
 */
export function pasteImageFromClipboard(): string | null {
  ensureTempDir();
  const outPath = tempFilePath();

  try {
    const platform = os.platform();

    if (platform === 'win32') {
      return pasteWindows(outPath);
    } else if (platform === 'darwin') {
      return pasteMacOS(outPath);
    } else {
      return pasteLinux(outPath);
    }
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Windows: PowerShell
// ---------------------------------------------------------------------------

function pasteWindows(outPath: string): string | null {
  // Use PowerShell to check clipboard for image (Bitmap/DIB) and save as PNG.
  // Windows screenshots go into clipboard as Bitmap; Get-Clipboard -Format Image
  // returns a System.Drawing.Image which we save as PNG.
  const escapedPath = outPath.replace(/'/g, "''");
  const psScript = [
    'Add-Type -AssemblyName System.Drawing',
    '$img = Get-Clipboard -Format Image',
    'if ($img -ne $null) {',
    `  $img.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    '  $img.Dispose()',
    "  Write-Output 'OK'",
    '} else {',
    "  Write-Output 'NO_IMAGE'",
    '}',
  ].join('; ');

  try {
    const result = execSync(
      `powershell -NoProfile -NonInteractive -Command "${psScript.replace(/"/g, '\\"')}"`,
      { encoding: 'utf-8', timeout: 8000, stdio: ['pipe', 'pipe', 'pipe'] },
    ).trim();

    if (result === 'OK' && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
      return outPath;
    }
  } catch {
    // PowerShell not available or failed
  }

  return null;
}

// ---------------------------------------------------------------------------
// macOS: pngpaste or osascript
// ---------------------------------------------------------------------------

function pasteMacOS(outPath: string): string | null {
  // Try pngpaste first (brew install pngpaste)
  try {
    execSync(`pngpaste "${outPath}"`, {
      encoding: 'utf-8', timeout: 3000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
      return outPath;
    }
  } catch {
    // pngpaste not installed, try osascript fallback
  }

  // Fallback: osascript to check clipboard type and save via Python
  try {
    const checkScript = `osascript -e 'clipboard info' 2>/dev/null`;
    const info = execSync(checkScript, { encoding: 'utf-8', timeout: 3000 });
    if (!info.includes('PNGf') && !info.includes('TIFF') && !info.includes('jpeg')) {
      return null; // No image in clipboard
    }

    // Use Python to save clipboard image (available on macOS by default)
    const pyScript = `
import subprocess, sys
from AppKit import NSPasteboard, NSPasteboardTypePNG, NSPasteboardTypeTIFF
pb = NSPasteboard.generalPasteboard()
data = pb.dataForType_(NSPasteboardTypePNG) or pb.dataForType_(NSPasteboardTypeTIFF)
if data:
    with open(sys.argv[1], 'wb') as f:
        f.write(data.bytes().tobytes())
    print('OK')
else:
    print('NO_IMAGE')
`.trim();
    const result = execSync(
      `python3 -c "${pyScript.replace(/"/g, '\\"')}" "${outPath}"`,
      { encoding: 'utf-8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'] },
    ).trim();

    if (result === 'OK' && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
      return outPath;
    }
  } catch {
    // All macOS methods failed
  }

  return null;
}

// ---------------------------------------------------------------------------
// Linux: xclip or wl-paste
// ---------------------------------------------------------------------------

function pasteLinux(outPath: string): string | null {
  // Try wl-paste (Wayland) first
  try {
    execSync(`wl-paste --type image/png > "${outPath}"`, {
      encoding: 'utf-8', timeout: 3000, shell: '/bin/sh', stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
      return outPath;
    }
  } catch {
    // wl-paste not available or no image
  }

  // Try xclip (X11)
  try {
    execSync(`xclip -selection clipboard -t image/png -o > "${outPath}"`, {
      encoding: 'utf-8', timeout: 3000, shell: '/bin/sh', stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
      return outPath;
    }
  } catch {
    // xclip not available or no image
  }

  return null;
}
