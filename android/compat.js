// Loaded only inside the isolated APK showcase, before the gallery modules run.
import './compat.css'

if (!Object.hasOwn) {
  Object.defineProperty(Object, 'hasOwn', {
    configurable: true, writable: true,
    value: (object, key) => Object.prototype.hasOwnProperty.call(object, key),
  })
}
if (!Object.fromEntries) {
  Object.defineProperty(Object, 'fromEntries', {
    configurable: true, writable: true,
    value(entries) {
      const result = {}
      for (const [key, value] of entries)
        Object.defineProperty(result, key, { value, enumerable: true, configurable: true, writable: true })
      return result
    },
  })
}
if (!Array.prototype.at) {
  Object.defineProperty(Array.prototype, 'at', {
    configurable: true, writable: true,
    value(index) {
      const i = Math.trunc(Number(index)) || 0
      const pos = i < 0 ? this.length + i : i
      if (pos >= 0 && pos < this.length) return this[pos]
    },
  })
}
