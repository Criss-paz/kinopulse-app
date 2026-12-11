import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

// Native side: android/.../PipPlugin.java. While `on`, leaving the app (home button or gesture) turns
// the movie into Android's floating window. Installs older than that plugin reject the call, which
// callers ignore.
export const Pip = registerPlugin<{
  setEnabled(o: { on: boolean }): Promise<void>
  addListener(event: 'change', cb: (e: { on: boolean; closed?: boolean }) => void): Promise<PluginListenerHandle>
}>('Pip')
