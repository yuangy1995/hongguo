"""在 GitHub Actions 上核对四个平台的成品并发布同一版本。"""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
from urllib.parse import quote
import zipfile

repo = os.environ['GITHUB_REPOSITORY']
sha = os.environ['GITHUB_SHA']
assert os.environ['GITHUB_ACTIONS'] == 'true' and repo == 'yuangy1995/hongguo'
assert os.environ['GITHUB_REF'] == 'refs/heads/main'
assert subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip() == sha
version = json.loads(Path('package.json').read_text())['version']
skip_live_media = os.environ.get('HONGGUO_SKIP_LIVE_MEDIA') == 'true'
assert not skip_live_media or version in ('1.0.7', '1.0.8', '1.0.10', '1.0.11')
tag = f'v{version}'
inputs = Path(sys.argv[1])
output = Path('release-assets')
output.mkdir(exist_ok=False)


def digest(path, algorithm='sha256'):
    with path.open('rb') as f:
        return hashlib.file_digest(f, algorithm).digest()


def collect(group, manifest, expected):
    folder = inputs / group
    assert (folder / 'SOURCE-SHA.txt').read_text(encoding='utf-8-sig').strip() == sha, group
    found = set()
    for line in (folder / manifest).read_text(encoding='utf-8-sig').splitlines():
        checksum, entry = line.split(maxsplit=1)
        name = Path(entry).name
        file = folder / name
        assert digest(file).hex() == checksum.lower(), name
        if name != 'SOURCE-SHA.txt':
            assert name in expected and not (output / name).exists(), name
            shutil.copy2(file, output / name)
            found.add(name)
    assert found == expected, (group, expected - found)


def name(suffix):
    return f'hongguo-downloader-{version}-{suffix}'


def check_playback(states):
    assert len(states) == 2
    for s in states:
        assert s['muted'] and s['volume'] == 0 and s['time'] >= 10

for arch, ffmpeg_suffix in (('arm64', ''), ('x64', '-x64')):
    group = f'mac-release-{arch}'
    proof = json.loads((inputs / group / 'mac-result.json').read_text())
    assert proof['version'] == version and proof['arch'] == arch and proof['sourceCommit'] == sha and proof['launch']
    if arch == 'arm64':
        if skip_live_media:
            assert proof['playbackSkipped'] is True
        else:
            check_playback(proof['playback']['states'])
    collect(group, 'MACOS-SHA256SUMS.txt', {
        name(f'mac-{arch}.dmg'), f'ffmpeg-9.0.2-x264-b35605a{ffmpeg_suffix}-corresponding-source.tar.gz',
        f'librempeg-cb1f8f3-x264-b35605a-{arch}-corresponding-source.tar.gz',
    })

linux = 'linux-appimage-candidate'
proof = json.loads((inputs / linux / 'linux-verification/appimage-result.json').read_text())
assert proof['version'] == version and proof['sourceCommit'] == sha
if skip_live_media:
    assert proof['launch'] is True and proof['playbackSkipped'] is True
else:
    assert proof['passed']
    check_playback(proof['realPlayback']['states'])
collect(linux, 'LINUX-SHA256SUMS.txt', {
    name('linux-x64.AppImage'), name('linux-source.zip'), 'ffmpeg-9.0.2-x264-b35605a-linux-x64-corresponding-source.tar.gz',
    'librempeg-cb1f8f3-x264-b35605a-linux-x64-corresponding-source.tar.gz',
})

setup = name('win-x64-setup.exe')
portable = name('win-x64.exe')
collect('windows-release-candidate', 'WINDOWS-SHA256SUMS.txt', {
    setup, f'{setup}.blockmap', portable, name('win-x64.zip'), name('windows-source.zip'), 'latest.yml',
    'ffmpeg-9.0.2-x264-b35605a-win-x64-corresponding-source.tar.gz',
    'librempeg-cb1f8f3-x264-b35605a-win-x64-corresponding-source.tar.gz',
})
manifest = (output / 'latest.yml').read_text(encoding='utf-8-sig')
assert f'version: {version}' in manifest.splitlines() and setup in manifest
assert base64.b64encode(digest(output / setup, 'sha512')).decode() in manifest
with zipfile.ZipFile(output / name('win-x64.zip')) as archive:
    assert archive.namelist() == [portable]
    with archive.open(portable) as stream:
        assert hashlib.file_digest(stream, 'sha256').digest() == digest(output / portable)

