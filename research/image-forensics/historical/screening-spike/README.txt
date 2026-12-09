KalDrishti local AI-generated image screening experiment

Dataset: 45 original source files, including 20 images labelled AI and 25 labelled real.
Stress tests: JPEG Q60 at native size, resize to at most 768px and JPEG Q70, and resize
to at most 256px and JPEG Q80. Each operation applies to both classes. The 135 derivatives
are controlled simulations, not additional independent observations or actual app forwards.

Validation: each outer fold held out all views of one source. The sensitivity run also
held out two pairs of similar sources together (43 groups, CLIP cosine >= 0.90).
Each learned cutoff and hyperparameter came from 4-fold grouped validation inside the
outer training split. No folder name, ground truth subgroup, or filename entered a model.
The quality route used the image long edge and mean JPEG luma quantization value.
Prior detector scores were reused on originals and the same adapters scored the derivatives.
OpenFake used the pinned Safetensors checkpoint with its stock processor. MetaProof used
the pinned ONNX checkpoint and core standardization without optional application border trim.
CLIP ViT-L/14 ran as a frozen local image encoder.

Selected results. Percentages are balanced accuracy. TP is AI caught. FP is real falsely flagged.
Rows cover each main experimental family. All settings are in full_scorecard.csv.

Approach                                                                  Native   TP   FP   JPEG60   Mobile    Thumb
Approach 5, fixed 0.50                                                     76.5%   13    3    67.0%    64.5%    59.5%
Detector scores only, fixed 0.50                                           63.5%   11    7    57.5%    60.0%    63.5%
Global feature measurements, fixed 0.50                                    64.5%   13    9    61.0%    59.0%    42.5%
Patch features with Fourier phase, fixed 0.50                              62.5%   13   10    66.5%    62.0%    56.5%
Patch features excluding phase, fixed 0.50                                 64.5%   13    9    63.0%    68.5%    65.0%
Rank fusion, conservative                                                  74.5%   13    4    62.0%    61.0%    61.5%
Quality conditioned fusion, fixed 0.50                                     68.0%   12    6    68.5%    69.5%    63.5%
Quality metadata only, fixed 0.50                                          51.5%    7    8    49.0%    50.0%    50.0%
Real-only patch anomaly model, fixed 0.50                                  65.0%   14   10    69.5%    61.0%    52.5%
Paired consistency training, fixed 0.50                                    75.5%   15    6    68.5%    67.5%    65.0%
CLIP only control, conservative                                            79.0%   14    3    76.5%    76.5%    76.5%
OpenFake SwinV2, fixed 0.50                                                52.5%    5    5    53.5%    56.0%    52.0%
MetaProof ONNX, fixed 0.50                                                 51.0%   10   12    50.5%    53.0%    56.5%
Mix of new detector scores and legacy forensic features, fixed 0.50        69.0%   14    8    58.5%    58.5%    50.5%
Early CLIP + forensic fusion, matched cutoff                               81.5%   15    3    71.5%    71.5%    64.5%
Approach 5 + CLIP late blend, fixed 50/50 at 0.50                          81.5%   15    3    81.0%    73.5%    71.5%
Approach 5 + CLIP late blend, conservative                                 82.0%   16    4    83.5%    81.0%    75.5%
Approach 5 + CLIP late blend, fixed, similarity groups                     81.5%   15    3    81.0%    73.5%    69.0%
Approach 5 + CLIP late blend, conservative, similarity groups              86.0%   16    2    86.0%    81.0%    75.5%
Paired consistency + CLIP late blend, fixed, source groups                 81.5%   15    3    77.0%    79.0%    80.5%

The fixed late blend gains five percentage points over Approach 5 at the same three
false alarms. The conservative version is more sensitive to split choice: see both
groupings above. It maximizes AI recall within an inner validation false-alarm
budget, with the JPEG/resize results as a tie break. That budget is a selection rule.
The outer false alarm count can exceed it.

The study compares many methods using the same 45 sources. The best observed
result is exploratory. Visually similar sources were grouped as a sensitivity
check. This does not establish independence across generators or capture sources.
CLIP can use subject or visual style cues, even when a score survives recompression.

Checked all 752 condition-level metric rows against their per-image predictions.
The SHA-256 of each original matched the source manifest at completion.

Rerun from model_testing_and_scoring:
  py -3 extract_screening_spike.py features reports/screening_research_spike_20261123
  py -3 extract_screening_spike.py score reports/screening_research_spike_20261123
  py -3 extract_screening_spike.py embed reports/screening_research_spike_20261123
  py -3 score_external_screening_spike.py openfake reports/screening_research_spike_20261123
  py -3 score_external_screening_spike.py metaproof reports/screening_research_spike_20261123
  py -3 compare_screening_spike.py reports/screening_research_spike_20261123
  Repeat the last command with --external-only or --late-only for those experiments.
  Add --similarity-grouped to any of the three compare commands for the sensitivity run.

Research sources:
  JPEG and size shortcuts: https://arxiv.org/abs/2403.17608
  Compared texture patches: https://arxiv.org/abs/2311.12397
  Fourier phase under compression: https://openaccess.thecvf.com/content/CVPR2026/html/Li_Detecting_Compressed_AI-Generated_Images_via_Phase_Spectrum_Robustness_CVPR_2026_paper.html
  Paired degradation training: https://arxiv.org/abs/2604.10102
  Real-only spectral modelling: https://mever-team.github.io/spai/
  OpenFake checkpoint: https://huggingface.co/bendavidsteel/openfake-swinv2-base
  MetaProof checkpoint: https://huggingface.co/1anc6/metaproof-detector
