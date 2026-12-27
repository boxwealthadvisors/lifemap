// WebView ignores <a download> on blob: links. Hand the text to Android's own "Save to" screen instead.
const blobs = new Map()
if (window.LifeMapNative?.saveFile) {
  const create = URL.createObjectURL.bind(URL)
  const revoke = URL.revokeObjectURL.bind(URL)
  const click = HTMLAnchorElement.prototype.click
  URL.createObjectURL = (blob) => {
    const url = create(blob)
    blobs.set(url, blob)
    return url
  }
  URL.revokeObjectURL = (url) => { blobs.delete(url); revoke(url) }
  HTMLAnchorElement.prototype.click = function () {
    const blob = this.hasAttribute('download') && blobs.get(this.href)
    if (!blob) return click.call(this)
    const name = this.download || 'lifemap.csv'
    blob.text().then((text) => window.LifeMapNative.saveFile(name, blob.type.split(';')[0], text))
  }
}
