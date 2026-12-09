"""Fit whole-image fusers on prior Phase B Arena predictions."""
import itertools

import numpy as np
import pandas as pd
from scipy.special import logit
from sklearn.ensemble import ExtraTreesClassifier, RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.svm import SVC
from sklearn.preprocessing import RobustScaler
from sklearn.covariance import LedoitWolf
from scipy.special import expit

def arena_calibration(out, hashes, complete, data, metrics, trusted=None):
    source = out.parent/'all_image_cases/run_20261124_phase_b/predictions.csv'
    if not source.exists():
        return {'images':0,'recipes':{}}
    frame = pd.read_csv(source)
    frame = frame[(frame['case']=='Case W') & (frame.status=='VALID_EVALUATION') & ~frame.source_id.isin(hashes)]
    mapping = {'smaug_ai':'Smaug 3-crop','haywoodsloan_swinv2':'SwinV2','detectra_v1':'Detectra','gapl':'gapl'}
    mapping = {k:v for k,v in mapping.items() if v in data and np.isfinite(complete(v)).all()}
    pivot = frame[frame.method.isin(mapping)].pivot(index=['source_id','true_label'],
                                                   columns='method',values='continuous_score').dropna()
    truth = pivot.index.get_level_values('true_label').to_numpy(dtype=bool)
    recipes = {}
    operating_points = {}
    for model, display in mapping.items():
        training = pivot[model].to_numpy()
        testing = complete(display)
        thresholds = np.r_[np.unique(training),np.nextafter(np.max(training),np.inf)]
        flags = training[:,None]>=thresholds
        ai_fraction=flags[truth].mean(0)
        real_fraction=flags[~truth].mean(0)
        for budget in (.01,.025,.05,.1,.2):
            safe_high=np.flatnonzero(real_fraction<=budget)
            high=thresholds[safe_high[np.argmax(ai_fraction[safe_high])]]
            safe_low=np.flatnonzero((1-ai_fraction<=budget) & (thresholds<=high))
            low=thresholds[safe_low[np.argmax(1-real_fraction[safe_low])]]
            raised=testing>=high
            if trusted is not None:
                raised|=trusted
            cleared=(testing<low) & ~raised
            ai_decisions=metrics(raised)
            authentic_decisions=metrics(~cleared)
            operating_points[f'{display} · {budget:.1%} budget']={
                'low':float(low),'high':float(high),'ai_caught':ai_decisions['tp'],'real_flagged':ai_decisions['fp'],
                'ai_cleared':authentic_decisions['fn'],'real_cleared':authentic_decisions['tn'],
                'review':int(np.sum(~(raised|cleared)))}
    def as_logits(a):
        return logit(np.clip(a,1e-6,1-1e-6))
    for size in range(1,len(mapping)+1):
        for subset in itertools.combinations(mapping,size):
            tr = pivot[list(subset)].to_numpy()
            te = np.column_stack([complete(mapping[s]) for s in subset])
            names = ' + '.join(mapping[s] for s in subset)
            for kind, aggregate in {'mean':lambda a:a.mean(1),'max':lambda a:a.max(1),
                                    'logit mean':lambda a:as_logits(a).mean(1)}.items():
                train_score, test_score = aggregate(tr), aggregate(te)
                cutoffs = np.r_[np.unique(train_score),np.nextafter(np.max(train_score),np.inf)]
                flags = train_score[:,None]>=cutoffs
                recall = flags[truth].mean(0)
                fpr = flags[~truth].mean(0)
                cutoff = cutoffs[np.lexsort((fpr, -(recall-fpr)))[0]]
                decisions=test_score>=cutoff
                recipes[f'{kind} · {names}'] = {**metrics(decisions),'threshold':float(cutoff)}
                if trusted is not None:
                    recipes[f'{kind} · {names} + trusted AI creation credential'] = {
                        **metrics(decisions | trusted),'threshold':float(cutoff)}
            if size < 2:
                continue
            scaler = StandardScaler().fit(as_logits(tr))
            x_train, x_test = scaler.transform(as_logits(tr)), scaler.transform(as_logits(te))
            learners = {
                'logistic C=.05':LogisticRegression(C=.05,class_weight='balanced'),
                'logistic C=1':LogisticRegression(C=1,class_weight='balanced'),
                'logistic C=10':LogisticRegression(C=10,class_weight='balanced'),
                'RBF SVM':SVC(C=1,class_weight='balanced'),
                'random forest':RandomForestClassifier(n_estimators=100,max_depth=4,class_weight='balanced',random_state=42),
                'extra trees':ExtraTreesClassifier(n_estimators=100,max_depth=5,class_weight='balanced',random_state=42),
            }
            for label, model in learners.items():
                recipes[f'{label} · {names}'] = metrics(model.fit(x_train,truth).predict(x_test))
    return {'images':len(pivot),'recipes':recipes,'operating_points':operating_points}

