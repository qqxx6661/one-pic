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

def wait(text=None, field=None, seconds=24):
    until = time.time() + seconds
    seen = []
    while time.time() < until:
        raw = adb('exec-out', 'uiautomator', 'dump', '/dev/tty')
        if b'<hierarchy' not in raw:
            time.sleep(1)
            continue
        tree = ET.fromstring(raw[raw.index(b'<hierarchy'):raw.index(b'</hierarchy>')+12])
        seen = [n.attrib for n in tree.iter('node') if n.get('package') == package]
        if field is not None:
            fields = [n for n in seen if n['class'].endswith('EditText')]
            if len(fields) > field:
                return fields[field]
        elif text is not None:
            for n in seen:
                if text in [n['text'], n['content-desc']]:
                    return n
        time.sleep(.5)
    print('Visible controls:', [n['content-desc'] or n['text'] for n in seen if n['class'] != 'android.widget.EditText'][:50])
    raise AssertionError(text or 'Missing text field')

def tap(node):
    x, y, r, b = map(int, re.findall(r'\d+', node['bounds']))
    adb('shell', 'input', 'tap', str((x+r)//2), str((y+b)//2))

def fill(index, text):
    tap(wait(field=index))
    time.sleep(.45)
    adb('shell', 'input', 'text', text)
    time.sleep(.4)

def key(k):
    adb('shell', 'input', 'keyevent', 'KEYCODE_' + k)
    time.sleep(.6)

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
    wait('登录私人图库')
    screen('login')
    fill(0, 'tester')
    fill(1, os.environ['TEST_PASSWORD'])
    key('ENTER')
    tile = wait('train.webp')
    screen('gallery')
    tap(tile)
    wait('下载')
    screen('viewer')
    key('BACK')
    wait('train.webp')
    print('Authenticated gallery, viewer and back OK')
    adb('shell', 'am', 'force-stop', package)
    start()
    wait('train.webp')
    key('BACK')
    tap(wait('切换服务器'))
    wait('已清除本机登录状态')
    print('Session resume and server switch OK')
except Exception:
    screen('error')
    raise
