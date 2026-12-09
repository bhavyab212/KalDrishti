"""Compare local screening methods with source-level outer and inner validation."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"
os.environ["MKL_NUM_THREADS"] = "1"

import numpy as np
import pandas as pd
from scipy.special import expit, logit, ndtri
from sklearn.covariance import LedoitWolf
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.model_selection import LeaveOneGroupOut, StratifiedGroupKFold
from sklearn.preprocessing import RobustScaler, StandardScaler
from sklearn.svm import SVC

APP5 = ["score_haywoodsloan_swinv2", "score_detectra_v1", "score_mvss_net",
        "hf_energy_ratio", "noise_cv", "kurtosis", "ela_max", "ela_mean", "bac_h", "glcm_energy"]
CORE = APP5[:3]
GLOBALS = ["hf_energy_ratio", "noise_cv", "kurtosis", "noise_var_est", "cfa_energy",
           "ela_mean", "ela_max", "bac_h", "glcm_homo", "glcm_energy"]
VIEWS = ["native", "jpeg60", "mobile768q70", "thumb256q80"]
EPS = 1e-5
EXTERNAL = ("openfake", "metaproof")


def robust_x(data):
    x = data.to_numpy(dtype=float).copy()
    for i, name in enumerate(data.columns):
        if name.startswith("score_"):
            x[:, i] = logit(np.clip(x[:, i], EPS, 1-EPS))
        elif name in GLOBALS and name not in {"glcm_homo", "bac_h"}:
            x[:, i] = np.log(np.maximum(x[:, i], 1e-9))
    return x


def gauss_rank(train, test):
    columns = []
    for basis, sample in zip(train.T, test.T):
        basis = np.sort(basis)
        lo = np.searchsorted(basis, sample, side="left")
        hi = np.searchsorted(basis, sample, side="right")
        columns.append(ndtri((0.5*(lo+hi)+0.5)/(len(basis)+1)))
    return np.stack(columns, axis=1)


def summarize(y, score, pred):
    tp = int(np.sum((y == 1) & pred))
    fp = int(np.sum((y == 0) & pred))
    pos, neg = int(y.sum()), int(len(y)-y.sum())
    recall, specificity = tp/pos, (neg-fp)/neg
    return {
        "n": len(y), "tp": tp, "fp": fp, "fn": pos-tp, "tn": neg-fp,
        "ba": .5*(recall+specificity), "acc": (tp+neg-fp)/len(y),
        "recall": recall, "fpr": fp/neg, "auc": roc_auc_score(y, score),
        "ap": average_precision_score(y, score),
    }


class Benchmark:
    def __init__(self, frame, embeddings, similarity_grouped):
        self.frame = frame
        self.y = frame.label.to_numpy()
        self.group = frame.source.to_numpy()
        self.view = frame.view.to_numpy()
        self.native = self.view == "native"
        self.quality = (frame.long_side.to_numpy() < 500) | (frame.qmean.to_numpy() >= 28)
        self.embeddings = embeddings
        self.split_group = self.group.copy()
        if similarity_grouped:
            sources = self.group[self.native]
            vectors = self.embeddings[self.native]
            similarity = vectors @ vectors.T
            for i, j in zip(*np.where(np.tril(similarity >= .90, k=-1))):
                left = self.split_group[np.flatnonzero(self.group==sources[i])[0]]
                right = self.split_group[np.flatnonzero(self.group==sources[j])[0]]
                self.split_group[self.split_group==left] = right
        self.scorecols = [col for col in frame if col.startswith("score_")]
        external = [f"score_{model}" for model in EXTERNAL if f"score_{model}" in frame]
        self.scorecols = [col for col in self.scorecols if col not in external]
        self.external = external
        self.patchcols = [col for col in frame if col.startswith("patch_")]
        self.phasecols = [col for col in self.patchcols if col.endswith("_phase")]
        self.designs = {
            "scores": self.scorecols,
            "global": GLOBALS,
            "patch": self.patchcols,
            "patch_no_phase": [col for col in self.patchcols if col not in self.phasecols],
            "all": self.scorecols + GLOBALS + self.patchcols,
            "rank_core": CORE + GLOBALS,
            "quality": ["long_side", "short_side", "qmean"],
            "external_rank": external + CORE + GLOBALS,
            "external_mix": external + APP5,
            "external_scores": external + self.scorecols,
        }
        self.inputs = {key: robust_x(frame[cols]) for key, cols in self.designs.items()}
        self.ref = frame[APP5].to_numpy()
        self.late_cache = {}
        if not all(np.isfinite(m).all() for m in self.inputs.values()):
            raise ValueError("Missing or nonfinite feature")

    def score(self, method, setting, train, test):
        if method in {"late_blend", "late_paired"}:
            key = (method,tuple(train),tuple(test))
            if key not in self.late_cache:
                primary = "approach5" if method == "late_blend" else "paired_consistent"
                forensic = self.score(primary,.05,train,test)
                semantic = self.score("semantic_control",4.,train,test)
                self.late_cache[key] = forensic,semantic
            forensic,semantic = self.late_cache[key]
            return (1.-setting)*forensic+setting*semantic
        paired = method in {"paired_logistic", "paired_consistent", "soft_quality", "external_paired"}
        fit = train if paired else train[self.native[train]]
        y = self.y[fit]
        if method in EXTERNAL:
            return self.frame[f"score_{method}"].to_numpy()[test]
        if method == "approach5":
            scaler = StandardScaler().fit(self.ref[fit])
            x0, x1 = scaler.transform(self.ref[fit]), scaler.transform(self.ref[test])
            lr = LogisticRegression(C=1.0, random_state=42).fit(x0,y)
            rf = RandomForestClassifier(n_estimators=100, max_depth=3, random_state=42).fit(x0,y)
            return .5*lr.predict_proba(x1)[:,1] + .5*rf.predict_proba(x1)[:,1]
        if method == "real_only":
            x = self.inputs["patch_no_phase"]
            ref = fit[y == 0]
            scaler = RobustScaler().fit(x[ref])
            x0 = np.clip(scaler.transform(x[ref]), -8, 8)
            x1 = np.clip(scaler.transform(x[test]), -8, 8)
            density = LedoitWolf().fit(x0)
            scores = np.log1p(density.mahalanobis(x1))
            # Diagonal shrinkage plus a train-real reference scale.
            origin = np.log1p(density.mahalanobis(x0))
            return expit((scores-np.quantile(origin,.85))/(origin.std()+.1))
        if method == "semantic_control":
            estimator = LogisticRegression(C=setting,class_weight="balanced",random_state=42)
            return estimator.fit(self.embeddings[fit],y).predict_proba(self.embeddings[test])[:,1]
        key = {
            "scores_only":"scores", "global_only":"global", "patch_only":"patch",
            "patch_no_phase":"patch_no_phase", "quality_control":"quality",
            "rank_fusion":"rank_core",
            "external_rank":"external_rank", "external_fusion":"external_mix",
            "external_paired":"external_mix", "external_scores":"external_scores",
            "semantic_fusion":"external_mix",
        }.get(method,"all")
        x = self.inputs[key]
        if method == "content_adjusted":
            # Subtract the component of image measurements predicted by scene content;
            # preserve the raw detector values and keep CLIP vectors out of the classifier.
            x = x.copy()
            start = len(self.scorecols)
            content = Ridge(alpha=1.).fit(self.embeddings[fit],x[fit,start:])
            x[:,start:] -= content.predict(self.embeddings)
        if method in {"rank_fusion", "external_rank"}:
            x0, x1 = gauss_rank(x[fit],x[fit]), gauss_rank(x[fit],x[test])
        else:
            scaler = RobustScaler().fit(x[fit])
            x0 = np.clip(scaler.transform(x[fit]), -8, 8)
            x1 = np.clip(scaler.transform(x[test]), -8, 8)
        if method == "soft_quality":
            # Let a single regularized model adjust feature weights for degraded files.
            x0 = np.column_stack([x0, .5*x0*self.quality[fit,None]])
            x1 = np.column_stack([x1, .5*x1*self.quality[test,None]])
        if method == "semantic_fusion":
            x0 = np.column_stack([x0, 3*self.embeddings[fit]])
            x1 = np.column_stack([x1, 3*self.embeddings[test]])
        if method in {"paired_consistent", "external_paired"}:
            # Penalize changing the evidence margin across views of the same source.
            source = self.group[fit]
            _, inverse = np.unique(source, return_inverse=True)
            means = np.zeros((len(set(source)), x0.shape[1]))
            np.add.at(means, inverse, x0)
            means /= np.bincount(inverse)[:,None]
            diff = x0-means[inverse]
            pen = np.eye(x0.shape[1])+2*(diff.T@diff)/len(x0)
            values, basis = np.linalg.eigh(pen)
            projection = (basis / np.sqrt(values)) @ basis.T
            x0, x1 = x0@projection, x1@projection
        if method == "rbf_fusion":
            # Fixed kernel scale after robust normalization.
            estimator = SVC(C=setting, gamma="scale", class_weight="balanced")
            return expit(estimator.fit(x0,y).decision_function(x1))
        estimator = LogisticRegression(C=setting,class_weight="balanced",random_state=42)
        return estimator.fit(x0,y).predict_proba(x1)[:,1]

    def cuts(self, inner_folds, method, c, train):
        pieces = []
        for inner_train, inner_val in inner_folds:
            pieces.append((inner_val,self.score(method,c,inner_train,inner_val)))
        pred = np.full(len(self.frame),np.nan)
        for index, scores in pieces:
            pred[index] = scores
        native = train[self.native[train]]
        y, score = self.y[native], pred[native]
        natives_by_view = {v:train[self.view[train]==v] for v in VIEWS}

        thresholds = np.unique(np.r_[.5,pred[train],np.nextafter(pred[train].max(),np.inf)])
        view_ba = []
        for indices in natives_by_view.values():
            predicted = pred[indices][None,:] >= thresholds[:,None]
            label = self.y[indices]
            view_ba.append(.5*(predicted[:,label==1].mean(axis=1)
                                + (~predicted[:,label==0]).mean(axis=1)))
        is_positive = score[None,:] >= thresholds[:,None]
        points = list(zip(view_ba[0], np.mean(view_ba,axis=0),
                          is_positive[:,y==0].sum(axis=1),
                          is_positive[:,y==1].sum(axis=1), thresholds))
        conservative = [p for p in points if p[2] <= max(1,int((y==0).sum()*.12))]
        return {
            "native_tuned": max(points,key=lambda p:(p[0],-p[2],p[1],-abs(p[4]-.5))),
            "matched_tuned": max(points,key=lambda p:(p[1],p[0],-p[2],-abs(p[4]-.5))),
            "conservative": max(conservative,key=lambda p:(p[3],-p[2],p[1],-abs(p[4]-.5))),
        }


def run(frame, output, embeddings, quick=False, external_only=False, similarity_grouped=False,
        late_only=False):
    b = Benchmark(frame, embeddings, similarity_grouped)
    methods = {
        "approach5":[1.0], "quality_control":[.1],
        "scores_only":[.05,.25],
        "global_only":[.05,.25],
        "patch_only":[.05,.25],
        "patch_no_phase":[.05,.25],
        "rank_fusion":[.05,.25],
        "regularized_fusion":[.05,.25],
        "rbf_fusion":[.5,2.0],
        "real_only":[1.0],
        "paired_logistic":[.05,.25],
        "paired_consistent":[.05,.25],
        "soft_quality":[.05,.25],
    }
    if embeddings is not None:
        methods.update({"semantic_control":[1.,4.], "content_adjusted":[.05,.25]})
    if external_only:
        methods = {model:[1.] for model in EXTERNAL if f"score_{model}" in frame}
        methods.update({name:[.05,.25] for name in ("external_rank", "external_fusion",
                                                   "external_paired", "external_scores")})
        if embeddings is not None:
            methods["semantic_fusion"] = [.05,.25]
    if late_only:
        methods = {"late_blend":[.5,.25,.75], "late_paired":[.5,.25,.75]}
    logo = LeaveOneGroupOut()
    records = []
    for fold, (train,test) in enumerate(logo.split(frame,b.y,b.split_group),1):
        b.late_cache.clear()
        assert not set(b.split_group[train]).intersection(b.split_group[test])
        splitter = StratifiedGroupKFold(n_splits=4,shuffle=True,random_state=123)
        inner_folds = [(train[a],train[z]) for a,z in splitter.split(train,b.y[train],b.split_group[train])]
        for method, settings in methods.items():
            choices = {}
            for c in settings:
                options = b.cuts(inner_folds,method,c,train) if not quick else {}
                for policy, point in options.items():
                    ba,robust,fp,tp,cut = point
                    rank = {
                        "native_tuned":(ba,-fp,robust),
                        "matched_tuned":(robust,ba,-fp),
                        "conservative":(tp,-fp,robust),
                    }[policy]
                    if policy not in choices or rank > choices[policy][0]:
                        choices[policy] = (rank,c,cut)
            choices["fixed_0.5"] = ((),settings[0],.5)
            if method == "metaproof":
                choices["published_strong"] = ((),1.,.91)
            if method=="quality_control":
                choices = {"fixed_0.5":choices["fixed_0.5"]}
            score_cache = {}
            for policy, (_,c,cut) in choices.items():
                if c not in score_cache:
                    score_cache[c] = b.score(method,c,train,test)
                score = score_cache[c]
                for i,s in zip(test,score):
                    records.append((b.group[i],b.view[i],b.y[i],method,policy,c,cut,s,int(s>=cut)))
        if fold % 5 == 0:
            print(f"Completed outer folds: {fold}/{len(np.unique(b.split_group))}",flush=True)
    pred = pd.DataFrame(records,columns=["source","view","label","method","policy","c","cut","score","prediction"])
    prefix = ("similarity_" if similarity_grouped else "")
    prefix += "late_" if late_only else ("external_" if external_only else "")
    pred.to_csv(output/f"{prefix}oof_predictions.csv",index=False)
    rows = []
    for (method,policy,view), df in pred.groupby(["method","policy","view"],sort=False):
        rows.append({"method":method,"policy":policy,"view":view,
                     **summarize(df.label.to_numpy(),df.score.to_numpy(),df.prediction.to_numpy().astype(bool))})
    metric = pd.DataFrame(rows).sort_values(["view","ba","fpr"],ascending=[True,False,True])
    metric.to_csv(output/f"{prefix}metrics.csv",index=False)
    clean = metric.query("view=='native'").sort_values(["ba","fpr"],ascending=[False,True])
    print(clean[["method","policy","ba","tp","fp","auc"]].head(22).to_string(index=False))
    print("\nFixed cutoffs:")
    print(clean.query("policy == 'fixed_0.5'")[["method","ba","tp","fp","auc"]].to_string(index=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output",type=Path)
    parser.add_argument("--fixed-only",action="store_true")
    parser.add_argument("--external-only",action="store_true")
    parser.add_argument("--similarity-grouped",action="store_true")
    parser.add_argument("--late-only",action="store_true")
    args = parser.parse_args()
    scores = pd.read_csv(args.output/"derivative_scores.csv")
    scores = scores.drop(columns=[c for c in scores if c.startswith("score_") and scores[c].isna().any()])
    cols = [c for c in scores if c.startswith("score_")]
    data = pd.read_csv(args.output/"features.csv").drop(columns=cols)
    data = data.merge(scores,on=["source","view"],validate="one_to_one")
    data = data.drop(columns=[c for c in data if c.startswith("score_") and c not in cols])
    if args.external_only:
        for model in EXTERNAL:
            source = args.output/f"{model}_scores.csv"
            if source.is_file():
                data = data.merge(pd.read_csv(source),on=["source","view"],validate="one_to_one")
        if not any(f"score_{model}" in data for model in EXTERNAL):
            raise ValueError("External scoring required before external fusion")
    if not set(CORE) <= set(cols):
        raise RuntimeError("Missing core detector derivative scores")
    if data.groupby("source").size().nunique()!=1 or len(data)!=180:
        raise RuntimeError("Expected exactly four views for each of the 45 sources")
    embeddings = None
    if (args.output/"clip_embeddings.npz").is_file():
        with np.load(args.output/"clip_embeddings.npz",allow_pickle=False) as archive:
            if not (np.array_equal(archive["source"],data.source.to_numpy())
                    and np.array_equal(archive["view"],data.view.to_numpy())):
                raise ValueError("Embedding index differs from feature index")
            embeddings = archive["vectors"]
    if (args.similarity_grouped or args.late_only) and embeddings is None:
        raise ValueError("Similarity grouping and late fusion require CLIP embeddings")
    run(data,args.output,embeddings,args.fixed_only,args.external_only,args.similarity_grouped,args.late_only)
