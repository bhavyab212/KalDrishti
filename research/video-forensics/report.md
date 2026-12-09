# KalDrishti Local Video-Forensics Benchmark Report
**Generated**: 2026-11-25T04:39:58Z
**Hardware**: Windows 11 Pro, AMD Ryzen 9 5900HS (24 GB RAM), NVIDIA GeForce RTX 3060 Laptop GPU (6.0 GiB VRAM)
**Calibration Freeze**: `configs/frozen_calibration.json` (`2279073e6d1858a8`)
## 1. Dataset Composition, Sources & Missing Coverage
- **Core Clips**: **96** total (**24 development** / **72 locked test** at source-group level, Seed 42), total scored core duration **12.31 min**, media on disk **478.07 MB**, transfer **397.01 MB**.
- **Diagnostic Variants**: **16** outside core count (**8 dev / 8 test**): 12 delivery re-encodes (`720p_h264_crf20` and `social_480p_crf28` across 6 parents) and 4 calibrated AV-sync shifts (`±150ms`).
- **Selected Sources**: `OmerXYZ/comgenvid` (24: MSVD, OpenAI Sora, Google VEO3), `AlexBlck/ANAKIN` (54: swaps, controls, regional splicing/inpainting with PNG masks, speech edits, frame edits), `luchaoqi/TalkingHeadBench` (18: LivePortrait, EmoPortrait, AniPortrait, Hallo, Hallo2).
- **Missing / Substituted Sources**: `DF26` (gated HF access), `DF40` (preprocessed face crops only; raw video gated), `LAV-DF` (>100 GiB archive exceeds 6 GiB transfer cap), `CSVTED` (9.0 GiB archive exceeds cap), `GenBuster-Bench++` / `VideoSham` / `MAVOS-DD` / `FakeAVCeleb` (replaced by open per-file ANAKIN, ComGenVid, and TalkingHeadBench equivalents).

## 2. Raw vs Applied Comparison by Claim (Held-Out Locked Test)
| Claim | Cohort | Raw Method | Applied Method | n (Raw/App) | Raw AUROC | App AUROC | Raw BalAcc (Dev-Cal) | App BalAcc | Raw FP | App FP | Paired ΔBalAcc [95% CI] |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| fully_synthetic_video | fully_synthetic | R02 DFD-HR | A3 Fusion | 18/18 | 0.5185 | 0.7407 | 0.5 | 0.6111 | 0 | 0 | 0.1111 [0.0, 0.2727] |
| fully_synthetic_video | fully_synthetic | R01 MARS | A1_mars | 18/18 | 0.8642 | 0.8642 | 0.6111 | 0.5 | 0 | 0 | -0.1111 [-0.2728, 0.0] |
| facial_manipulation | facial_manipulation | R05 SBI | A2 Tracked | 14/14 | 0.5612 | 0.3673 | 0.5714 | 0.5 | 0 | 4 | -0.0714 [-0.3003, 0.1428] |
| facial_manipulation | facial_manipulation | R04b FTCN | A2 Tracked | 15/14 | 0.5536 | 0.3673 | 0.5714 | 0.5 | 0 | 4 | -0.0714 [-0.393, 0.2143] |
| regional_visual_edit | regional_edits | R14a TruFor | A4 Blind | 12/12 | 0.4722 | 0.4444 | 0.5 | 0.5 | 0 | 0 | 0.0 [0.0, 0.0] |
| temporal_edit | temporal_edits | R07 D3 | A5 Continuity | 9/9 | 0.275 | 0.45 | 0.375 | 0.425 | 5 | 2 | 0.05 [-0.2, 0.3] |
| speech_and_av_edit | speech_av_edits | R11b AASIST-ASV5 | A6 Speech+Sync | 18/18 | 0.2462 | 0.3231 | 0.2 | 0.2769 | 3 | 3 | 0.0769 [0.0, 0.1923] |

