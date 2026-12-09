"""Rebuild the offline 16-image benchmark with repeatable image perturbations."""
import argparse
import hashlib
import inspect
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys

os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', OMP_NUM_THREADS='2')
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'reports/music_test_expanded_20261208'
TEST = Path(r'C:\Users\bhavy\Music\Test folder')
APP = Path(r'D:\KalDrishti-Rebuild')
VIEWS = ('native', 'jpeg90', 'jpeg60', 'mobile768', 'small384', 'mirror', 'center80', 'left80', 'right80')

def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def prepare():
    records = []
    for label in ('ai', 'real'):
        for source in sorted((TEST / label).iterdir()):
            if source.suffix.lower() not in {'.jpeg', '.jpg', '.png', '.webp'}:
                continue
            source_hash = digest(source)
            with Image.open(source) as opened:
                image = ImageOps.exif_transpose(opened).convert('RGB')
            for view in VIEWS:
                p = source
                if view != 'native':
                    p = OUT / 'views' / source_hash / f'{view}.jpg'
                    p.parent.mkdir(parents=True, exist_ok=True)
                    working = image.copy()
                    quality = {'jpeg60':60, 'jpeg90':90, 'mobile768':70, 'small384':80}.get(view, 95)
                    if view in {'mobile768', 'small384'}:
                        size = 768 if view == 'mobile768' else 384
                        working.thumbnail((size, size), Image.Resampling.LANCZOS)
                    elif view == 'mirror':
                        working = ImageOps.mirror(working)
                    elif view.endswith('80'):
                        w, h = working.size
                        left = {'left80':0, 'center80':.1, 'right80':.2}[view]
                        working = working.crop((round(w*left), round(h*.1), round(w*(left+.8)), round(h*.9)))
                    working.save(p, quality=quality)
                records.append(dict(filename=source.name, path=str(p), source_sha256=source_hash,
                                    sha256=digest(p), ground_truth=label, y_true=int(label=='ai'),
                                    size_bytes=p.stat().st_size, view=view))
    assert len(records) == len({r['sha256'] for r in records})
    (OUT / 'views.json').write_text(json.dumps(records, indent=2), encoding='utf-8')
    return records

def app_scoring(stage):
    runner = runpy.run_path(str(APP / 'scripts/eval-music-test-20261208.py'))
    fn = runner['run_smaug_stage' if stage in {'smaug','smaug_center'} else 'run_py312_stage']
    fn.__globals__['OUT_DIR'] = OUT
    records = json.loads((OUT / 'views.json').read_text(encoding='utf-8'))
    manifest = json.loads((APP / 'model-library/manifest.json').read_text(encoding='utf-8'))
    if stage == 'app' and not (OUT / 'smaug_stage.json').exists():
        subprocess.run([manifest['profiles']['screen']['runtime'], '-u', __file__, 'smaug'], check=True)
    if stage == 'smaug_center':
        local = OUT / 'smaug_center'
        local.mkdir(exist_ok=True)
        code = inspect.getsource(fn).replace('(0, dx // 2, dx)', '(dx // 2,)').replace('(0, dy // 2, dy)', '(dy // 2,)')
        namespace = {**fn.__globals__,'OUT_DIR':local}
        exec(compile(code, '<smaug-center-benchmark>', 'exec'), namespace)
        namespace[fn.__name__](records,manifest)
        work=json.loads((local / 'smaug_stage.json').read_text(encoding='utf-8'))
        scores={h:r['score'] for h,r in work['results'].items() if r.get('score') is not None}
        (OUT / 'smaug_center.json').write_text(json.dumps(dict(scope='whole',device=work['device'],scores=scores),indent=2),encoding='utf-8')
    else:
        fn(records, manifest)

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', choices=('prepare','app','smaug','smaug_center'))
    stage = parser.parse_args().stage
    OUT.mkdir(parents=True, exist_ok=True)
    if stage == 'prepare':
        print(f'Prepared {len(prepare())} views.')
    else:
        app_scoring(stage)
