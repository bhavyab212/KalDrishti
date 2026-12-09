"""Create a reproducible, category-separated report from completed local tests."""
import csv
import html
import itertools
import json
from collections import Counter
from pathlib import Path

OUT = Path(__file__).resolve().parent / 'reports' / 'music_test_20261208'
base = json.loads((OUT / 'per_file_results.json').read_text(encoding='utf-8'))
research = json.loads((OUT / 'approach5_external.json').read_text(encoding='utf-8'))
by_hash = {r['sha256']: r for r in base['records']}
rows = research['records']
credential_path = OUT / 'credentials.json'
credentials = {r['sha256']:r for r in json.loads(credential_path.read_text(encoding='utf-8'))} if credential_path.exists() else {}

methods = {
    'W4 (raw blend)': lambda r: by_hash[r['sha256']]['W4'],
    'W1 (raw blend)': lambda r: by_hash[r['sha256']]['W1'],
    'Smaug': lambda r: by_hash[r['sha256']]['checks']['screen']['score'],
    'SwinV2': lambda r: by_hash[r['sha256']]['checks']['swin']['score'],
    'Detectra': lambda r: by_hash[r['sha256']]['checks']['detectra']['score'],
    'Community Forensics': lambda r: by_hash[r['sha256']]['checks']['commfor']['score'],
    'dima806 ViT': lambda r: by_hash[r['sha256']]['checks']['dima']['score'],
    'Approach 5': lambda r: r['approach5'],
    'CLIP head': lambda r: r['clip_head'],
    'Approach 5 + CLIP': lambda r: r['approach5_clip_50_50'],
}
def metrics(rs, fn):
    pairs = [(r['folder_label'], fn(r)) for r in rs]
    pairs = [(y, s) for y, s in pairs if s is not None]
    tp = sum(y == 1 and s >= .5 for y,s in pairs)
    fp = sum(y == 0 and s >= .5 for y,s in pairs)
    pos = sum(y == 1 for y,s in pairs); neg = sum(y == 0 for y,s in pairs)
    return dict(n=len(pairs), tp=tp, fn=pos-tp, fp=fp, tn=neg-fp,
                accuracy=(tp+neg-fp)/len(pairs) if pairs else None,
                balanced=(tp/pos+(neg-fp)/neg)/2 if pos and neg else None)

clean = [r for r in rows if not r['label_conflict']]
def best_threshold(rs, fn):
    candidates = sorted({0.0, 1.000001} | {fn(r) for r in rs if fn(r) is not None})
    scored = []
    for threshold in candidates:
        pairs = [(r['folder_label'], fn(r)) for r in rs if fn(r) is not None]
        pos=sum(y==1 for y,s in pairs); neg=sum(y==0 for y,s in pairs)
        tp=sum(y==1 and s>=threshold for y,s in pairs); fp=sum(y==0 and s>=threshold for y,s in pairs)
        if pos and neg: scored.append(((tp/pos+(neg-fp)/neg)/2, -fp, threshold, tp, fp))
    ba, _, threshold, tp, fp = max(scored)
    return dict(threshold=threshold, balanced=ba, tp=tp, fp=fp)
pair_results=[]
pair_checks=('screen','swin','detectra','commfor','dima')
for first,second in itertools.combinations(pair_checks,2):
    for n in range(11):
        weight=n/10
        def pair_score(r, first=first, second=second, weight=weight):
            checks=by_hash[r['sha256']]['checks']
            return weight*checks[first]['score']+(1-weight)*checks[second]['score']
        pair_results.append({'first':first, 'second':second, 'first_weight':weight,
                             **best_threshold(clean,pair_score)})
best_pair=max(pair_results,key=lambda x:(x['balanced'],-x['fp']))
summary = {'dataset': {'total':len(rows), 'ai_folder':sum(r['folder_label'] for r in rows),
            'real_folder':sum(1-r['folder_label'] for r in rows), 'prior_exact_matches':sum(r['prior_label'] is not None for r in rows),
            'label_conflicts':sum(r['label_conflict'] for r in rows)},
           'metrics_all_folder_labels':{k:metrics(rows,fn) for k,fn in methods.items()},
           'metrics_excluding_conflicts':{k:metrics(clean,fn) for k,fn in methods.items()},
           'exploratory_thresholds_excluding_conflicts':{k:best_threshold(clean,fn) for k,fn in methods.items()},
           'exploratory_pair_search':{'candidate_weights':len(pair_results),'best':best_pair,'results':pair_results},
           'caveats':['Folder labels are assumed, not independently verified.', 'AI folder may include partial or whole-image generation.',
                     'Conflicting historical labels are excluded only from the non-conflict subset.',
                     'Method selection on this sample is exploratory; source-related images may remain.',
                     'Threshold 0.5 is an uncalibrated comparison, not the application final-disposition policy.',
                     'No labels or masks establish local-edit or face-swap ground truth.']}
