"""Run against an isolated Android emulator with the signed APK installed."""
import re
import subprocess as sp
import time
import xml.etree.ElementTree as ET
import os
from pathlib import Path

package = 'io.github.qqxx6661.onepic'
screens = Path('android-screens')
screens.mkdir(exist_ok=True)

def adb(*args):
    return sp.check_output(['adb', *args], timeout=35)

def screen(name):
    (screens / (name + '.png')).write_bytes(adb('exec-out', 'screencap', '-p'))

def wait(text=None, field=None, seconds=45, system=False):
    until = time.time() + seconds
    seen = []
    while time.time() < until:
        raw = adb('exec-out', 'uiautomator', 'dump', '/dev/tty')
        if b'<hierarchy' not in raw:
            time.sleep(1)
            continue
        tree = ET.fromstring(raw[raw.index(b'<hierarchy'):raw.index(b'</hierarchy>')+12])
        # The cold-booted emulator can show a launcher ANR unrelated to One Pic.
        if any("Pixel Launcher isn't responding" in n.get('text','') for n in tree.iter('node')):
            close = next((n for n in tree.iter('node') if n.get('text') == 'Close app'), None)
            if close is not None:
                tap(close.attrib)
                time.sleep(1)
                continue
        seen = [n.attrib for n in tree.iter('node') if n.get('package') == package or (system and 'documentsui' in n.get('package', ''))]
        if field is not None:
            fields = [n for n in seen if n['class'].endswith('EditText')]
            if len(fields) > field:
                return fields[field]
        elif text is not None:
            for n in seen:
                labels = [n['text'].strip(), n['content-desc'].strip()]
                if system and text == 'Pick.webp':
                    if labels[0] == text:
                        return n
                    continue
                if text in labels:
                    return n
                if system and text == 'Save' and ('SAVE' in labels or n['resource-id'].endswith(':id/button1')):
                    return n
        time.sleep(.5)
    print('Visible controls:', [n['content-desc'] or n['text'] for n in seen if n['class'] != 'android.widget.EditText'][:50])
    raise AssertionError(text or 'Missing text field')

def tap(node):
    x, y, r, b = map(int, re.findall(r'\d+', node['bounds']))
    adb('shell', 'input', 'tap', str((x+r)//2), str((y+b)//2))

def touch(x, y):
    adb('shell', 'input', 'tap', str(x), str(y))
    time.sleep(1.3)

def await_event(event):
    for _ in range(45):
        if Path('android-events.log').exists() and event in Path('android-events.log').read_text().splitlines():
            return
        time.sleep(.6)
    raise AssertionError('Missing server event: ' + event)

def fill(index, text):
    tap(wait(field=index))
    time.sleep(.45)
    adb('shell', 'input', 'text', text)
    time.sleep(.4)

def key(k):
    adb('shell', 'input', 'keyevent', 'KEYCODE_' + k)
    time.sleep(.6)

def save_original():
    touch(624, 94)
    save = wait('Save', system=True)
    screen('save')
    tap(save)
    await_event('saved')
    time.sleep(1)
    files = adb('shell', 'find', '/sdcard/Download/', '-type', 'f').decode().splitlines()
    name = next(f for f in files if 'OnePic-' in f)
    assert adb('exec-out', 'cat', name) == Path('public/demo/0.webp').read_bytes()
    print('Original saved via Android DocumentsUI, byte comparison OK')

def upload_photo():
    sample = '/sdcard/Download/Pick.webp'
    adb('push', 'public/demo/1.webp', sample)
    adb('shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', 'file://' + sample)
    touch(653, 1410)
    time.sleep(1)
    adb('shell', 'input', 'swipe', '400', '1190', '400', '260', '280')
    time.sleep(1)
    screen('organize')
    touch(115, 1275)
    time.sleep(.7)
    adb('shell', 'input', 'swipe', '400', '1190', '400', '260', '280')
    time.sleep(1)
    screen('upload')
    touch(345, 1155)
    photo = wait('Pick.webp', system=True)
    screen('picker')
    tap(photo)
    time.sleep(2)
    # Multiple-selection DocumentsUI variants may request an extra confirmation.
    raw = adb('exec-out', 'uiautomator', 'dump', '/dev/tty')
    if b'<hierarchy' in raw:
        tree = ET.fromstring(raw[raw.index(b'<hierarchy'):raw.index(b'</hierarchy>')+12])
        for node in tree.iter('node'):
            if ('documentsui' in node.get('package','') and
                    node.get('text','').upper() in ['SELECT', 'OPEN', 'DONE']):
                tap(node.attrib)
                break
    await_event('uploaded')
    time.sleep(2)
    screen('uploaded')
    key('BACK')
    screen('after-upload')
    print('Selected an image via Android DocumentsUI and uploaded it to One Pic')

def start():
    adb('shell', 'am', 'start', '-W', '-n', package + '/.MainActivity')
    time.sleep(1)

try:
    start()
    demo = wait('离线体验示例图库')
    screen('welcome')
    tap(demo)
    wait('图库')
    screen('offline')
    print('Bundled gallery opened')
    key('BACK')
    wait('连接图库')
    fill(0, '127.0.0.1:4183')
    key('ENTER')
    tap(wait('确认连接'))
    # Android 14 may redact WebView controls from the accessibility dump.
    # Use a fixed 720x1520, 285dpi device for web taps and verify effects on the server.
    wait('One Pic · 私人图库')
    time.sleep(2)
    screen('login')
    touch(320, 750)
    adb('shell', 'input', 'text', 'tester')
    touch(320, 900)
    adb('shell', 'input', 'text', os.environ['TEST_PASSWORD'])
    key('ENTER')
    await_event('login')
    await_event('media')
    time.sleep(2)
    screen('gallery')
    touch(118, 444)
    screen('viewer')
    save_original()
    key('BACK')
    print('Authenticated gallery, viewer and back OK')
    upload_photo()
    adb('shell', 'am', 'force-stop', package)
    Path('android-events.log').write_text('')
    start()
    await_event('media')
    time.sleep(1)
    key('BACK')
    tap(wait('切换服务器'))
    wait('已清除本机登录状态')
    print('Session resume and server switch OK')
except Exception:
    screen('error')
    raise