def historical_forensics(out, native, metrics):
    """Probe physical and patch techniques using only earlier sources for fitting."""
    from extract_screening_spike import patch_features
    path = out.parent/'screening_research_spike_20261123'
    if not (path/'features.csv').exists():
        return {'sources':0,'recipes':{}}
    earlier = pd.read_csv(path/'features.csv')
    custom = pd.read_json(out.parent/'music_test_20261208/approach5_external.json',typ='series')
    by_hash = {r['sha256']:r for r in custom['records']}
    earlier = earlier[~earlier.source.isin(by_hash)].copy()
    geometric = ['hf_energy_ratio','noise_cv','kurtosis','ela_max','ela_mean','bac_h','glcm_energy','cfa_energy']
    detector = ['score_haywoodsloan_swinv2','score_detectra_v1','score_mvss_net']
    patch = [k for k in earlier if k.startswith('patch_')]
    latest = pd.DataFrame([{**by_hash[r['sha256']],**patch_features(r['path'])} for r in native])
    recipes = {}
    native_train = earlier[earlier.view=='native']
    for population,train in [('native',native_train),('paired resize/JPEG views',earlier)]:
        labels = train.label.to_numpy()
        weights = 1 / train.source.map(train.source.value_counts()).to_numpy()
        for technique,columns in [('physical',geometric),('patch residual and spectral',patch),
                                  ('patch without phase',[c for c in patch if not c.endswith('_phase')]),
                                  ('forensic score and measurements',detector+geometric),
                                  ('all forensic measurements',detector+geometric+patch)]:
            x1,x2=train[columns].to_numpy(float),latest[columns].to_numpy(float)
            if not (np.isfinite(x1).all() and np.isfinite(x2).all()):
                continue
            normalizer = RobustScaler().fit(x1)
            x1,x2 = np.clip(normalizer.transform(x1),-8,8),np.clip(normalizer.transform(x2),-8,8)
            if technique.startswith('patch'):
                reference=LedoitWolf().fit(x1[labels==0])
                normal=np.log1p(reference.mahalanobis(x1[labels==0]))
                test=np.log1p(reference.mahalanobis(x2))
                for q in (.75,.85,.90,.95):
                    scores=expit((test-np.quantile(normal,q))/(normal.std()+.1))
                    recipes[f'{population} · {technique} · real-only q={q:g}']=metrics(scores>=.5)
            for c in (.01,.05,.25,1,4,16):
                reg=LogisticRegression(C=c,class_weight='balanced',random_state=42)
                reg.fit(x1,labels,sample_weight=weights)
                recipes[f'{population} · {technique} · logistic C={c:g}']=metrics(reg.predict(x2))
            for depth in (2,4,6):
                forest=RandomForestClassifier(n_estimators=100,max_depth=depth,class_weight='balanced',random_state=42)
                forest.fit(x1,labels,sample_weight=weights)
                recipes[f'{population} · {technique} · forest depth {depth}']=metrics(forest.predict(x2))
    return {'sources':int(earlier.source.nunique()),'recipes':recipes}
