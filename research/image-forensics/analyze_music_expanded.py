"""Compare fixed and tuned screening recipes against the current folder labels."""
import csv
import html
import itertools
import json
from pathlib import Path

import numpy as np
from scipy.special import expit, logit
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.metrics import roc_auc_score

from run_music_expanded import OUT, VIEWS, digest
from music_historical_calibration import arena_calibration, historical_forensics

def read(name, default=None):
    path = OUT / f'{name}.json'
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else default

views = read('views')
base = read('per_file_results')
native = [r for r in views if r['view']=='native']
hashes = [r['sha256'] for r in native]
y = np.array([r['y_true'] for r in native],dtype=bool)
assert len(native)==16 and all(digest(Path(r['path']))==r['sha256'] for r in native)
by_hash = {r['sha256']:r for r in base['records']}
check_specs = {
    'screen':('Smaug 3-crop','whole'),'swin':('SwinV2','whole'),'detectra':('Detectra','whole'),
    'commfor':('Community Forensics','whole'),'dima':('dima806','whole'),
    'generative':('DinoLizer','local'),'tamper':('TruFor','tamper'),'mvss':('MVSS-Net','tamper'),
    'faces':('DFD-HR','face'),'sbi':('SBI (app)','face'),
}
data = {name:{'scope':scope,'scores':{h:r['checks'][key]['score'] for h,r in by_hash.items()
                if r['checks'][key].get('score') is not None}} for key,(name,scope) in check_specs.items()}
data.update(read('extras',{}))
data.pop('fsd',None)
data.update(read('fsd_native',{}))
for face in ('sbi_detector','efficientnet_ffpp','xception_ffpp','mesonet4'):
    if face in data:
        data[f'{face} (full-frame control)']=data.pop(face)
        data[f'{face} (full-frame control)']['scope']='face input control'
data.update(read('face_crops',{}))
center=read('smaug_center')
if center:
    data['smaug_ai_fast']=center
for p in sorted(OUT.glob('phase_*.json')):
    data[p.stem.removeprefix('phase_')] = read(p.stem)
vision = read('vision',[])+read('vision_variants',[])
groups = {}
for row in vision:
    key=f"Qwen {row['prompt']} T={row['temperature']} seed={row['seed']}"
    if key not in groups:
        groups[key]=dict(scope='whole',scores={},errors={})
    if 'answer' in row:
        groups[key]['scores'][row['sha256']]=float(row['answer']['ai_score'])
    else:
        groups[key]['errors'][row['sha256']]=row['error']
historical = OUT.parent/'music_test_20261208'/'approach5_external.json'
for method,name in [('approach5','Approach 5'),('clip_head','CLIP head'),('approach5_clip_50_50','Approach 5 + CLIP')]:
    prior = json.loads(historical.read_text(encoding='utf-8'))['records']
    data[name]=dict(scope='whole',scores={r['sha256']:r[method] for r in prior})

def metrics(pred, truth=y):
    pred=np.asarray(pred,dtype=bool)
    tp=int(np.sum(pred & truth)); fp=int(np.sum(pred & ~truth))
    fn=int(truth.sum())-tp; tn=int((~truth).sum())-fp
    return dict(tp=tp,fp=fp,fn=fn,tn=tn,accuracy=(tp+tn)/len(truth),
                balanced_accuracy=(tp/(tp+fn)+tn/(tn+fp))/2 if (tp+fn)*(tn+fp) else None)

def complete(name, view='native'):
    by_source={r['source_sha256']:data[name]['scores'].get(r['sha256']) for r in views if r['view']==view}
    return np.array([by_source.get(h,np.nan) if by_source.get(h) is not None else np.nan for h in hashes])

