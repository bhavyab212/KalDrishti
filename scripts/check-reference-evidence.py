"""Recheck archived reference pairs and fresh controlled comparison fixtures.

Run with the competitor harness Python environment and pass its directory.
"""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
import math
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from time import perf_counter

import cv2
import numpy as np
from PIL import Image, ImageDraw


def make_controls(folder):
    rows = []
    for group in range(10):
        rng = np.random.default_rng(20261210 + group)
        source = Image.new('RGB', (480, 320), '#94a79c')
        draw = ImageDraw.Draw(source)
        for _ in range(225):
            x, y = (int(n) for n in rng.integers([0, 0], [480, 320]))
            width, height = (int(n) for n in rng.integers(12, 55, 2))
            color = tuple(int(n) for n in rng.integers(50, 225, 3))
            draw.rectangle((x, y, x + width, y + height), fill=color)
            draw.line((x, y + height, x + width, y), fill='white', width=2)
        original = folder / f'{group}-reference.png'
        source.save(original)
        patched = source.copy()
        ImageDraw.Draw(patched).rectangle((328, 134, 417, 211), fill='#f64120')
        mask = Image.new('L', source.size)
        ImageDraw.Draw(mask).rectangle((328, 134, 417, 211), fill=255)
        mask_path = folder / f'{group}-mask.png'
        mask.save(mask_path)
        for name, image, options in (
            ('local-change.png', patched, {}),
            ('jpeg.jpg', source, {'quality': 90}),
            ('reencoded.png', source, {'compress_level': 0}),
            ('resize.png', source.resize((240, 160), Image.Resampling.BOX).resize(source.size, Image.Resampling.BILINEAR), {}),
            ('color.png', source.point(lambda value: min(255, value + 12)), {}),
            ('crop.png', source.crop((28, 20, 450, 300)), {}),
        ):
            path = folder / f'{group}-{name}'
            image.save(path, **options)
            rows.append({'case_id': 'controlled', 'uid': path.stem, 'source_group_id': str(group),
                         'image_path': path, 'reference_path': original, 'subtype': name,
                         'label': int(name == 'local-change.png'), 'mask_path': mask_path if name == 'local-change.png' else None})
    return rows


def score_pair(row, compare, read_image, challenger, frozen):
    questioned, reference = Path(row['image_path']), Path(row['reference_path'])
    result = {key: row[key] for key in ('uid', 'source_group_id', 'subtype', 'case_id')}
    result['label'] = int(row['label'])
    with TemporaryDirectory(prefix='kaldrishti-reference-') as temp:
        started = perf_counter()
        try:
            image, geometry = read_image(questioned)
            reply = compare({'input': questioned, 'reference': reference, 'output': temp}, image, geometry)
            result['worker_state'] = reply['state']
            registration = reply.get('metadata', {}).get('registeredComparison', {})
            controls = registration.get('controls', {})
            result['worker_outcome'] = controls.get('outcome', registration.get('comparisonOutcome', reply.get('summary')))
            result['worker_flag'] = controls.get('outcome') == 'persists'
            if result['label'] and row.get('mask_path') and Path(row['mask_path']).is_file() and registration:
                width, height = registration['alignedGrid']
                predicted = np.zeros((height, width), dtype=bool)
                for region in controls.get('regions', []):
                    if region['state'] == 'persists':
                        x, y, w, h = region['box']
                        predicted[y:y+h, x:x+w] = True
                mask = cv2.imread(str(row['mask_path']), cv2.IMREAD_GRAYSCALE)
                if mask is not None:
                    expected = cv2.resize(mask, (width, height), interpolation=cv2.INTER_NEAREST) > 127
                    result['region_box_iou'] = float((predicted & expected).sum() / max(1, (predicted | expected).sum()))
        except (OSError, ValueError, cv2.error) as error:
            result.update(worker_state='failed', worker_error=str(error), worker_flag=False)
        result['worker_ms'] = round((perf_counter() - started) * 1000, 2)

    if frozen:
        analyze_images, difference = challenger
        try:
            raw_q, raw_r = questioned.read_bytes(), reference.read_bytes()
            report = analyze_images([(questioned.name, raw_q), (reference.name, raw_r)])
            link = next((entry for entry in report['relationships'] if entry['kind'] in ('exact_copy', 'matching_content')), None)
            result['challenger_usable'] = bool(link)
            raw_score = 0.0
            if link and link['kind'] == 'matching_content' and link.get('support'):
                _, valid, delta, percent = difference(raw_q, raw_r, link)
                p99 = float(np.percentile(delta[valid], 99)) / 255 if valid.any() else 0.0
                raw_score = min(1.0, 0.7 * p99 + 0.3 * percent / 100)
            probability = 1 / (1 + math.exp(-(frozen['platt_coef'] * raw_score + frozen['platt_intercept'])))
            result.update(challenger_score=raw_score, challenger_flag=probability >= frozen['thr_cal_bacc'])
        except (OSError, ValueError, cv2.error) as error:
            result.update(challenger_usable=False, challenger_flag=False, challenger_error=str(error))
    return result


def summarize(rows):
    outcomes = Counter((row['label'], row['worker_flag']) for row in rows)
    challenger = Counter((row['label'], row['challenger_flag']) for row in rows if 'challenger_flag' in row)
    ious = [row['region_box_iou'] for row in rows if 'region_box_iou' in row]
    return {'pairs': len(rows), 'worker_usable': sum(row['worker_state'] == 'completed' for row in rows),
            'worker_true_alerts': outcomes[1, True], 'worker_false_alerts': outcomes[0, True],
            'positive_pairs': sum(row['label'] for row in rows),
            'challenger_usable': sum(row.get('challenger_usable', False) for row in rows),
            'challenger_true_alerts': challenger[1, True], 'challenger_false_alerts': challenger[0, True],
            'mean_region_box_iou': round(sum(ious) / len(ious), 4) if ious else None,
            'worker_median_ms': round(float(np.median([row['worker_ms'] for row in rows])), 2)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('competitor', type=Path)
    parser.add_argument('calibration', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    sys.path.insert(0, str(args.competitor.resolve()))
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'worker'))
    from analyze import compare, read_image
    from run_provenance_and_ref import analyze_images, _in_memory_difference, load_joined_manifests

    cv2.setNumThreads(1)
    settings = json.loads(args.calibration.read_text(encoding='utf-8'))
    results = {}
    with TemporaryDirectory(prefix='kaldrishti-comparison-controls-') as folder, ThreadPoolExecutor(max_workers=2) as pool:
        joined = load_joined_manifests()
        fresh_controls = make_controls(Path(folder))
        for case, rows, config in (
            ('controlled', fresh_controls, None),
            ('B', [row for row in joined if row['case_id'] == 'B' and row['split'] == 'holdout'], settings['B::pr_provenance_diff']),
            ('R', [row for row in joined if row['case_id'] == 'R' and row['split'] == 'holdout'], settings['R::pr_provenance_diff']),
        ):
            details = list(pool.map(lambda row: score_pair(
                row, compare, read_image, (analyze_images, _in_memory_difference), config), rows))
            results[case] = {'summary': summarize(details), 'pairs': details}
            args.output.write_text(json.dumps(results, indent=2) + '\n', encoding='utf-8')
            print(case, json.dumps(results[case]['summary']), flush=True)


if __name__ == '__main__':
    main()
