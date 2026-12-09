"""Metrics for binary AI-generated-versus-real image screening."""

from __future__ import annotations

from collections import Counter
from typing import Any


def _roc_auc(labels: list[int], scores: list[float]) -> float | None:
    positives = sum(label == 1 for label in labels)
    negatives = sum(label == 0 for label in labels)
    if not positives or not negatives:
        return None
    ordered = sorted(zip(scores, labels), key=lambda pair: pair[0])
    rank_sum = 0.0
    index = 0
    while index < len(ordered):
        end = index + 1
        while end < len(ordered) and ordered[end][0] == ordered[index][0]:
            end += 1
        average_rank = ((index + 1) + end) / 2.0
        rank_sum += average_rank * sum(label == 1 for _, label in ordered[index:end])
        index = end
    return (rank_sum - positives * (positives + 1) / 2.0) / (positives * negatives)


def _average_precision(labels: list[int], scores: list[float]) -> float | None:
    positives = sum(label == 1 for label in labels)
    if not positives:
        return None
    ordered = sorted(zip(scores, labels), key=lambda pair: pair[0], reverse=True)
    true_positives = 0
    false_positives = 0
    area = 0.0
    index = 0
    while index < len(ordered):
        end = index + 1
        while end < len(ordered) and ordered[end][0] == ordered[index][0]:
            end += 1
        group = ordered[index:end]
        group_true_positives = sum(label == 1 for _, label in group)
        true_positives += sum(label == 1 for _, label in group)
        false_positives += sum(label == 0 for _, label in group)
        precision = true_positives / (true_positives + false_positives)
        area += (group_true_positives / positives) * precision
        index = end
    return area


def calculate_metrics(
    labels: list[int], scores: list[float], threshold: float
) -> dict[str, Any]:
    if len(labels) != len(scores):
        raise ValueError("labels and scores must have the same length")
    predictions = [int(score >= threshold) for score in scores]
    counts = Counter(zip(labels, predictions))
    tp = counts[(1, 1)]
    tn = counts[(0, 0)]
    fp = counts[(0, 1)]
    fn = counts[(1, 0)]
    total = len(labels)
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    specificity = tn / (tn + fp) if tn + fp else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    accuracy = (tp + tn) / total if total else 0.0
    has_both_classes = any(label == 1 for label in labels) and any(label == 0 for label in labels)
    balanced_accuracy = (recall + specificity) / 2 if has_both_classes else None
    return {
        "sample_count": total,
        "class_counts": {"ai_generated": sum(label == 1 for label in labels), "real": sum(label == 0 for label in labels)},
        "threshold": threshold,
        "accuracy": accuracy,
        "balanced_accuracy": balanced_accuracy,
        "precision_ai": precision,
        "recall_ai": recall,
        "specificity_real": specificity,
        "f1_ai": f1,
        "roc_auc": _roc_auc(labels, scores),
        "average_precision": _average_precision(labels, scores),
        "confusion_matrix": {"true_ai": tp, "false_ai": fp, "missed_ai": fn, "true_real": tn},
    }