coverage={}
for name, entry in data.items():
    coverage[name]={'scope':entry['scope'],'views_scored':len(entry['scores']),
                    'native_scored':sum(h in entry['scores'] for h in hashes),
                    'device':entry.get('device'),'attempts':entry.get('attempts',[]),
                    'note':entry.get('note',''),'input_long_edge_cap':entry.get('input_long_edge_cap'),
                    'checkpoint_sha256':entry.get('checkpoint_sha256')}

fixed={}
for name,entry in {**data,**groups}.items():
    if entry['scope']!='whole' or not all(h in entry['scores'] for h in hashes):
        continue
    s=np.array([entry['scores'][h] for h in hashes])
    fixed[name]={**metrics(s>=.5),'auc':float(roc_auc_score(y,s))}
w4=.7*complete('Smaug 3-crop')+.3*complete('SwinV2')
w1=(complete('SwinV2')+complete('Detectra')+complete('Community Forensics'))/6+.5*complete('dima806')
fixed['W4']={**metrics(w4>=.5),'auc':float(roc_auc_score(y,w4))}
fixed['W1']={**metrics(w1>=.5),'auc':float(roc_auc_score(y,w1))}

# Search every nonempty subset of complete, distinct detector configurations.
# Test unequal weights up to four members in eighth-point increments.
names=[name for name,d in data.items() if d['scope']=='whole'
       and name not in {'Approach 5','CLIP head','Approach 5 + CLIP'}
       and np.isfinite(complete(name)).all()]
stack = np.stack([complete(n) for n in names])
logits = logit(np.clip(stack,1e-6,1-1e-6))
recipes, scores = [], []
def add(name,value):
    recipes.append(name)
    scores.append(np.asarray(value,dtype=np.float32))

temperatures=(.125,.25,.5,.75,1,1.5,2,3,5,8)
for size in range(1,len(names)+1):
    for indices in itertools.combinations(range(len(names)), size):
        ids=list(indices)
        parts=' + '.join(names[i] for i in ids)
        values=stack[ids]
        add('mean · '+parts,values.mean(0))
        if size < 2:
            continue
        for family,func in [('median',np.median),('min',np.min),('max',np.max)]:
            add(f'{family} · {parts}',func(values,axis=0))
        for temp in temperatures:
            add(f'probability mean T={temp:g} · {parts}',expit(logits[ids]/temp).mean(0))
        add(f'logit mean · {parts}',expit(logits[ids].mean(0)))
        add(f'vote fraction · {parts}',(values>=.5).mean(0))
        if size<=4:
            for cuts in itertools.combinations(range(1,8),size-1):
                weight=tuple(b-a for a,b in itertools.pairwise((0,*cuts,8)))
                if len(set(weight))>1:
                    add(f'weights {weight}/8 · {parts}',np.average(values,axis=0,weights=weight))
        if size==2:
            for t1,t2 in itertools.product(temperatures,repeat=2):
                if t1==t2:
                    continue
                a,b=expit(logits[ids]/np.array([[t1],[t2]]))
                for first_weight in (.25,.5,.75):
                    add(f'T=({t1:g},{t2:g}) weight={first_weight:g} · {parts}',first_weight*a+(1-first_weight)*b)

# View-selection rules carry no labels. For subset enumeration, the original
# images stay paired with their own derivatives across every fold.
view_sets = {'all':VIEWS,'recompression':('native','jpeg90','jpeg60'),
             'crops':('native','center80','left80','right80'),
             'resize':('native','mobile768','small384')}
view_pool={}
for group, selected in view_sets.items():
    for name in names:
        values=np.stack([complete(name,v) for v in selected])
        if not np.isfinite(values).all():
            continue
        for agg,fn in [('mean',np.mean),('median',np.median),('max',np.max),('min',np.min)]:
            key=f'{group} {agg} · {name}'
            view_pool[key]=fn(values,axis=0)
            add(key,view_pool[key])
    candidates=[(k,s) for k,s in view_pool.items() if k.startswith(group+' mean · ')]
    for size in range(2,len(candidates)+1):
        for selection in itertools.combinations(candidates,size):
            add(f'{group} · view+model mean · '+' + '.join(k.split(' · ')[1] for k,s in selection),
                np.stack([s for k,s in selection]).mean(0))
