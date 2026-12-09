"""Check the published report, image integrity, and benchmark counts."""
import csv
from html.parser import HTMLParser
import json
from pathlib import Path

from run_music_expanded import OUT, digest

class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.targets=[]
    def handle_starttag(self,tag,attributes):
        self.targets.extend(value for key,value in attributes if key in {'src','href'} and value)

manifest=json.loads((OUT/'views.json').read_text(encoding='utf-8'))
result=json.loads((OUT/'expanded_summary.json').read_text(encoding='utf-8'))
by_hash={r['sha256']:r for r in manifest}
assert len(manifest)==len(by_hash)==144
assert all(digest(Path(r['path']))==r['sha256'] for r in manifest)
assert len({r['source_sha256'] for r in manifest})==16
assert len(result['per_image'])==16
assert sum(r['label']=='ai' for r in result['per_image'])==9
assert all(by_hash[r['sha256']]['ground_truth']==r['label'] for r in result['per_image'])
for case in (*result['top_fitted'],*result['fixed'].values(),result['heldout_selector'],result['heldout_batch_selector']):
    assert case['tp']+case['fn']==9 and case['fp']+case['tn']==7
    assert abs(case['balanced_accuracy']-(case['tp']/9+case['tn']/7)/2)<1e-10
with (OUT/'all_recipes.csv').open(encoding='utf-8',newline='') as file:
    assert sum(1 for _ in csv.DictReader(file))==result['recipes']
links=Links()
links.feed((OUT/'report.html').read_text(encoding='utf-8'))
assert all((OUT/path).is_file() for path in links.targets)
if (OUT/'vision.json').exists():
    requests=json.loads((OUT/'vision.json').read_text(encoding='utf-8'))
    variant_file=OUT/'vision_variants.json'
    if variant_file.exists():
        requests+=json.loads(variant_file.read_text(encoding='utf-8'))
    assert len(requests)==len({(r['sha256'],r['temperature'],r['prompt'],r['seed']) for r in requests})
    assert len(requests)==result['qwen_calls']
    assert sum('answer' in r for r in requests)==result['qwen_completed']
print(f"Verified {len(manifest)} image hashes, {result['recipes']:,} recipe rows, "
      f"{len(links.targets)} local report links, and reported counts.")