### All Operational Raw Models Across Core Cohorts (Test AUROC @ Coverage)
| Model | Fully Synthetic (n=18) | Facial Manip (n=15) | Regional Edits (n=12) | Speech/AV (n=18) | Temporal Edits (n=9) |
|---|---:|---:|---:|---:|---:|
| R01 | 0.8642 (18/18) | 0.625 (15/15) | 0.5278 (12/12) | 0.5846 (18/18) | 0.35 (9/9) |
| R02 | 0.5185 (18/18) | 0.2857 (15/15) | 0.5278 (12/12) | 0.1231 (18/18) | 0.3 (9/9) |
| R03 | 0.7037 (18/18) | 0.4464 (15/15) | 0.25 (12/12) | 0.1692 (18/18) | 0.4 (9/9) |
| R04b | 0.4082 (14/18) | 0.5536 (15/15) | 0.4722 (12/12) | 0.8154 (18/18) | 0.4167 (7/9) |
| R05 | 0.5556 (12/18) | 0.5612 (14/15) | 0.6389 (12/12) | 0.6154 (18/18) | 0.3333 (7/9) |
| R06b | 0.642 (18/18) | 0.2321 (15/15) | 0.5278 (12/12) | 0.4769 (18/18) | 0.3 (9/9) |
| R07 | 0.142 (18/18) | 0.375 (15/15) | 0.5278 (12/12) | 0.3923 (18/18) | 0.275 (9/9) |
| R11a | n/a | 0.3929 (15/15) | 0.3056 (12/12) | 0.3769 (18/18) | 0.525 (9/9) |
| R11b | n/a | 0.3125 (15/15) | 0.4861 (12/12) | 0.2462 (18/18) | 0.6 (9/9) |
| R12 | n/a | 0.25 (15/15) | 0.7778 (12/12) | 0.4769 (18/18) | 0.4167 (7/9) |
| R14a | 0.8272 (18/18) | 0.4107 (15/15) | 0.4722 (12/12) | 0.4615 (18/18) | 0.35 (9/9) |
| R14b | 0.5556 (18/18) | 0.8393 (15/15) | 0.6667 (12/12) | 0.7692 (18/18) | 0.5 (9/9) |
| R14c | 1.0 (18/18) | 0.4821 (15/15) | 0.7361 (12/12) | 0.6462 (18/18) | 0.575 (9/9) |

### A7 Claim-Specific Routing & Abstention Policy
| Cohort | Routed (with Abstention) n_scored/n_elig | Routed AUROC | Routed BalAcc | No-Abstention n_scored | No-Abstention BalAcc |
|---|---:|---:|---:|---:|---:|
| fully_synthetic | 18/18 (abs=0) | 0.7407 | 0.6111 | 18 | 0.6111 |
| facial_manipulation | 11/15 (abs=4) | 0.3333 | 0.3667 | 14 | 0.5 |
| regional_edits | 12/12 (abs=0) | 0.4444 | 0.5 | 12 | 0.5 |
| speech_av_edits | 13/18 (abs=5) | 0.2778 | 0.3056 | 18 | 0.2385 |
| temporal_edits | 4/9 (abs=5) | 0.5 | 0.5 | 9 | 0.425 |

## 3. Localization, Temporal Interval & Speech/Sync Results
- **Spatial Localization (`regional_edits`, n=12)**: Blind A4 (TruFor + DinoLizer persistent masks) achieved mean pixel IoU **0.2272** (Dice **0.2860**) on manipulated clips and mean false-flagged area **0.0700** on authentic controls. Separate Reference-Assisted A4 (`n=6` ANAKIN pairs) improved mean pixel IoU to **0.3679** (reaching `0.9429` on `CLIP_075` vs `CLIP_073`).
- **Temporal Edits (`temporal_edits`, n=9)**: A5 Continuity achieved mean tIoU **0.0109** on manipulated clips with **3.63 false triggers/min** on negative controls.
- **Speech & AV-Sync (`speech_av_edits` n=18 + sync variants n=2)**:
  - *Synthetic Speech Only* (`synthetic_speech_only` + `audio_visual_manipulation` positive, `captured` + `visual_only` negative): `R11a` AUROC = **0.7099**, `R11b` AUROC = **0.2716**, `A6` Windowed Speech AUROC = **0.2593** (vs pooled AV AUROC `0.2462` for R11b and `0.2923` for A6 audio-only where `visual_manipulation_real_audio` has authentic speech).
  - *4-Way Modality Mean Scores*: `captured_speech_and_video` (n=5): R11b=0.181, A6-Speech=0.2162, A2-Face=0.5633; `synthetic_speech_only` (n=5): R11b=0.0005, A6-Speech=0.025, A2-Face=0.5974; `visual_manipulation_real_audio` (n=4): R11b=0.0001, A6-Speech=0.0002, A2-Face=0.4336; `audio_visual_manipulation` (n=4): R11b=0.0, A6-Speech=0.0, A2-Face=0.493;
  - *SyncNet Lag Error* (`n=20` speaking clips with confidence > 0, including `±150ms` diagnostics): signed lag MAE = **419.1 ms** (median **451.7 ms**), **0.0%** within 1 video frame, **15.0%** within 100 ms.