complete_vision={name:np.array([d['scores'][h] for h in hashes]) for name,d in groups.items()
                 if all(h in d['scores'] for h in hashes)}
if complete_vision:
    complete_vision['Qwen mean over complete settings']=np.stack(list(complete_vision.values())).mean(0)
for name,value in complete_vision.items():
    add(name,value)
    uncertain={r['sha256'] for r in vision if 'answer' in r and r['answer']['assessment']=='uncertain'
               and f"Qwen {r['prompt']} T={r['temperature']} seed={r['seed']}"==name}
    for detector,screen in [('W4',w4),('W1',w1),*zip(names,stack)]:
        for weight in (.1,.25,.5,.75,.9):
            merged=weight*value+(1-weight)*screen
            add(f'{name} weight {weight:g} + {detector}',merged)
            if 0<len(uncertain)<len(y):
                add(f'{name} weight {weight:g} when decided + {detector}',
                    np.where(np.isin(hashes,list(uncertain)),screen,merged))

credential_file=OUT.parent/'music_test_20261208/credentials.json'
credentials=json.loads(credential_file.read_text(encoding='utf-8')) if credential_file.exists() else []
supported={r['sha256'] for r in credentials if r.get('trust')=='trusted' and r.get('signature')=='validated'
           and r.get('binding')=='matched' and 'trusted action claim' in r.get('generatorSummary','')}
for name in ('Approach 5','CLIP head','Approach 5 + CLIP'):
    add(name,complete(name))
add('W4',w4)
add('W1',w1)
if supported:
    trusted_claim=np.isin(hashes,list(supported))
    for recipe,value in list(zip(recipes,scores)):
        add(f'{recipe} + trusted AI creation credential',np.where(trusted_claim,1,value))

# Enumerate all distinct score boundaries on training rows. Ties prefer
# fewer training false alarms, then a cutoff closest to 0.5.
score_matrix=np.stack(scores)
def select_threshold(train):
    training=score_matrix[:,train]
    sorted_scores=np.sort(training,axis=1)
    midpoint=(sorted_scores[:,1:]+sorted_scores[:,:-1])/2
    cutoffs=np.column_stack([training,midpoint,np.full(len(training),1.00001),np.full(len(training),.5)])
    predictions=training[:,None,:]>=cutoffs[:,:,None]
    truth=y[train]
    tp=predictions[:,:,truth].sum(axis=2)
    fp=predictions[:,:,~truth].sum(axis=2)
    objective=tp*(~truth).sum() - fp*truth.sum()
    priority=objective*100 - fp*2 - np.abs(cutoffs-.5)
    indices=priority.argmax(1)
    i=np.arange(len(training))
    return cutoffs[i,indices],objective[i,indices],fp[i,indices]

full=np.arange(len(y))
threshold, grid, fp = select_threshold(full)
ranking=np.lexsort((np.arange(len(grid)),fp,-grid))
heldout=np.zeros(len(y),dtype=bool)
heldout_recipe=[]
heldout_by_recipe=np.zeros_like(score_matrix,dtype=bool)
for test in full:
    threshold_fold, train_grid, train_fp=select_threshold(full[full!=test])
    decisions=score_matrix[:,test]>=threshold_fold
    best=np.lexsort((np.arange(len(train_grid)),train_fp,-train_grid))[0]
    heldout[test]=decisions[best]
    heldout_by_recipe[:,test]=decisions
    heldout_recipe.append(dict(image=native[test]['filename'],recipe=recipes[best],
                              threshold=float(threshold_fold[best]),prediction=int(decisions[best])))

