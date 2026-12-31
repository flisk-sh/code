// Choose desktop openers without a shell. A launch URL carries a one-time fragment; it must stay one argument.
import { release } from 'node:os'
import { win32 } from 'node:path'

export type DesktopPlatform = 'darwin' | 'linux' | 'win32' | 'wsl' | 'unknown'

export function desktopPlatform(platform = process.platform, env = process.env, kernel = release()): DesktopPlatform {
  if (platform === 'linux') return env.WSL_DISTRO_NAME || /microsoft/i.test(kernel) ? 'wsl' : 'linux'
  return platform === 'darwin' || platform === 'win32' ? platform : 'unknown'
}

// On native Windows, use the system executable's full path rather than search the project/current directory.
function windowsProgram(systemRoot: string, ...parts: string[]): string {
  return win32.join(win32.isAbsolute(systemRoot) ? systemRoot : 'C:\\Windows', ...parts)
}

export function browserCommand(platform: DesktopPlatform, url: string, systemRoot = 'C:\\Windows'): string[] | null {
  switch (platform) {
    case 'darwin': return ['open', url]
    case 'linux': return ['xdg-open', url]
    case 'win32': return [windowsProgram(systemRoot, 'System32', 'rundll32.exe'), 'url.dll,FileProtocolHandler', url]
    case 'wsl': return ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    case 'unknown': return null
  }
}

export function folderCommand(platform: DesktopPlatform, path: string, wslPath: string | null = null, systemRoot = 'C:\\Windows'): string[] | null {
  switch (platform) {
    case 'darwin': return ['open', path]
    case 'linux': return ['xdg-open', path]
    case 'win32': return [windowsProgram(systemRoot, 'explorer.exe'), path]
    case 'wsl': return wslPath ? ['explorer.exe', wslPath] : null
    case 'unknown': return null
  }
}