### Generator & Training-Overlap Slices
| Cohort | Generator | Label | n | Raw Model (Mean) | Applied Recipe (Mean) | Correct @ Frozen Th |
|---|---|---|---:|---:|---:|---:|
| facial_manipulation | ANAKIN_VFX_Swap | fake | 3 | R05 (0.2392) | A2 (0.4583) | 0.6667 |
| facial_manipulation | Hallo | fake | 1 | R05 (0.2504) | A2 (0.3572) | 0.0 |
| facial_manipulation | Hallo2 | fake | 1 | R05 (0.5) | A2 (0.7452) | 1.0 |
| facial_manipulation | LivePortrait | fake | 2 | R05 (0.5677) | A2 (0.441) | 0.5 |
| facial_manipulation | camera_sensor | real | 8 | R05 (0.3325) | A2 (0.489) | 0.5 |
| fully_synthetic | Google_VEO3 | fake | 4 | R02 (0.7465) | A3 (0.8159) | 0.5 |
| fully_synthetic | OpenAI_Sora | fake | 5 | R02 (0.3441) | A3 (0.5727) | 0.0 |
| fully_synthetic | camera_sensor | real | 9 | R02 (0.5016) | A3 (0.546) | 1.0 |
| regional_edits | VFX_Inpainting | fake | 3 | R14a (0.7473) | A4 (0.5485) | 0.0 |
| regional_edits | VFX_Splicing | fake | 3 | R14a (0.5451) | A4 (0.4335) | 0.0 |
| regional_edits | camera_sensor | real | 6 | R14a (0.718) | A4 (0.5298) | 1.0 |
| speech_av_edits | ANAKIN_Audio_Edit | fake | 5 | R11b (0.0005) | A6 (0.025) | 0.2 |
| speech_av_edits | AniPortraitAudio_TTS | fake | 1 | R11b (0.0) | A6 (0.0001) | 0.0 |
| speech_av_edits | AniPortraitVideo_RealAudio | fake | 2 | R11b (0.0001) | A6 (0.0001) | 0.0 |
| speech_av_edits | Hallo2_TTS | fake | 1 | R11b (0.0) | A6 (0.267) | 1.0 |
| speech_av_edits | Hallo_TTS | fake | 2 | R11b (0.0) | A6 (0.0) | 0.0 |
| speech_av_edits | LivePortrait_RealAudio | fake | 2 | R11b (0.0001) | A6 (0.0003) | 0.0 |
| speech_av_edits | natural_speech_control | real | 5 | R11b (0.181) | A6 (0.2162) | 0.4 |
| temporal_edits | ANAKIN_Frame_Editor | fake | 4 | R07 (0.9305) | A5 (0.1056) | 0.25 |
| temporal_edits | camera_sensor | real | 5 | R07 (0.9709) | A5 (0.1265) | 0.6 |

| Overlap Slice | n (pos/neg) | R01 MARS AUROC | R02 DFD-HR AUROC | A1 Applied AUROC |
|---|---:|---:|---:|---:|
| none | 18 (9/9) | 0.8642 | 0.5185 | 0.5556 |
| TalkingHeadBench | 12 (12/0) | None | None | None |
| ANAKIN | 42 (18/24) | 0.4537 | 0.4097 | 0.4421 |