batch=np.array([i for i in full if native[i]['filename'].startswith('WhatsApp Image 2026-12-04')])
batch_predictions=heldout.copy()
if len(batch):
    fold_cutoffs, fold_objective, fold_fp=select_threshold(np.setdiff1d(full,batch))
    selected=np.lexsort((np.arange(len(fold_objective)),fold_fp,-fold_objective))[0]
    batch_predictions[batch]=score_matrix[selected,batch]>=fold_cutoffs[selected]

# Train regularized fusers inside each outer fold. The penalty grid is
# evaluated as a family without using the held-out image during training.
stacking={}
designs={'native detectors':logits.T}
for group in view_sets:
    entries=[v for k,v in view_pool.items() if k.startswith(group+' mean · ')]
    if entries:
        designs[f'{group} pooled detectors']=logit(np.clip(np.stack(entries).T,1e-6,1-1e-6))
for name,x in designs.items():
    for penalty in (.001,.01,.05,.1,.25,1,4,16,64):
        predicted=[]
        for test in full:
            train=full[full!=test]
            scaler=StandardScaler().fit(x[train])
            model=LogisticRegression(C=penalty,class_weight='balanced',random_state=42)
            model.fit(scaler.transform(x[train]),y[train])
            predicted.append(model.predict_proba(scaler.transform(x[[test]]))[0,1])
        desc=f'Logistic regression · {name} · C={penalty:g}'
        stacking[desc]={**metrics(np.array(predicted)>=.5),'auc':float(roc_auc_score(y,predicted))}

def tuning_row(i):
    result=metrics(score_matrix[i]>=threshold[i])
    return dict(recipe=recipes[i],threshold=float(threshold[i]),**result,
                same_recipe_loo=metrics(heldout_by_recipe[i]))

stress={}
for name in names:
    stress[name]={v:metrics(complete(name,v)>=.5) for v in VIEWS if np.isfinite(complete(name,v)).all()}
arena=arena_calibration(OUT,hashes,complete,data,metrics,np.isin(hashes,list(supported)) if supported else None)
physical=historical_forensics(OUT,native,metrics)
arena_smaug=arena['recipes'].get('mean · Smaug 3-crop')
if arena_smaug:
    stress[f"Smaug 3-crop with Arena cutoff {arena_smaug['threshold']:.5f}"]={
        v:metrics(complete('Smaug 3-crop',v)>=arena_smaug['threshold']) for v in VIEWS}
stress['W4 fixed 0.50']={v:metrics(.7*complete('Smaug 3-crop',v)+.3*complete('SwinV2',v)>=.5) for v in VIEWS}
scorefile=OUT/'all_recipes.csv'
with scorefile.open('w',encoding='utf-8',newline='') as file:
    writer=csv.writer(file)
    writer.writerow(['recipe','fitted_threshold','fitted_accuracy','fitted_balanced_accuracy','ai_caught','real_flagged',
                     'fixed_0.50_balanced_accuracy','held_out_threshold_balanced_accuracy'])
    for i in ranking:
        scores_at_threshold=metrics(score_matrix[i]>=threshold[i])
        writer.writerow([recipes[i],float(threshold[i]),scores_at_threshold['accuracy'],scores_at_threshold['balanced_accuracy'],
                         scores_at_threshold['tp'],scores_at_threshold['fp'],metrics(score_matrix[i]>=.5)['balanced_accuracy'],
                         metrics(heldout_by_recipe[i])['balanced_accuracy']])

best_index=ranking[0]
report=dict(images=len(y),total_views=len(views),recipes=len(recipes),whole_subset_models=names,
            distinct_score_vectors=int(len(np.unique(score_matrix,axis=0))),
            threshold_evaluations=len(recipes)*(2*len(y)+1),
            qwen_calls=len(vision),qwen_completed=sum('answer' in r for r in vision),
            credential_supported_images=len(set(hashes)&supported),
            fixed=fixed,top_fitted=[tuning_row(i) for i in ranking[:25]],
            heldout_selector={**metrics(heldout),'folds':heldout_recipe},
            heldout_batch_selector=metrics(batch_predictions),historical_training=arena,
            historical_forensic_training=physical,
            stacking=stacking,coverage=coverage,stress=stress,
            per_image=[dict(name=r['filename'],label=r['ground_truth'],sha256=r['sha256'],
                            fitted_score=float(score_matrix[best_index,i]),
                            fitted_prediction=int(score_matrix[best_index,i]>=threshold[best_index]),
                            heldout_prediction=int(heldout[i])) for i,r in enumerate(native)])
