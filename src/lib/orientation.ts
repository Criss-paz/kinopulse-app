import { registerPlugin } from '@capacitor/core'

// Native side: android/.../OrientationPlugin.java. Installs older than that plugin reject the call,
// which callers ignore.
export const Orientation = registerPlugin<{ landscape(): Promise<void>; free(): Promise<void> }>('Orientation')