## 4. Robustness, Generator, Overlap & Metadata-Leakage Diagnostics
### Delivery Re-encode Deltas (Clean Parent vs 720p CRF20 & Social 480p CRF28)
- **Locked Test Only**: delivery stability **96.88%** (1/32 flips), sync within 100 ms **0/2** (median abs error 265.35 ms).
- **Dev Only**: delivery stability **100.00%** (0/24 flips), sync within 100 ms **0/2** (median abs error 258.95 ms).

| Variant | Split | Cohort | Label | Transform | R01 Δ | R02 Δ | A3 Δ |
|---|---|---|---|---|---:|---:|---:|
| DIAG_DELIV_720P_01 | dev | fully_synthetic | real | 720p_h264_crf20 | -0.0118 | 0.0082 | 0.0041 |
| DIAG_DELIV_SOC480P_01 | dev | fully_synthetic | real | social_480p_crf28 | -0.0034 | -0.0089 | -0.0044 |
| DIAG_DELIV_720P_02 | test | fully_synthetic | fake | 720p_h264_crf20 | -0.0086 | -0.0017 | -0.0051 |
| DIAG_DELIV_SOC480P_02 | test | fully_synthetic | fake | social_480p_crf28 | -0.1325 | -0.0188 | -0.0701 |
| DIAG_DELIV_720P_03 | test | facial_manipulation | fake | 720p_h264_crf20 | 0.0216 | -0.1465 | -0.0364 |
| DIAG_DELIV_SOC480P_03 | test | facial_manipulation | fake | social_480p_crf28 | 0.0276 | -0.2667 | -0.1236 |
| DIAG_DELIV_720P_04 | dev | regional_edits | fake | 720p_h264_crf20 | -0.0138 | 0.9569 | 0.4981 |
| DIAG_DELIV_SOC480P_04 | dev | regional_edits | fake | social_480p_crf28 | -0.0355 | 0.8579 | 0.3989 |
| DIAG_DELIV_720P_05 | dev | speech_av_edits | fake | 720p_h264_crf20 | -0.0008 | -0.0481 | -0.0354 |
| DIAG_DELIV_SOC480P_05 | dev | speech_av_edits | fake | social_480p_crf28 | -0.004 | -0.0806 | -0.0081 |
| DIAG_DELIV_720P_06 | test | temporal_edits | fake | 720p_h264_crf20 | -0.0011 | 0.0174 | 0.0135 |
| DIAG_DELIV_SOC480P_06 | test | temporal_edits | fake | social_480p_crf28 | 0.0281 | 0.169 | 0.0446 |

### Metadata-Only Leakage Check (Duration, FPS, Resolution, File Size)
- **Per-Cohort `META_ONLY_LR` AUROC** (fit on 24 dev clips): speech_av_edits=0.8154, fully_synthetic=0.2346, regional_edits=0.9722, facial_manipulation=1.0, temporal_edits=0.75.
- **Pooled Single-Feature Symmetry AUROC** (`n=72`): duration_s=0.6255, fps=0.5956, has_audio=0.5723, has_face=0.5594, height=0.5404, pixel_area=0.526, width=0.5944.

| Cohort | Metadata-Only AUROC | Metadata BalAcc |
|---|---:|---:|
| speech_av_edits | 0.8154 | 0.5615 |
| fully_synthetic | 0.2346 | 0.3333 |
| regional_edits | 0.9722 | 0.9167 |
| facial_manipulation | 1.0 | 0.9286 |
| temporal_edits | 0.75 | 0.575 |