vision_dispositions={}
for name,entry in groups.items():
    answers=[r for r in vision if 'answer' in r and
             f"Qwen {r['prompt']} T={r['temperature']} seed={r['seed']}"==name]
    decisions={r['sha256']:r['answer']['assessment'] for r in answers}
    decided=np.array([decisions.get(h) in {'ai','real'} for h in hashes])
    predictions=np.array([decisions.get(h)=='ai' for h in hashes])
    vision_dispositions[name]={'valid':len(answers),'decided':int(decided.sum()),
        'uncertain':sum(v=='uncertain' for v in decisions.values()),
        'ai_caught':int((predictions & y).sum()),'real_flagged':int((predictions & ~y).sum()),
        'correct_decided':int(((predictions==y) & decided).sum())}
report['vision_dispositions']=vision_dispositions
(OUT/'expanded_summary.json').write_text(json.dumps(report,indent=2),encoding='utf-8')

def esc(value):
    return html.escape(str(value),quote=True)
def line(name,row):
    return f"<tr><th>{esc(name)}</th><td>{row['tp']}/9</td><td>{row['fp']}/7</td><td>{row['accuracy']:.1%}</td><td>{row['balanced_accuracy']:.1%}</td></tr>"
def table(rows):
    return '<div class="scroll"><table><thead><tr><th>Experiment</th><th>AI caught</th><th>Real flagged</th><th>Accuracy</th><th>Balanced accuracy</th></tr></thead><tbody>'+''.join(line(name,row) for name,row in rows)+'</tbody></table></div>'
def sorted_metrics(values):
    return sorted(values.items(),key=lambda m:(-m[1]['balanced_accuracy'],m[1]['fp']))
def notes(coverage_entry):
    text=[a['reason'] for a in coverage_entry['attempts']]
    if coverage_entry['note']:
        text.append(coverage_entry['note'])
    if coverage_entry['input_long_edge_cap']:
        text.append(f"Working long edge capped at {coverage_entry['input_long_edge_cap']} px.")
    return esc(' '.join(text))

