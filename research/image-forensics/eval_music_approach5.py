"""Exploratory external evaluation of the historical Approach 5 and CLIP blend.

This is research code, not a validated or deployable forensic classifier.
All exact test hashes are excluded from the historical training set.
"""
import os
os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', OMP_NUM_THREADS='1', OPENBLAS_NUM_THREADS='1')
import gc
import hashlib
import json
from pathlib import Path
import numpy as np
import pandas as pd
from PIL import Image
import torch
from sklearn.preprocessing import StandardScaler
from sklearn.linear_model import LogisticRegression
from sklearn.ensemble import RandomForestClassifier
from transformers import CLIPImageProcessor, CLIPVisionModelWithProjection
import evaluate_custom_dataset as legacy
from adapters import create_adapter
from registry import list_models
from run_all_forensic_approaches import extract_comprehensive_features
from compare_screening_spike import APP5

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'reports' / 'music_test_20261208'
TRAIN = ROOT / 'reports' / 'screening_research_spike_20261123'
TEST = Path(r'C:\Users\bhavy\Music\Test folder')
torch.set_num_threads(4)
device = 'cuda' if torch.cuda.is_available() else 'cpu'
records = []
for folder, label in [('ai', 1), ('real', 0)]:
    for p in sorted((TEST / folder).iterdir()):
        if p.is_file() and p.suffix.lower() in {'.jpg', '.jpeg', '.png', '.webp'}:
            records.append({'path': str(p), 'name': p.name, 'folder_label': label, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()})
assert len({x['sha256'] for x in records}) == len(records), 'Repeated test hashes need explicit handling.'
prior = pd.read_csv(TRAIN / 'features.csv')
prior = prior[prior['view'] == 'native'].copy().reset_index(drop=True)
prior_by_hash = prior.set_index('source')
for rec in records:
    old = prior_by_hash.loc[rec['sha256']] if rec['sha256'] in prior_by_hash.index else None
    rec['prior_label'] = int(old['label']) if old is not None else None
    rec['label_conflict'] = old is not None and int(old['label']) != rec['folder_label']
test_hashes = {r['sha256'] for r in records}
mask = ~prior['source'].isin(test_hashes)
train = prior.loc[mask].copy()
print(f'Training: {len(train)} historical sources; excluded {int((~mask).sum())} exact matches.', flush=True)

for rec in records:
    rec.update(extract_comprehensive_features(rec['path']))
    print('features:', rec['name'], flush=True)
specs = {x.model_id: x for x in list_models()}
for model_id in ('haywoodsloan_swinv2', 'detectra_v1'):
    adapter = create_adapter(specs[model_id], device)
    for rec in records:
        rec['score_' + model_id] = float(adapter.predict(rec['path'])['ai_score'])
    adapter.close(); del adapter; gc.collect(); torch.cuda.empty_cache()
    print('scored:', model_id, flush=True)
legacy.DEVICE = device
legacy.activate_impl_env(legacy.MVSS_IMPL)
model, _ = legacy.load_mvss_net()
for rec in records:
    rec['score_mvss_net'] = float(legacy.run_localization_inference('mvss_net', model, Path(rec['path'])))
del model; gc.collect(); torch.cuda.empty_cache()
print('scored: original MVSS preprocessing', flush=True)

processor = CLIPImageProcessor.from_pretrained(str(ROOT / '.local/models/context_verification/clip_vit_l14'), local_files_only=True)
clip = CLIPVisionModelWithProjection.from_pretrained(str(ROOT / '.local/models/context_verification/clip_vit_l14'), local_files_only=True, use_safetensors=True, torch_dtype=torch.float16 if device == 'cuda' else torch.float32).to(device).eval()
embeddings = []
with torch.inference_mode():
    for rec in records:
        with Image.open(rec['path']) as img:
            pixels = processor(images=img.convert('RGB'), return_tensors='pt').pixel_values.to(device, dtype=clip.dtype)
        embedding = clip(pixel_values=pixels).image_embeds.float()
        embeddings.append(torch.nn.functional.normalize(embedding).cpu().numpy()[0])
del clip; gc.collect(); torch.cuda.empty_cache()
print('scored: CLIP embeddings', flush=True)
with np.load(TRAIN / 'clip_embeddings.npz', allow_pickle=False) as z:
    # Original feature CSV and embeddings share source/view ordering.
    source = z['source'].astype(str); views = z['view'].astype(str); vectors = z['vectors']
    vector_map = {s:v for s,v,view in zip(source,vectors,views) if view == 'native'}
    train_vec = np.stack([vector_map[s] for s in train['source']])

scaler = StandardScaler().fit(train[APP5].to_numpy(float))
x_train = scaler.transform(train[APP5].to_numpy(float))
x_test = scaler.transform(pd.DataFrame(records)[APP5].to_numpy(float))
y = train['label'].to_numpy(int)
lr = LogisticRegression(C=1.0, random_state=42).fit(x_train, y)
rf = RandomForestClassifier(n_estimators=100, max_depth=3, random_state=42).fit(x_train, y)
clip_head = LogisticRegression(C=4.0, class_weight='balanced', random_state=42).fit(train_vec, y)
a5 = .5 * lr.predict_proba(x_test)[:, 1] + .5 * rf.predict_proba(x_test)[:, 1]
clip_score = clip_head.predict_proba(np.stack(embeddings))[:, 1]
for i, rec in enumerate(records):
    rec['approach5'] = float(a5[i])
    rec['clip_head'] = float(clip_score[i])
    rec['approach5_clip_50_50'] = float((a5[i] + clip_score[i]) / 2)
(OUT / 'approach5_external.json').write_text(json.dumps({'train_sources':len(train), 'excluded_exact_matches':int((~mask).sum()), 'records':records}, indent=2), encoding='utf-8')
print('Wrote Approach 5 research results.', flush=True)