## 5. Runtime, VRAM & Practical Local Stack
| Method | Mode | Timed n | Cold Start (ms) | Warm Median (ms) | Warm P95 (ms) | Peak VRAM (MB) | Peak RAM (MB) | Backend / Precision |
|---|---|---:|---:|---:|---:|---:|---:|---|
| R01 | Mode 1 (Raw) | 80 | 7625.07 | 8297.54 | 10345.63 | 3999.35 | 0.0 | cuda:80 (fp32:80) |
| R02 | Mode 1 (Raw) | 80 | 5104.1 | 5463.1 | 7625.11 | 2704.24 | 0.0 | cuda:80 (fp32:80) |
| R03 | Mode 1 (Raw) | 80 | 7605.01 | 8236.96 | 10314.88 | 3260.88 | 0.0 | cuda:80 (fp32:80) |
| R04b | Mode 1 (Raw) | 80 | 1557.23 | 2276.2 | 4970.47 | 1160.97 | 0.0 | cuda:80 (fp32:80) |
| R05 | Mode 1 (Raw) | 80 | 827.08 | 1506.83 | 4002.25 | 591.65 | 0.0 | cuda:80 (fp32:80) |
| R06b | Mode 1 (Raw) | 80 | 325.61 | 12749.18 | 16167.19 | 0.0 | 2017.42 | cpu:80 (fp32:80) |
| R07 | Mode 1 (Raw) | 80 | 675.48 | 1207.73 | 3453.26 | 830.54 | 0.0 | cuda:80 (fp32:80) |
| R11a | Mode 1 (Raw) | 80 | 7.94 | 66.4 | 123.5 | 193.0 | 0.0 | cuda:80 (fp32:80) |
| R11b | Mode 1 (Raw) | 80 | 7.77 | 63.43 | 124.65 | 193.0 | 0.0 | cuda:80 (fp32:80) |
| R12 | Mode 1 (Raw) | 80 | 2879.31 | 9845.3 | 28724.0 | 524.33 | 1359.66 | cpu:61;cuda:19 (fp32:80) |
| R14a | Mode 1 (Raw) | 80 | 18364.44 | 52374.26 | 86077.83 | 0.0 | 2545.91 | cpu:80 (fp32:80) |
| R14b | Mode 1 (Raw) | 80 | 14504.59 | 15144.55 | 21021.55 | 0.0 | 1474.48 | cpu:80 (fp32:80) |
| R14c | Mode 1 (Raw) | 80 | 61112.65 | 6246.57 | 70631.69 | 965.7 | 3555.45 | cpu:17;cuda:63 (bf16:63;fp32:17) |
| A1 | Mode 2 (Applied) | 80 | 41810.49 | 16567.24 | 21244.92 | 2704.31 | 2827.4 | cuda:80 (fp32:80) |
| A2 | Mode 2 (Applied) | 80 | 1254.77 | 2936.24 | 6189.14 | 1230.22 | 1592.99 | cuda:80 (fp32:80) |
| A3 | Mode 2 (Applied) | 80 | 0.06 | 0.05 | 0.05 | 0.0 | 1566.34 | cpu_fusion:80 (fp32:80) |
| A4 | Mode 2 (Applied) | 80 | 3469.15 | 3589.41 | 7816.72 | 2172.81 | 2198.74 | cuda:80 (fp32:80) |
| A5 | Mode 2 (Applied) | 80 | 529.11 | 2100.75 | 5434.8 | 0.0 | 1798.47 | cpu:80 (fp32:80) |
| A6 | Mode 2 (Applied) | 80 | 3.82 | 6919.65 | 17063.61 | 525.97 | 1181.85 | cuda:80 (fp32:80) |
| A7 | Mode 2 (Applied) | 80 | 0.05 | 0.01 | 0.03 | 0.0 | 1114.87 | cpu_router:80 (fp32:80) |
| A1_ablation_fixed_window | Mode 2 (Ablation) | 80 | 18963.59 | 17082.32 | 21244.92 | 2704.24 | 2122.44 | cuda:80 (fp32:80) |
| A1_mars | Mode 2 (Ablation) | 80 | 33302.9 | 27193.69 | 32575.1 | 3999.35 | 1678.79 | cuda:80 (fp32:80) |
| A1_mars_ablation_fixed_window | Mode 2 (Ablation) | 80 | 33302.9 | 27540.41 | 31490.71 | 3999.35 | 1678.79 | cuda:80 (fp32:80) |
| A2_ablation_no_tracking | Mode 2 (Ablation) | 80 | 2353.96 | 2504.56 | 4990.73 | 1230.22 | 1593.12 | cuda:80 (fp32:80) |
| A3_ablation_no_motion | Mode 2 (Ablation) | 80 | 0.06 | 0.05 | 0.05 | 0.0 | 1566.34 | cpu_fusion:80 (fp32:80) |
| A3_ablation_no_screening | Mode 2 (Ablation) | 80 | 0.06 | 0.05 | 0.05 | 0.0 | 1566.34 | cpu_fusion:80 (fp32:80) |
| A3_ablation_no_visual | Mode 2 (Ablation) | 80 | 0.06 | 0.05 | 0.05 | 0.0 | 1566.34 | cpu_fusion:80 (fp32:80) |
| A3_d3_plus_stall | Mode 2 (Ablation) | 80 | 0.06 | 0.05 | 0.05 | 0.0 | 1566.34 | cpu_fusion:80 (fp32:80) |
| A3_dynamics_d3_only | Mode 2 (Ablation) | 80 | 0.06 | 0.05 | 0.05 | 0.0 | 1566.34 | cpu_fusion:80 (fp32:80) |
| A3_dynamics_stall_only | Mode 2 (Ablation) | 80 | 0.06 | 0.05 | 0.05 | 0.0 | 1566.34 | cpu_fusion:80 (fp32:80) |
| A3_mars_fusion | Mode 2 (Ablation) | 80 | 0.06 | 0.05 | 0.05 | 0.0 | 1566.34 | cpu_fusion:80 (fp32:80) |
| A3_screening_only | Mode 2 (Ablation) | 80 | 0.06 | 0.05 | 0.05 | 0.0 | 1566.34 | cpu_fusion:80 (fp32:80) |
| A3_visual_only | Mode 2 (Ablation) | 80 | 0.06 | 0.05 | 0.05 | 0.0 | 1566.34 | cpu_fusion:80 (fp32:80) |
| A4_ablation_no_reference | Mode 2 (Ablation) | 80 | 3469.15 | 3589.41 | 7816.72 | 2172.81 | 2198.74 | cuda:80 (fp32:80) |
| A5_ablation_no_pts | Mode 2 (Ablation) | 80 | 502.78 | 2153.01 | 5429.75 | 0.0 | 1812.43 | cpu:80 (fp32:80) |
| A6_ablation_audio_only | Mode 2 (Ablation) | 80 | 3.37 | 101.14 | 236.31 | 245.05 | 1180.78 | cuda:80 (fp32:80) |
| A7_ablation_no_abstention | Mode 2 (Ablation) | 80 | 0.02 | 0.01 | 0.02 | 0.0 | 1114.87 | cpu_router:80 (fp32:80) |

