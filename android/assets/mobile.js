// WebView's chooser supports individual files, but not a recursive desktop directory import.
(() => {
  if (window.__onePicPicker) return
  window.__onePicPicker = true
  const adapt = () => {
    const input = document.querySelector('input[webkitdirectory]')
    const label = input && input.closest('label')
    if (!label || label.hidden) return
    label.hidden = true
    label.style.display = 'none'
    const fieldset = label.closest('fieldset')
    const hint = fieldset && fieldset.previousElementSibling
    if (hint && hint.tagName === 'P') hint.textContent = '可多选照片和视频。上传成功后进入待整理，或直接归入指定相册。'
  }
  document.addEventListener('toggle', adapt, true)
  adapt()
})()