subprocess.run(['git', 'archive', '--format=zip', f'--prefix=hongguo-{version}/',
                '-o', str(output / f'hongguo-{version}-source.zip'), sha], check=True)
files = sorted(output.iterdir())
checksums = {f.name: digest(f).hex() for f in files}
sums = output / 'SHA256SUMS.txt'
sums.write_text(''.join(f'{checksums[f.name]}  {f.name}\n' for f in files))
checksums[sums.name] = digest(sums).hex()
files.append(sums)

def release():
    result = subprocess.check_output(['gh', 'api', f'repos/{repo}/releases?per_page=100',
        '--jq', f'.[]|select(.tag_name=="{tag}")'], text=True).strip()
    return json.loads(result) if result else None

def wait_for_release(draft, *, complete=False):
    for _ in range(8):
        info = release()
        if info and info['draft'] is draft and (not complete or len(info['assets']) >= len(checksums)):
            return info
        time.sleep(2)
    raise RuntimeError(f'GitHub 尚未返回 {tag} 的完整发布状态，请重试发布任务。')

data = release()
if data is None:
    notes_text = os.environ.get('HONGGUO_RELEASE_NOTES', '').strip()
    notes_file = Path(f'docs/release-notes/{version}.md')
    if notes_text:
        notes_args = ['--notes', notes_text]
    elif notes_file.is_file() and notes_file.stat().st_size > 0:
        notes_args = ['--notes-file', str(notes_file)]
    else:
        raise RuntimeError(f'缺少 {tag} 的发布说明，请先创建带正文的 Draft Release 或通过 release_notes 输入提供。')
    subprocess.run(['gh', 'release', 'create', tag, '-R', repo, '--draft', '--target', sha,
                    '--title', f'红果短剧桌面版 {version}', *notes_args], check=True)
    data = wait_for_release(True)
def verify(data, draft):
    assert data['draft'] is draft and data['target_commitish']==sha and not data['prerelease']
    remote = {a['name']: a for a in data['assets']}
    assert set(remote)==set(checksums)
    for n, a in remote.items():
        assert a['state']=='uploaded' and a['digest']=='sha256:'+checksums[n] and a['size']==(output/n).stat().st_size, n

if data['draft'] and data['target_commitish'] != sha:
    subprocess.run(['gh', 'release', 'edit', tag, '-R', repo, '--target', sha], check=True)
    data = wait_for_release(True)

assert data['target_commitish'] == sha and not data['prerelease']
if data['draft']:
    uploaded = set()
    for a in data['assets']:
        n = a['name']
        assert n in checksums, n
        if a['state']=='starter':
            assert a['size']==0, n
            subprocess.run(['gh', 'api', '-X', 'DELETE', f'repos/{repo}/releases/assets/{a["id"]}'],check=True)
        else:
            assert a['state']=='uploaded' and a['digest']=='sha256:'+checksums[n] and a['size']==(output/n).stat().st_size, n
            uploaded.add(n)

    missing = [str(f) for f in files if f.name not in uploaded]
    if missing:
        subprocess.run(['gh', 'release', 'upload', tag, '-R', repo, *missing], check=True)

    verify(wait_for_release(True, complete=True), True)
    subprocess.run(['gh', 'release', 'edit', tag, '-R', repo, '--draft=false', '--latest'], check=True)
verify(wait_for_release(False, complete=True), False)
latest = json.loads(subprocess.check_output(['gh', 'api', f'repos/{repo}/releases/latest'], text=True))
assert latest['tag_name'] == tag

def accessible(f):
    url = f'https://github.com/{repo}/releases/download/{tag}/{quote(f.name, safe="")}'
    subprocess.run(['curl', '-fLsSI', '--retry', '3', '--retry-all-errors', '--max-time', '30',
                    '-o', os.devnull, url], check=True)

with ThreadPoolExecutor(max_workers=4) as pool:
    list(pool.map(accessible, files))
print(f'已核对 {len(files)} 份公开附件：https://github.com/{repo}/releases/tag/{tag}')