## 6. Representative Forensic Exhibits
### CLIP_075 — True Flag & Spatial Mask Localization
Cohort=regional_edits | Ref-Assisted IoU=0.9429

![CLIP_075](exhibits/exhibit_CLIP_075.png)

### CLIP_015 — True Flag — Fully Synthetic (A3 Fusion)
Generator=Google_VEO3 | A3=0.9422 vs R02=0.8863

![CLIP_015](exhibits/exhibit_CLIP_015.png)

### CLIP_062 — False Alarm / High Raw Score on Authentic Control
Cohort=facial_manipulation | R02=0.9659 | A7=facial_manipulation

![CLIP_062](exhibits/exhibit_CLIP_062.png)

### CLIP_105 — Miss / Low-Signal Facial Manipulation
Generator=ANAKIN_VFX_Swap | A2=0.2628 | SBI=0.046

![CLIP_105](exhibits/exhibit_CLIP_105.png)

### CLIP_002 — Quality-Gated Abstention / Inconclusive Routing (A7)
Cohort=diagnostic_variants | Primary=no_strong_signal

![CLIP_002](exhibits/exhibit_CLIP_002.png)

### CLIP_101 — Failed Blind Spatial Localization vs Reference Residual
Subtype=object_removal | Blind IoU=0.0 vs Ref IoU=0.0081

![CLIP_101](exhibits/exhibit_CLIP_101.png)


## 7. Blocked Models & Unresolved Coverage
- `R04a` TALL (`BLOCKED_CHECKPOINT`), `R08` DeMamba (`BLOCKED_CHECKPOINT` + MSVC `mamba_ssm` incompatibility), `R10a/b` VideoFACT (`BLOCKED_CHECKPOINT`), `R13` BA-TFD+ (`BLOCKED_CHECKPOINT`), `R06a` STALL-Raw (`BLOCKED_GATED_BACKBONE`, mitigated via `R06b` with local DINOv3 weights), `R09a/b` Qwen2.5ViT (`RESOURCE_BLOCKED` >6 GB VRAM).