pages=['''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>KalDrishti expanded image benchmark</title><style>
body{font:16px system-ui;color:#17283b;background:#f0f4fa;max-width:1150px;margin:0 auto;padding:28px}
section{background:white;border:1px solid #d6dfec;border-radius:12px;margin:18px 0;padding:20px}table{border-collapse:collapse;width:100%;min-width:580px}th,td{text-align:left;padding:8px;border-bottom:1px solid #e5ebf3}a{color:#2155a2}
.scroll{overflow:auto}.card{display:grid;grid-template-columns:minmax(150px,230px) 1fr;gap:20px}.card img{width:100%;max-height:230px;object-fit:contain;background:#edf1f6}summary{cursor:pointer;color:#2155a2}code{overflow-wrap:anywhere}
@media(max-width:640px){body{padding:14px}.card{grid-template-columns:1fr}}</style></head><body>''',
f'<h1>KalDrishti expanded image benchmark</h1><p>{len(y)} originals · {len(views)} views · {len(recipes):,} tested recipes · {report["distinct_score_vectors"]:,} distinct score vectors · {report["qwen_completed"]}/{len(vision)} valid vision responses</p>',
'<p>Current folder labels are the scoring reference for all 16 images. The image views are repeated measurements. Their folder labels do not specify the location or editing method, so edit and face models are shown as observations.</p>',
'<p><a href="all_recipes.csv">All screening recipes</a> · <a href="expanded_summary.json">Full results and coverage</a> · <a href="per_file_results.json">Raw app detector outputs</a></p>',
'<section><h2>What to compare first</h2>'+table([('Current W4 raw blend at 0.50',fixed['W4']),('Best fit on the full folder',report['top_fitted'][0]),
('Recipe selection with one original held out',report['heldout_selector']),('Recipe selection with 4 December batch held together',report['heldout_batch_selector'])])+'</section>',
'<section><h2>Fixed cutoff of 0.50</h2>'+table(sorted_metrics(fixed))+'</section>',
'<section><h2>Vision model settings</h2><p>Decision counts use the model’s AI, real, or uncertain labels. The fixed-cutoff table uses its numeric score.</p><div class="scroll"><table><thead><tr><th>Setting</th><th>Valid</th><th>Uncertain</th><th>Correct / decided</th><th>AI caught</th><th>Real flagged</th></tr></thead><tbody>'+
''.join(f"<tr><th>{esc(k)}</th><td>{v['valid']}/16</td><td>{v['uncertain']}</td><td>{v['correct_decided']}/{v['decided']}</td><td>{v['ai_caught']}/9</td><td>{v['real_flagged']}/7</td></tr>" for k,v in vision_dispositions.items())+'</tbody></table></div></section>',
'<section><h2>Best fit on these images</h2><p>These recipe choices and cutoffs used the full folder.</p>'+table([(r['recipe']+f" · cutoff {r['threshold']:.5f}",r) for r in report['top_fitted'][:10]])+'</section>',
'<section><h2>Holdout results</h2><p>Each held-out image and its derived views were excluded from recipe and cutoff selection. The batch check also keeps the five 4 December WhatsApp images together. The best stacking rows are exploratory comparisons across the same folds.</p>'+table([('Select recipe and cutoff within each fold',report['heldout_selector']),('Keep 4 December batch together',report['heldout_batch_selector']),*sorted_metrics(stacking)[:8]])+'</section>',
f'<section><h2>Calibrated on the earlier Arena benchmark</h2><p>{arena["images"]:,} earlier images supplied the fitting scores. Exact test hashes were removed from fitting. Rows are ranked by performance on the current folder.</p>'+table(sorted_metrics(arena['recipes'])[:12])+'</section>',
'<section><h2>Options with a review band</h2><p>Two cutoffs were fitted on Arena scores under each stated error budget. The target folder shows how often the resulting rule flags, clears, or sends the image to review. A trusted generation action is counted as a flag.</p><div class="scroll"><table><thead><tr><th>Detector and Arena budget</th><th>AI flagged</th><th>Real flagged</th><th>AI cleared</th><th>Real cleared</th><th>Review</th></tr></thead><tbody>'+
''.join(f"<tr><th>{esc(k)}</th><td>{v['ai_caught']}/9</td><td>{v['real_flagged']}/7</td><td>{v['ai_cleared']}/9</td><td>{v['real_cleared']}/7</td><td>{v['review']}/16</td></tr>" for k,v in arena.get('operating_points',{}).items())+'</tbody></table></div></section>',
f'<section><h2>Training with physical and patch measurements</h2><p>Fitted on {physical["sources"]} earlier sources. The experiments cover residual noise, Fourier energy, compression, patch texture, detector outputs, and authentic-photo anomaly scoring. Exact test hashes were removed. Rows are ranked on the current folder.</p>'+table(sorted_metrics(physical['recipes'])[:12])+'</section>',
'<section><h2>Coverage</h2><table><thead><tr><th>Model</th><th>Scope</th><th>Originals scored</th><th>All views scored</th><th>Notes</th></tr></thead><tbody>'+
''.join(f"<tr><th>{esc(k)}</th><td>{v['scope']}</td><td>{v['native_scored']}/16</td><td>{v['views_scored']}</td><td>{notes(v)}</td></tr>" for k,v in coverage.items())+'</tbody></table></section>',
'<section><h2>Image perturbations</h2><p>Balanced accuracy at 0.50 unless another cutoff is shown. Credential claims apply to the original file. A blank means the complete condition was unavailable.</p><div class="scroll"><table><thead><tr><th>Model</th>'+
''.join(f'<th>{v}</th>' for v in VIEWS)+'</tr></thead><tbody>'+''.join('<tr><th>'+esc(k)+'</th>'+''.join(f'<td>{vv[v]["balanced_accuracy"]:.1%}</td>' if v in vv else '<td>—</td>' for v in VIEWS)+'</tr>' for k,vv in stress.items())+'</tbody></table></div></section>',
'<h2>Per-image results</h2>']
for i,r in enumerate(native):
    b=by_hash[r['sha256']]
    raw=' · '.join(f'{esc(k)} {d["scores"][r["sha256"]]:.3f}' for k,d in data.items() if r['sha256'] in d['scores'])
    maps=' · '.join(f'<a href="{esc(check["overlay"])}">{esc(key)} response map</a>' for key,check in b['checks'].items() if check.get('overlay'))
    visual=''.join(f'<li>{esc(result["prompt"])} · T={result["temperature"]} · seed {result["seed"]} · {esc(result["answer"]["assessment"])} · {float(result["answer"]["ai_score"]):.2f}<br>{esc(result["answer"]["reason"])}</li>'
                   for result in vision if result['sha256']==r['sha256'] and 'answer' in result)
    provenance=next((c for c in credentials if c['sha256']==r['sha256']),{})
    pages.append(f'<section class="card"><img src="{esc(b["preview"])}" loading="lazy" alt="Input image"><div><h3>{esc(r["filename"])}</h3>'
                 f'<p>Folder label <b>{r["ground_truth"]}</b> · held-out selection <b>{"ai" if heldout[i] else "real"}</b> · '
                 f'best fitted score {score_matrix[best_index,i]:.3f}</p><details><summary>Raw model scores and diagnostic maps</summary>'
                 f'<p>{raw}</p><p>{maps}</p><p>{esc(provenance.get("summary","Credential result unavailable"))} {esc(provenance.get("generatorSummary",""))}</p><code>{r["sha256"]}</code></details>'
                 f'<details><summary>Vision model observations</summary><ul>{visual}</ul></details></div></section>')
