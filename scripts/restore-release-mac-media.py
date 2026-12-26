"""从已核对的自有发行包恢复对应架构的媒体工具和源码。"""
import hashlib
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

before = '6a3df3b0b03e8a63589a73e375e9058f181930e8'
repo = 'https://github.com/yuangy1995/hongguo/releases/download/v1.0.11/'
assets = {
    'arm64': {
        'hongguo-downloader-1.0.11-mac-arm64.dmg': '1d5e52972eff74f72360df5788ca388b61117d6ace8f3622d44b7d7c12b71645',
        'ffmpeg-9.0.2-x264-b35605a-corresponding-source.tar.gz': 'bfcac890fe098e27bd1cdc4209837377ecaae3bea4fc5b1ea197ec4ab1c2b2e9',
    },
    'x64': {
        'hongguo-downloader-1.0.11-mac-x64.dmg': '704755f2352036adcd87268d2e46a83193b9a61523b926619766cafda8cb4040',
        'ffmpeg-9.0.2-x264-b35605a-x64-corresponding-source.tar.gz': 'ad68bf181e6bcc8609bcfad68a4a1c071b046af7743fd21b4e645132080eba60',
    },
}

arch, work = sys.argv[1:]
folder = Path(work)
folder.mkdir(parents=True, exist_ok=True)
tools = Path('build/ffmpeg') / f'darwin-{arch}'
tools.mkdir(parents=True, exist_ok=True)
assets[arch][f'librempeg-cb1f8f3-x264-b35605a-{arch}-corresponding-source.tar.gz'] = 'f137ddc4f13213e25f8a2fa17e5c27857e6dd7decc903049e07f62cc52fc0d3c'

for source in ('build-ffmpeg-source-mac.sh', 'build-ffmpeg-source-mac-x64.sh',
               'build-librempeg-source.sh', 'librempeg-videotoolbox-prototype.patch'):
    path = Path('scripts') / source
    if subprocess.check_output(['git', 'show', f'{before}:{path.as_posix()}']) != path.read_bytes():
        raise ValueError(f'媒体构建输入已变化：{path}')

for name, checksum in assets[arch].items():
    target = folder / name
    subprocess.run(['curl', '--fail', '--silent', '--show-error', '--location', '--retry', '3',
                    '--retry-all-errors', '--connect-timeout', '15', '--max-time', '120',
                    '--output', str(target), repo + name], check=True)
    with target.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != checksum:
            raise ValueError(f'媒体附件校验失败：{name}')
    if target.suffix != '.dmg':
        continue
    mount = tempfile.mkdtemp(prefix='hongguo-mac-media-')
    try:
        subprocess.run(['hdiutil', 'attach', str(target), '-readonly', '-nobrowse', '-mountpoint', mount], check=True)
        apps = sorted(p for p in Path(mount).glob('*.app') if p.is_dir() and not p.is_symlink())
        if not apps:
            raise ValueError(f'DMG 中未找到应用包：{name}')
        bin_dir = apps[0] / 'Contents' / 'Resources' / 'bin'
        for tool in ('ffmpeg', 'ffprobe', 'librempeg'):
            dest = tools / tool
            shutil.copy2(bin_dir / tool, dest)
            dest.chmod(0o755)
            subprocess.run(['lipo', str(dest), '-verify_arch', 'x86_64' if arch == 'x64' else 'arm64'], check=True)
    finally:
        subprocess.run(['hdiutil', 'detach', mount], check=False)
        shutil.rmtree(mount, ignore_errors=True)
        target.unlink(missing_ok=True)