(OUT / 'summary.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')

def pct(v): return 'Unavailable' if v is None else f'{100*v:.1f}%'
def esc(v): return html.escape(str(v), quote=True)
def table(rs):
    body=''
    for name,fn in methods.items():
        m=metrics(rs,fn)
        body += f"<tr><th>{esc(name)}</th><td>{m['tp']}/{m['tp']+m['fn']}</td><td>{m['fp']}/{m['fp']+m['tn']}</td><td>{pct(m['accuracy'])}</td><td>{pct(m['balanced'])}</td></tr>"
    return '<div class="scroll"><table><thead><tr><th>Method</th><th>AI flagged</th><th>Real flagged</th><th>Accuracy</th><th>Balanced accuracy</th></tr></thead><tbody>'+body+'</tbody></table></div>'

def threshold_table():
    body=''
    for name,fn in methods.items():
        m=best_threshold(clean,fn)
        body+=f"<tr><th>{esc(name)}</th><td>{m['threshold']:.6f}</td><td>{m['tp']}/9</td><td>{m['fp']}/2</td><td>{pct(m['balanced'])}</td></tr>"
    return '<div class="scroll"><table><thead><tr><th>Method</th><th>Selected cutoff</th><th>AI flagged</th><th>Real flagged</th><th>Balanced accuracy</th></tr></thead><tbody>'+body+'</tbody></table></div>'

cards=[]
for r in rows:
    b=by_hash[r['sha256']]; checks=b['checks']; conflict=r['label_conflict']
    def val(k): return pct(checks.get(k,{}).get('score'))
    def exhibit(k):
        x=checks[k]; path=x.get('overlay')
        return f"<figure><a href='{esc(path)}'><img loading='lazy' src='{esc(path)}' alt='{esc(k)} model response'></a><figcaption>{esc(k)} model response · {val(k)}<br>Not proof of an edit.</figcaption></figure>" if path else ''
    faces='; '.join(f"{esc(k)}: {val(k)}" if checks[k].get('score') is not None else f"{esc(k)}: {esc(checks[k].get('reason','unavailable'))}" for k in ('faces','sbi'))
    cred=credentials.get(r['sha256'],{})
    provenance = f"{esc(cred.get('summary','Not checked'))} Signature: {esc(cred.get('signature','unavailable'))}; binding: {esc(cred.get('binding','unavailable'))}; signer trust: {esc(cred.get('trust','unavailable'))}. {esc(cred.get('generatorSummary',''))}"
    status='Conflicting label: previous AI folder' if conflict else ('Same historical AI label; excluded from training' if r['prior_label'] is not None else 'No exact historical hash match')
    cards.append(f'''<article><div class="cardhead"><div><h3>{esc(r['name'])}</h3><p>Current folder: <b>{'AI' if r['folder_label'] else 'real'}</b> · {esc(status)}</p><code>{r['sha256']}</code></div><span class="badge {'warn' if conflict else ''}">{'Label conflict' if conflict else 'Folder label'}</span></div>
    <div class="case"><figure><img loading="lazy" src="{esc(b['preview'])}" alt="Image under examination"><figcaption>Input preview · {b['width']} × {b['height']}</figcaption></figure><div><h4>Whole-image screening</h4><p>Smaug {val('screen')} · SwinV2 {val('swin')} · Detectra {val('detectra')} · Community Forensics {val('commfor')} · dima806 {val('dima')}</p><p>W4 {pct(b['W4'])} · W1 {pct(b['W1'])} · App synthesis state: <b>{esc(b['synthesis_state'])}</b></p><p>Historical Approach 5 {pct(r['approach5'])} · CLIP head {pct(r['clip_head'])} · 50/50 blend {pct(r['approach5_clip_50_50'])}</p><h4>Localized edit / manipulation</h4><p>DinoLizer {val('generative')} · TruFor {val('tamper')} · MVSS-Net {val('mvss')}</p><h4>Face screening</h4><p>{faces}</p><h4>Content Credentials · offline</h4><p>{provenance}</p><p class="muted">Scores are model responses on different scales, not probabilities that a specific claim is true. No reference comparison or online source check was run. Online revocation was not checked.</p></div></div><details><summary>View diagnostic model response maps</summary><p>Colored areas show model response, not verified manipulated pixels or a known editing method.</p><div class="maps">{exhibit('generative')}{exhibit('tamper')}{exhibit('mvss')}</div></details></article>''')

