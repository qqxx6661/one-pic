// One Pic's page and viewer live in React state, not the browser history.
(() => {
  const find = selector => document.querySelector(selector)
  const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}))
  if (document.fullscreenElement) document.exitFullscreen()
  else if (find('.themeChoices, .syncDetails, .modal, .viewer, .rail.drawer, .sortMenu')) escape()
  else if (find('button[title="返回相册"]')) find('button[title="返回相册"]').click()
  else if (find('#libraryNav [aria-current="page"]:not([aria-label="图库"])')) find('[aria-label="One Pic 首页"]').click()
  else return false
  return true
})()
