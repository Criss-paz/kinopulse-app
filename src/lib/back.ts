// Layers opened inside a screen (the trailer, a form) that Back closes before leaving the screen.
const layers: (() => void)[] = []

// Returns the function that removes it again (for a component's cleanup).
export function onBackClose(close: () => void): () => void {
  layers.push(close)
  return () => {
    const i = layers.lastIndexOf(close)
    if (i >= 0) layers.splice(i, 1)
  }
}

// Closes the newest layer; false when there is none and Back should do its usual thing.
export function closeTopLayer(): boolean {
  const close = layers.pop()
  if (!close) return false
  close()
  return true
}