page='''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>KalDrishti — Test folder research</title><style>
:root{font-family:system-ui,sans-serif;color:#172b49;background:#f2f6fc}body{max-width:1400px;margin:auto;padding:24px}h1{font-size:2rem}h1,h2,h3,h4{margin:0 0 .5rem}p{line-height:1.55}section,article{background:white;border:1px solid #d8e4f3;border-radius:14px;padding:20px;margin:18px 0;box-shadow:0 4px 16px #1b3c6b0a}.notice{background:#fff8e7;border-color:#edd498}.muted,figcaption{color:#526982;font-size:.9rem}.badge{border-radius:99px;background:#e5effd;padding:6px 12px;font-size:.8rem;white-space:nowrap}.warn{background:#fff0cc;color:#795100}.cardhead{display:flex;justify-content:space-between;gap:12px}.case{display:grid;grid-template-columns:minmax(180px,300px) 1fr;gap:22px;margin-top:18px}.case img{max-height:320px;width:100%;object-fit:contain;background:#edf2f8}.case figure,.maps figure{margin:0}.maps{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}.maps img{width:100%;height:200px;object-fit:contain;background:#edf2f8}table{border-collapse:collapse;width:100%;min-width:700px}td,th{text-align:left;border-bottom:1px solid #e3eaf4;padding:10px}.scroll{overflow:auto}code{font-size:.75rem;overflow-wrap:anywhere}summary{cursor:pointer;color:#2454b5;font-weight:600}@media(max-width:700px){.case{grid-template-columns:1fr}.maps{grid-template-columns:1fr}}
</style></head><body><header><p>LOCAL EXPERIMENT · 8 DECEMBER 2026</p><h1>Image screening: Test folder</h1><p>16 images · 9 AI-labelled · 7 real-labelled · ten installed image checks and two research methods</p></header>
<section class="notice"><h2>Read this before comparing scores</h2><p>Five files labelled real here are byte-identical to files previously labelled AI. Both labels are recorded below; neither is independently verified. The 11-image non-conflict subset has only two real-labelled images, so a single false alarm changes its specificity by 50 percentage points. Some AI-labelled images may be partially generated, so whole-image results must be interpreted accordingly.</p><p>The two research classifiers were fitted on 39 earlier sources after all six exact test overlaps were removed. Other related images or shared generators may still overlap. Results from this small sample are exploratory.</p></section>
<section><h2>Whole-image screening against current folder labels</h2><p>At a fixed 0.50 cutoff, shown only to compare raw model outputs. AI flagged is sensitivity count; real flagged is the false-alarm count. W4/W1 are raw blends, not the app's final decision when models disagree. These percentages do not measure face swaps or localized edits.</p>'''+table(rows)+'''<h3>Excluding the five conflicting labels</h3><p>Only 9 AI-labelled and 2 real-labelled files remain.</p>'''+table(clean)+'''</section><section class="notice"><h2>Exploratory threshold and combination search on those same 11 files</h2><p>These cutoffs were chosen using the same images used to calculate the scores below. This is an optimistic fit, not a validation result, and should not be used as an app default without a new independent test set.</p>'''+threshold_table()+f'''<p>We also searched {len(pair_results)} two-model weighting choices and their observed cutoffs. The best in-sample balanced accuracy was {pct(best_pair['balanced'])}: {best_pair['tp']}/9 AI images flagged and {best_pair['fp']}/2 real images flagged. This was no better than the best individual threshold and is subject to the same overfitting.</p>'''+'''</section><section><h2>How these checks differ</h2><p><b>Whole-image:</b> five detectors and two existing weighted combinations. <b>Approach 5:</b> logistic regression plus random forest using three model scores and seven noise, spectrum, texture and compression measurements; the 50/50 variant also uses a trained CLIP image-embedding head. <b>Localized edits:</b> DinoLizer, TruFor and MVSS-Net response maps. <b>Faces:</b> DFD-HR and SBI on detected faces.</p><p>Face and edit scores are reported as observations only: there are no verified face-swap labels, edited-region masks, or original references in this folder. Maps are model responses, not verified evidence of alteration.</p></section><h2>Individual images</h2>'''+''.join(cards)+'''<section><h2>Reproducibility</h2><p>Original bytes remained in their folders. Each record includes SHA-256. The research feature extractor and exact training exclusion are in <code>eval_music_approach5.py</code>; all raw outputs are in <code>per_file_results.json</code> and <code>approach5_external.json</code>. Models ran locally. The historical method was refitted without exact test hashes and uses its original MVSS preprocessing.</p></section></body></html>'''
(OUT / 'report.html').write_text(page, encoding='utf-8')
print(json.dumps(summary, indent=2))