pages.append(r'''<section><h2>Reproduce this run</h2><p>From <code>D:\KalDrishti\model_testing_and_scoring</code> using Python 3.12, the existing model directories, and the original image folder:</p><pre>py -3.12 run_music_expanded.py prepare
py -3.12 run_music_expanded.py app
&amp; .\.local\venvs\smaug\Scripts\python.exe run_music_expanded.py smaug_center
py -3.12 score_music_expanded.py gapl
py -3.12 score_music_expanded.py maskclip
py -3.12 score_music_expanded.py relayformer
py -3.12 score_music_expanded.py fsfm
py -3.12 score_music_expanded.py extras
py -3.12 score_music_expanded.py face_crops
py -3.12 score_music_expanded.py vision
py -3.12 score_music_expanded.py vision_variants
py -3.12 score_music_expanded.py fsd_native
py -3.12 analyze_music_expanded.py</pre><p>The vision stage uses local Ollama. The prior Approach 5, CLIP, and Content Credentials outputs are reused by SHA-256. Score maps show diagnostic model responses.</p></section>''')
(OUT/'report.html').write_text('\n'.join(pages)+'</body></html>',encoding='utf-8')
print(json.dumps({k:report[k] for k in ('images','total_views','recipes','qwen_calls','qwen_completed')},indent=2))
print('Best fixed',sorted_metrics(fixed)[:3])
print('Best fitted',report['top_fitted'][0])
print('Held out',metrics(heldout))
print('Best stacking',sorted_metrics(stacking)[:3])
