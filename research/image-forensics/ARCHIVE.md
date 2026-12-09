# Image forensics experiment archive

## Start here

| Study | Evidence |
| --- | --- |
| Full nine-case benchmark | [Run overview](reports/case_specific_image_forensics_20261208_234803/README.md) · [Leaderboard](reports/case_specific_image_forensics_20261208_234803/leaderboards.csv) · [Predictions](reports/case_specific_image_forensics_20261208_234803/raw_predictions.csv) |
| Small case-specific pilot | [Pilot overview](reports/case_specific_image_forensics_20261208_202712/README.md) · [Leaderboard](reports/case_specific_image_forensics_20261208_202712/leaderboards.csv) |
| Phase A and Phase B | [Phase A](historical/phase-a/README.md) · [Phase B](historical/phase-b/README.md) · [Matched-set comparison](matched_phase_b.csv) |
| Custom 16-image replay | [Interpretation and prior results](reports/music_test_expanded_20261208/README.md) · [Aggregate replay](custom16_aggregate.csv) |
| Earlier per-task runs and screening spike | [Historical index](historical/README.md) |
| Implementation | [Harness setup](README.md) · [Runner code](case_forensics_benchmark/run_benchmark.py) · [Shared methods and citations](../METHODS.md) |

[Interactive research explorer](../index.html) · [Research index](../README.md)

## What the studies found

| Claim | Comparison | Interpretation |
| --- | --- | --- |
| Whole-image synthesis | **95.1% → 97.9%** on 713 matched files | The Forensic ensemble caught 22 more AI images and added two false alarms. The Quick ensemble reached **95.9%** with 15 more detections and nine more false alarms. |
| Face manipulation | **77.6% → 85.2%** on 323 matched crops | The GenD-based ensemble caught 120 of 157 altered crops. False alarms fell from 33 to 10 of 166. Face proposals and uncropped scenes have their own evaluation. |
| Partial AI edits | **83.7% → 92.9%** on 381 matched SAGI-D files | Sliding-window DinoLizer caught 39 additional positives and added five false alarms. Mixed SAGI-D and MagicBrush performance was **85.0%**. Treat region maps as leads and inspect mask scores separately. |
| Conventional tampering | **81.7% → 81.1%** on 489 matched files | TruFor found four fewer edits than Phase B T6 and had the same number of false alarms. Keep both results visible when comparing recipes. |
| Background change | **81.6%** with a reference, **67.6%** blind | The reference-assisted check caught 16 of 23 replacements. All seven false alarms came from blur or relighting controls. |
| Screenshots, collages and extensions | **83.3%** on 36 | The method caught 10 of 12 collages and 8 of 9 AI screenshots and missed all three simulated extensions. |
| Pair comparison | **85.4%** on 70 | Affine comparison caught 34 of 48 known changes with zero false alarms among 22 controls. The result describes visible differences against a supplied reference. |
| Provenance | **131 of 173** detailed states correct | The 143 of 143 binary result reused a fitting subset. Report signature, binding, signer trust and the declared action separately. |
| Caption consistency | **78.4%** on 427 | CLIP flagged 62 of 205 controls. The larger fusion was about level. External caption probes were small. |

The full run records 9,420 indexed rows, 3,983 evaluated sample IDs and 50,756 saved predictions. One sample can generate several prediction rows. Phase A and Phase B used different datasets, so the comparisons above use matched files or state the cohort explicitly. [Dataset cards](reports/case_specific_image_forensics_20261208_234803/dataset_cards.md) · [Split manifest](reports/case_specific_image_forensics_20261208_234803/split_manifest.csv) · [Verification](reports/case_specific_image_forensics_20261208_234803/verification.md)

The raw reports can reference dataset paths, checkpoints and exhibit folders from the original machine. Aggregate comparisons and the interactive explorer work with the files in this archive.
