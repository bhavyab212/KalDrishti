# KalDrishti Local Audio-Forensics Benchmark Report

**Date**: 2026-11-30
**Workspace**: `D:\KalDrishti\audio_testing_and_scoring`
**Core Split**: 48 Dev (frozen calibration) / 144 Held-Out Test + 32 Diagnostics + 7 Unit Fixtures

---

## 1. Executive Scorecard (Held-Out Test & Diagnostics)

### Claim 1: Full Synthetic & Voice-Converted Speech (`full_speech`, n=48 test)
| mode          | model_id                                     |   n_scored |    auroc |       ap |      eer |   balanced_accuracy |   sensitivity |   specificity |      fpr |   median_ms |
|:--------------|:---------------------------------------------|-----------:|---------:|---------:|---------:|--------------------:|--------------:|--------------:|---------:|------------:|
| Mode1_Raw     | R03                                          |         48 |   0.9722 |   0.9749 |   0.0833 |              0.875  |        0.9583 |        0.7917 |   0.2083 |      182.47 |
| Mode2_Applied | A5_QUALITY_ROUTING:R03:primary               |         48 |   0.9722 |   0.9749 |   0.0833 |              0.875  |        0.9583 |        0.7917 |   0.2083 |      nan    |
| Mode2_Applied | A5_QUALITY_ROUTING:R04:primary               |         48 |   0.967  |   0.9722 |   0.0833 |              0.75   |        1      |        0.5    |   0.5    |      nan    |
| Mode1_Raw     | R04                                          |         48 |   0.967  |   0.9722 |   0.0833 |              0.875  |        0.9167 |        0.8333 |   0.1667 |      149.61 |
| Mode2_Applied | A5_QUALITY_ROUTING:R01:primary               |         48 |   0.941  |   0.917  |   0.1458 |              0.9167 |        0.9583 |        0.875  |   0.125  |      nan    |
| Mode1_Raw     | R01                                          |         48 |   0.941  |   0.917  |   0.1458 |              0.9167 |        0.9583 |        0.875  |   0.125  |      201.84 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R01:uniform_mean           |         48 |   0.9392 |   0.9129 |   0.125  |              0.9375 |        1      |        0.875  |   0.125  |      788.89 |
| Mode2_Applied | A2_DUAL_FUSION_ABLATION:R01+R03:no_abstain   |         48 |   0.9392 |   0.9273 |   0.0625 |              0.9375 |        1      |        0.875  |   0.125  |      nan    |
| Mode2_Applied | A2_DUAL_FUSION:R01+R03:with_abstain          |         48 |   0.9392 |   0.9273 |   0.0625 |              0.9375 |        1      |        0.875  |   0.125  |      nan    |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R01:vad_mean               |         48 |   0.9392 |   0.9129 |   0.125  |              0.9375 |        1      |        0.875  |   0.125  |      788.89 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R03:vad_mean               |         48 |   0.9288 |   0.9199 |   0.1042 |              0.8542 |        0.9167 |        0.7917 |   0.2083 |      358.22 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R03:uniform_mean           |         48 |   0.9288 |   0.9199 |   0.1042 |              0.8542 |        0.9167 |        0.7917 |   0.2083 |      358.22 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R04:vad_mean               |         48 |   0.9219 |   0.9232 |   0.125  |              0.7917 |        0.6667 |        0.9167 |   0.0833 |      458.68 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R04:uniform_mean           |         48 |   0.9219 |   0.9232 |   0.125  |              0.7917 |        0.6667 |        0.9167 |   0.0833 |      458.68 |
| Mode1_Raw     | R10_speech_VL_Aug                            |         48 |   0.7153 |   0.6314 |   0.3125 |              0.625  |        0.4167 |        0.8333 |   0.1667 |      153.94 |
| Mode1_Raw     | R10_speech_VL                                |         48 |   0.6806 |   0.683  |   0.4167 |              0.625  |        0.5417 |        0.7083 |   0.2917 |      152.59 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R10_speech_VL:vad_mean     |         48 |   0.6337 |   0.6161 |   0.375  |              0.5625 |        0.4583 |        0.6667 |   0.3333 |      461.3  |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R10_speech_VL:uniform_mean |         48 |   0.6337 |   0.6161 |   0.375  |              0.5625 |        0.4583 |        0.6667 |   0.3333 |      461.3  |
| Mode1_Raw     | R05                                          |         48 |   0.5885 |   0.6149 |   0.5208 |              0.5208 |        0.6667 |        0.375  |   0.625  |      185.74 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R02:uniform_mean           |         48 |   0.5417 |   0.5416 |   0.4375 |              0.4792 |        0      |        0.9583 |   0.0417 |      215.69 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R02:vad_mean               |         48 |   0.5417 |   0.5416 |   0.4375 |              0.4792 |        0      |        0.9583 |   0.0417 |      215.69 |
| Mode1_Raw     | R02                                          |         48 |   0.5295 |   0.5364 |   0.5    |              0.4792 |        0      |        0.9583 |   0.0417 |      116.4  |
| Mode2_Applied | A5_QUALITY_ROUTING:R02:primary               |         48 |   0.5295 |   0.5364 |   0.5    |              0.5625 |        0.3333 |        0.7917 |   0.2083 |      nan    |
| Mode1_Raw     | R11                                          |          0 | nan      | nan      | nan      |            nan      |      nan      |      nan      | nan      |      nan    |

### Claim 2 & Claim 3: Partial Replacement & Conventional Edits Localization
| system                         | claim               |   n_pos_localized |   mean_iou |   median_iou |   recall_at_iou_0_5 |   ap_at_iou_0_5 |   mean_start_error_s |   mean_end_error_s |   neg_false_alerts |   neg_false_alerts_per_min |   tol_s |   tp_points |   fp_points |   fn_points |   point_precision |   point_recall |   mean_point_error_s |
|:-------------------------------|:--------------------|------------------:|-----------:|-------------:|--------------------:|----------------:|---------------------:|-------------------:|-------------------:|---------------------------:|--------:|------------:|------------:|------------:|------------------:|---------------:|---------------------:|
| Mode1_Raw:R05_PartialSpoof     | claim_2_interval    |                15 |     0.2043 |       0.18   |              0      |          0      |               0.9141 |             0.8601 |                 44 |                    36.2868 |  nan    |         nan |         nan |         nan |          nan      |       nan      |             nan      |
| Mode2_Applied:A3_R05_VAD_Gated | claim_2_interval    |                15 |     0.3265 |       0.25   |              0.1333 |          0.1325 |               0.6208 |             0.6257 |                 30 |                    24.741  |  nan    |         nan |         nan |         nan |          nan      |       nan      |             nan      |
| Mode2_Applied:A3_Sliding_R03   | claim_2_interval    |                15 |     0.2258 |       0.1633 |              0.2    |          0.1856 |               0.3541 |             0.3603 |                 20 |                    16.494  |  nan    |         nan |         nan |         nan |          nan      |       nan      |             nan      |
| Mode2_Applied:A3_Sliding_R04   | claim_2_interval    |                15 |     0.3021 |       0.2316 |              0.1333 |          0.1458 |               0.4889 |             0.5999 |                 31 |                    25.5657 |  nan    |         nan |         nan |         nan |          nan      |       nan      |             nan      |
| Mode2_Applied:A3_Sliding_R02   | claim_2_interval    |                15 |     0.3212 |       0.2813 |              0.2    |          0.3111 |               0.6916 |             0.6391 |                 20 |                    16.494  |  nan    |         nan |         nan |         nan |          nan      |       nan      |             nan      |
| Mode1_Raw:RAW_CONV_DISC        | claim_3_point_250ms |               nan |   nan      |     nan      |            nan      |        nan      |             nan      |           nan      |                nan |                     2.9916 |    0.25 |           1 |          10 |          12 |            0.0909 |         0.0769 |               0      |
| Mode2_Applied:A4_Corroborated  | claim_3_point_250ms |               nan |   nan      |     nan      |            nan      |        nan      |             nan      |           nan      |                nan |                     2.9916 |    0.25 |           3 |          16 |          10 |            0.1579 |         0.2308 |               0.0083 |
| Ablation:A4_LowThresh_3.5      | claim_3_point_250ms |               nan |   nan      |     nan      |            nan      |        nan      |             nan      |           nan      |                nan |                     2.9916 |    0.25 |           3 |          16 |          10 |            0.1579 |         0.2308 |               0.0083 |

### Claim 5: Whole-Song AI Music (`music`, n=18 test)
| mode          | model_id                          |   n_scored |   auroc |     ap |    eer |   balanced_accuracy |   median_ms |
|:--------------|:----------------------------------|-----------:|--------:|-------:|-------:|--------------------:|------------:|
| Mode1_Raw     | R07                               |         18 |  0.784  | 0.8175 | 0.2778 |              0.7778 |      168.83 |
| Mode2_Applied | A6_MUSIC_APPLIED:R06a+R07:primary |         18 |  0.7654 | 0.8142 | 0.4444 |              0.7222 |      nan    |
| Mode1_Raw     | R10_music_VL                      |         18 |  0.7407 | 0.7316 | 0.3889 |              0.6111 |      193.44 |
| Mode1_Raw     | R06a                              |         18 |  0.6914 | 0.7416 | 0.5    |              0.6667 |      172.38 |
| Mode1_Raw     | R06b                              |         18 |  0.321  | 0.5204 | 0.7222 |              0.5556 |      199.01 |

### Claim 6: Singing Voice (`singing`, n=12 test)
| mode          | model_id                                        |   n_scored |   auroc |     ap |    eer |   balanced_accuracy |   median_ms |
|:--------------|:------------------------------------------------|-----------:|--------:|-------:|-------:|--------------------:|------------:|
| Mode1_Raw     | R08a                                            |         12 |  1      | 1      | 0      |              0.75   |      147.97 |
| Mode2_Applied | A6_DEMUCS_STEM:R08a_vocals                      |         12 |  1      | 1      | 0      |              0.6667 |      115.87 |
| Mode2_Applied | A6_SINGING_4S_CROP:R08a:fixed_4s                |         12 |  1      | 1      | 0      |              0.75   |      nan    |
| Mode2_Applied | A6_SINGING_DEMUCS:Demucs+CtrSVDD+ToolDF:primary |         12 |  1      | 1      | 0      |              0.5    |      nan    |
| Mode1_Raw     | R08b                                            |         12 |  0.8611 | 0.8179 | 0.0833 |              0.5833 |      145.14 |
| Mode2_Applied | A6_SINGING_4S_CROP:R08b:fixed_4s                |         12 |  0.8611 | 0.8179 | 0.0833 |              0.5833 |      nan    |
| Mode2_Applied | A6_SINGING_4S_CROP:R10_singing_VL:fixed_4s      |         12 |  0.8611 | 0.8179 | 0.0833 |              0.6667 |      nan    |
| Mode1_Raw     | R10_singing_VL                                  |         12 |  0.8333 | 0.8    | 0.1667 |              0.75   |      166.39 |
| Mode2_Applied | A6_DEMUCS_STEM:R10_singing_VL_vocals            |         12 |  0.8333 | 0.8    | 0.1667 |              0.75   |      138.45 |
| Mode1_Raw     | R06a                                            |         12 |  0.4722 | 0.6665 | 0.4167 |              0.5833 |      139.78 |

#### Fixed-4.0s Duration-Controlled Singing Ablation (`singing_4s_diagnostic.csv`)
| model_id       |   full_len_auroc |   full_len_eer |   fixed_4s_auroc |   fixed_4s_eer |
|:---------------|-----------------:|---------------:|-----------------:|---------------:|
| R08a           |           1      |         0      |           1      |         0      |
| R08b           |           0.8611 |         0.0833 |           0.8611 |         0.0833 |
| R10_singing_VL |           0.8333 |         0.1667 |           0.8611 |         0.0833 |

### Claim 7: Environmental Sound & Mixtures (`sound_and_mixtures`, n=18 test, Independent Heads)
| mode          | model_id                                         | target   |   n_scored |   auroc |     ap |    eer |   balanced_accuracy |   median_ms |
|:--------------|:-------------------------------------------------|:---------|-----------:|--------:|-------:|-------:|--------------------:|------------:|
| Mode1_Raw     | R09_TTA                                          | env      |         18 |  0.9877 | 0.9889 | 0.1111 |              0.8333 |      159.66 |
| Mode2_Applied | A6_UNSEPARATED_ABLATION:Raw_NoSep:env_head       | env      |         18 |  0.9877 | 0.9889 | 0.1111 |              0.8333 |      nan    |
| Mode2_Applied | A6_DEMUCS_STEM:R10_sound_VL_Aug_bg               | env      |         18 |  0.963  | 0.9675 | 0.1111 |              0.7778 |      153.76 |
| Mode1_Raw     | R10_sound_VL                                     | env      |         18 |  0.9506 | 0.9599 | 0.1111 |              0.7778 |      150.41 |
| Mode1_Raw     | R10_sound_VL_Aug                                 | env      |         18 |  0.9506 | 0.9536 | 0.1111 |              0.8333 |      146.11 |
| Mode2_Applied | A6_MIXTURE_DUAL_HEAD:Demucs+SepAware:env_head    | env      |         18 |  0.9506 | 0.9599 | 0.1111 |              0.6111 |      nan    |
| Mode1_Raw     | R09_ATA                                          | env      |         18 |  0.9444 | 0.9556 | 0.0556 |              0.8889 |      149.84 |
| Mode2_Applied | A6_DEMUCS_STEM:R09_ATA_bg                        | env      |         18 |  0.9321 | 0.9396 | 0.1111 |              0.8889 |      153.07 |
| Mode2_Applied | A6_DEMUCS_STEM:R09_TTA_bg                        | env      |         18 |  0.9136 | 0.9116 | 0.1111 |              0.6111 |      167.36 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R01:vad_mean                   | speech   |          9 |  1      | 1      | 0      |              1      |      226.72 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R01:uniform_mean               | speech   |         10 |  1      | 1      | 0      |              1      |      226.17 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R03:vad_mean                   | speech   |          9 |  1      | 1      | 0      |              0.625  |      141.27 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R03:uniform_mean               | speech   |         10 |  0.9583 | 0.95   | 0.2083 |              0.625  |      139.73 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R10_speech_VL:uniform_mean     | speech   |         10 |  0.875  | 0.8042 | 0.0833 |              0.5    |      170.08 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R10_speech_VL:vad_mean         | speech   |          9 |  0.85   | 0.8042 | 0.1    |              0.5    |      171.65 |
| Mode1_Raw     | R01                                              | speech   |         18 |  0.8272 | 0.8439 | 0.2222 |              0.7778 |      228.95 |
| Mode2_Applied | A6_DEMUCS_STEM:R03_vocals                        | speech   |         18 |  0.8272 | 0.867  | 0.3889 |              0.7778 |      136.16 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R04:vad_mean                   | speech   |          9 |  0.8    | 0.8304 | 0.225  |              0.625  |      175.89 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R04:uniform_mean               | speech   |         10 |  0.75   | 0.775  | 0.2917 |              0.625  |      174.52 |
| Mode1_Raw     | R04                                              | speech   |         18 |  0.7284 | 0.743  | 0.2222 |              0.5556 |      148.7  |
| Mode1_Raw     | R03                                              | speech   |         18 |  0.642  | 0.606  | 0.5    |              0.5556 |      133.63 |
| Mode1_Raw     | R02                                              | speech   |         18 |  0.5556 | 0.6856 | 0.5556 |              0.6111 |      119.51 |
| Mode1_Raw     | R10_speech_VL                                    | speech   |         18 |  0.5556 | 0.6588 | 0.4444 |              0.5    |      144.68 |
| Mode2_Applied | A6_UNSEPARATED_ABLATION:Raw_NoSep:speech_head    | speech   |         18 |  0.5556 | 0.6588 | 0.4444 |              0.5    |      nan    |
| Mode1_Raw     | R10_speech_VL_Aug                                | speech   |         18 |  0.537  | 0.5389 | 0.5    |              0.5556 |      146.31 |
| Mode2_Applied | A6_MIXTURE_DUAL_HEAD:Demucs+SepAware:speech_head | speech   |         18 |  0.5185 | 0.5765 | 0.3889 |              0.5    |      nan    |
| Mode2_Applied | A6_DEMUCS_STEM:R10_speech_VL_Aug_vocals          | speech   |         18 |  0.5062 | 0.5224 | 0.5556 |              0.5    |      149.96 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R02:uniform_mean               | speech   |         10 |  0.375  | 0.4021 | 0.4167 |              0.5    |       91.09 |
| Mode2_Applied | A1_VAD_VS_UNIFORM:R02:vad_mean                   | speech   |          9 |  0.35   | 0.4266 | 0.45   |              0.5    |       91.15 |

#### Mixture 2x2 Cell Breakdown (`mixture_2x2.csv`)
| cell           |   n_clips |   raw_speech_acc |   applied_speech_head_acc |   raw_env_acc |   applied_env_head_acc |
|:---------------|----------:|-----------------:|--------------------------:|--------------:|-----------------------:|
| speech=0_env=0 |         2 |                1 |                         1 |           1   |                      0 |
| speech=0_env=1 |         2 |                1 |                         1 |           1   |                      1 |
| speech=1_env=0 |         2 |                0 |                         0 |           0.5 |                      0 |
| speech=1_env=1 |         2 |                0 |                         0 |           1   |                      1 |

---

## 2. Mode 1 (Raw) vs Mode 2 (Applied) Paired Comparison

| comparison                                                | cohort              | split      | raw_id        | applied_id                                       |   raw_auroc |   applied_auroc |   delta_auroc |   raw_eer |   applied_eer |   delta_eer |   raw_bal_acc |   applied_bal_acc |   delta_bal_acc |   applied_abstain_rate |
|:----------------------------------------------------------|:--------------------|:-----------|:--------------|:-------------------------------------------------|------------:|----------------:|--------------:|----------:|--------------:|------------:|--------------:|------------------:|----------------:|-----------------------:|
| Claim 1 Speech (A2 R01+R03 vs R01)                        | full_speech         | test       | R01           | A2_DUAL_FUSION:R01+R03:with_abstain              |      0.941  |          0.9392 |       -0.0018 |    0.1458 |        0.0625 |     -0.0833 |        0.9167 |            0.9375 |          0.0208 |                 0.1042 |
| Claim 1 Speech (A1 VAD vs Raw R03)                        | full_speech         | test       | R03           | A1_VAD_VS_UNIFORM:R03:vad_mean                   |      0.9722 |          0.9288 |       -0.0434 |    0.0833 |        0.1042 |      0.0209 |        0.875  |            0.8542 |         -0.0208 |                 0      |
| Claim 1 Speech (A1 VAD vs Raw R01)                        | full_speech         | test       | R01           | A1_VAD_VS_UNIFORM:R01:vad_mean                   |      0.941  |          0.9392 |       -0.0018 |    0.1458 |        0.125  |     -0.0208 |        0.9167 |            0.9375 |          0.0208 |                 0      |
| Claim 3 Recording Integrity (A4 Corroborated vs Raw Disc) | recording_integrity | test       | RAW_CONV_DISC | A4_BLIND:A4_CONV:primary                         |      0.4568 |          0.6049 |        0.1481 |    0.6111 |        0.3889 |     -0.2222 |        0.5556 |            0.6111 |          0.0555 |                 0      |
| Claim 5 Music (A6 Multi-Win Blend vs SONICS-5s)           | music               | test       | R06a          | A6_MUSIC_APPLIED:R06a+R07:primary                |      0.6914 |          0.7654 |        0.074  |    0.5    |        0.4444 |     -0.0556 |        0.6667 |            0.7222 |          0.0555 |                 0      |
| Claim 6 Singing (Demucs+Ensemble vs Raw R08a)             | singing             | test       | R08a          | A6_SINGING_DEMUCS:Demucs+CtrSVDD+ToolDF:primary  |      1      |          1      |        0      |    0      |        0      |      0      |        0.75   |            0.5    |         -0.25   |                 0      |
| Claim 7 Mixture Speech Head (Demucs vs Raw R10 Speech)    | sound_and_mixtures  | test       | R10_speech_VL | A6_MIXTURE_DUAL_HEAD:Demucs+SepAware:speech_head |      0.5556 |          0.5185 |       -0.0371 |    0.4444 |        0.3889 |     -0.0555 |        0.5    |            0.5    |          0      |                 0      |
| Claim 7 Mixture Env Head (Demucs vs Raw R09_TTA)          | sound_and_mixtures  | test       | R09_TTA       | A6_MIXTURE_DUAL_HEAD:Demucs+SepAware:env_head    |      0.9877 |          0.9506 |       -0.0371 |    0.1111 |        0.1111 |      0      |        0.8333 |            0.6111 |         -0.2222 |                 0      |
| Claim 4 Delivery Diagnostics (A5 Routed vs Raw R03)       | diagnostic_delivery | diagnostic | R03           | A5_QUALITY_ROUTING:R03:primary                   |      0.8333 |          0.8333 |        0      |    0.3333 |        0.3333 |      0      |        0.7917 |            0.7917 |          0      |                 0.0833 |

---

## 3. Channel Robustness, Languages & Generator Generalization

| model_id   | slice_type             | slice_value          |   n_scored |   auroc |   balanced_accuracy |    fpr |
|:-----------|:-----------------------|:---------------------|-----------:|--------:|--------------------:|-------:|
| R01        | delivery_condition     | actual_room_replay   |          4 |  1      |              1      | 0      |
| R01        | delivery_condition     | sim_clipped          |          4 |  1      |              1      | 0      |
| R01        | delivery_condition     | sim_narrowband_8k    |          6 |  1      |              1      | 0      |
| R01        | delivery_condition     | sim_noise_10db       |          5 |  1      |              0.8333 | 0      |
| R01        | delivery_condition     | sim_opus_24k         |          5 |  1      |              1      | 0      |
| R01        | language_test          | en                   |         24 |  0.9375 |              0.875  | 0.25   |
| R01        | language_test          | es                   |          2 |  1      |              1      | 0      |
| R01        | language_test          | fr                   |          2 |  1      |              1      | 0      |
| R01        | language_test          | hi                   |         18 |  1      |              0.9444 | 0      |
| R01        | language_test          | pl                   |          2 |  1      |              1      | 0      |
| R01        | generator_vs_real_test | GradTTS              |         25 |  1      |              0.9375 | 0.125  |
| R01        | generator_vs_real_test | MASKGCT              |         27 |  0.9722 |              0.9375 | 0.125  |
| R01        | generator_vs_real_test | NS3                  |         25 |  0.9583 |              0.9375 | 0.125  |
| R01        | generator_vs_real_test | NaturalSpeech2       |         25 |  1      |              0.9375 | 0.125  |
| R01        | generator_vs_real_test | PflowTTS             |         26 |  0.9375 |              0.9375 | 0.125  |
| R01        | generator_vs_real_test | SIMPLESPEECH1        |         25 |  1      |              0.9375 | 0.125  |
| R01        | generator_vs_real_test | StyleTTS2            |         25 |  0.9583 |              0.9375 | 0.125  |
| R01        | generator_vs_real_test | edge-tts-hindi       |         30 |  0.8958 |              0.8542 | 0.125  |
| R01        | generator_vs_real_test | mms-tts-hin          |         27 |  0.9444 |              0.9375 | 0.125  |
| R01        | generator_vs_real_test | replaydf_bark        |         27 |  0.9167 |              0.9375 | 0.125  |
| R01        | generator_vs_real_test | unidatapro_synthetic |         26 |  0.9583 |              0.9375 | 0.125  |
| R02        | delivery_condition     | actual_room_replay   |          4 |  1      |              0.5    | 0      |
| R02        | delivery_condition     | sim_clipped          |          4 |  0.75   |              0.5    | 0      |
| R02        | delivery_condition     | sim_narrowband_8k    |          6 |  0.5556 |              0.5    | 0      |
| R02        | delivery_condition     | sim_noise_10db       |          5 |  1      |              0.5    | 0      |
| R02        | delivery_condition     | sim_opus_24k         |          5 |  0.3333 |              0.5    | 0      |
| R02        | language_test          | en                   |         24 |  0.4792 |              0.5    | 0      |
| R02        | language_test          | es                   |          2 |  1      |              0.5    | 0      |
| R02        | language_test          | fr                   |          2 |  1      |              0.5    | 0      |
| R02        | language_test          | hi                   |         18 |  0.5556 |              0.4444 | 0.1111 |
| R02        | language_test          | pl                   |          2 |  1      |              0.5    | 0      |
| R02        | generator_vs_real_test | GradTTS              |         25 |  0.125  |              0.4792 | 0.0417 |
| R02        | generator_vs_real_test | MASKGCT              |         27 |  0.6111 |              0.4792 | 0.0417 |
| R02        | generator_vs_real_test | NS3                  |         25 |  0.0833 |              0.4792 | 0.0417 |
| R02        | generator_vs_real_test | NaturalSpeech2       |         25 |  0.25   |              0.4792 | 0.0417 |
| R02        | generator_vs_real_test | PflowTTS             |         26 |  0.2083 |              0.4792 | 0.0417 |
| R02        | generator_vs_real_test | SIMPLESPEECH1        |         25 |  0.5    |              0.4792 | 0.0417 |
| R02        | generator_vs_real_test | StyleTTS2            |         25 |  0.4167 |              0.4792 | 0.0417 |
| R02        | generator_vs_real_test | edge-tts-hindi       |         30 |  0.75   |              0.4792 | 0.0417 |
| R02        | generator_vs_real_test | mms-tts-hin          |         27 |  0.5972 |              0.4792 | 0.0417 |
| R02        | generator_vs_real_test | replaydf_bark        |         27 |  0.7778 |              0.4792 | 0.0417 |
| R02        | generator_vs_real_test | unidatapro_synthetic |         26 |  0.2292 |              0.4792 | 0.0417 |
| R03        | delivery_condition     | actual_room_replay   |          4 |  1      |              0.75   | 0      |
| R03        | delivery_condition     | sim_clipped          |          4 |  1      |              0.75   | 0.5    |
| R03        | delivery_condition     | sim_narrowband_8k    |          6 |  1      |              1      | 0      |
| R03        | delivery_condition     | sim_noise_10db       |          5 |  0.6667 |              0.6667 | 0      |
| R03        | delivery_condition     | sim_opus_24k         |          5 |  1      |              0.8333 | 0.3333 |
| R03        | language_test          | en                   |         24 |  0.9861 |              0.7917 | 0.4167 |
| R03        | language_test          | es                   |          2 |  1      |              1      | 0      |
| R03        | language_test          | fr                   |          2 |  1      |              0.5    | 0      |
| R03        | language_test          | hi                   |         18 |  1      |              1      | 0      |
| R03        | language_test          | pl                   |          2 |  1      |              1      | 0      |
| R03        | generator_vs_real_test | GradTTS              |         25 |  1      |              0.8958 | 0.2083 |
| R03        | generator_vs_real_test | MASKGCT              |         27 |  1      |              0.8958 | 0.2083 |
| R03        | generator_vs_real_test | NS3                  |         25 |  1      |              0.8958 | 0.2083 |
| R03        | generator_vs_real_test | NaturalSpeech2       |         25 |  1      |              0.8958 | 0.2083 |
| R03        | generator_vs_real_test | PflowTTS             |         26 |  1      |              0.8958 | 0.2083 |
| R03        | generator_vs_real_test | SIMPLESPEECH1        |         25 |  1      |              0.8958 | 0.2083 |
| R03        | generator_vs_real_test | StyleTTS2            |         25 |  1      |              0.8958 | 0.2083 |
| R03        | generator_vs_real_test | edge-tts-hindi       |         30 |  1      |              0.8958 | 0.2083 |
| R03        | generator_vs_real_test | mms-tts-hin          |         27 |  0.9306 |              0.8958 | 0.2083 |
| R03        | generator_vs_real_test | replaydf_bark        |         27 |  0.875  |              0.7292 | 0.2083 |
| R03        | generator_vs_real_test | unidatapro_synthetic |         26 |  0.9583 |              0.8958 | 0.2083 |
| R04        | delivery_condition     | actual_room_replay   |          4 |  1      |              1      | 0      |
| R04        | delivery_condition     | sim_clipped          |          4 |  1      |              1      | 0      |
| R04        | delivery_condition     | sim_narrowband_8k    |          6 |  1      |              1      | 0      |
| R04        | delivery_condition     | sim_noise_10db       |          5 |  1      |              0.6667 | 0      |
| R04        | delivery_condition     | sim_opus_24k         |          5 |  1      |              1      | 0      |
| R04        | language_test          | en                   |         24 |  0.9444 |              0.8333 | 0.1667 |
| R04        | language_test          | es                   |          2 |  1      |              1      | 0      |
| R04        | language_test          | fr                   |          2 |  1      |              1      | 0      |
| R04        | language_test          | hi                   |         18 |  1      |              0.8889 | 0.2222 |
| R04        | language_test          | pl                   |          2 |  1      |              1      | 0      |
| R04        | generator_vs_real_test | GradTTS              |         25 |  1      |              0.9167 | 0.1667 |
| R04        | generator_vs_real_test | MASKGCT              |         27 |  1      |              0.9167 | 0.1667 |
| R04        | generator_vs_real_test | NS3                  |         25 |  1      |              0.9167 | 0.1667 |
| R04        | generator_vs_real_test | NaturalSpeech2       |         25 |  1      |              0.9167 | 0.1667 |
| R04        | generator_vs_real_test | PflowTTS             |         26 |  0.9792 |              0.9167 | 0.1667 |
| R04        | generator_vs_real_test | SIMPLESPEECH1        |         25 |  1      |              0.9167 | 0.1667 |
| R04        | generator_vs_real_test | StyleTTS2            |         25 |  1      |              0.9167 | 0.1667 |

---

## 4. Runtime, VRAM & Precision Parity Telemetry

| model_id          | device   | precision   |   cold_load_ms |   median_warm_total_ms |   p95_total_ms |   median_decode_ms |   median_infer_ms |   peak_vram_mb |   fp16_max_delta | fp16_overflow   | quick_analysis_candidate   |
|:------------------|:---------|:------------|---------------:|-----------------------:|---------------:|-------------------:|------------------:|---------------:|-----------------:|:----------------|:---------------------------|
| R01               | cuda     | fp32        |       10761    |                 209.14 |         268.76 |             107.22 |             92.45 |        2282.34 |         1e-06    | False           | False                      |
| R02               | cuda     | fp32        |         199.65 |                 119.4  |         135.63 |              94.38 |             22.45 |         192.5  |         2.9e-05  | False           | True                       |
| R03               | cuda     | fp32        |        5535.05 |                 142.7  |         255.36 |              93.61 |             46.92 |        1593.1  |         0.015226 | False           | False                      |
| R04               | cuda     | fp32        |        5537.01 |                 149.56 |         174.38 |              95.26 |             54.14 |        1780.79 |         0        | False           | False                      |
| R05               | cuda     | fp32        |        5547.02 |                 158.13 |         397.66 |              93.87 |             65.15 |        2225.03 |         2.5e-05  | False           | False                      |
| R06a              | cuda     | fp32        |        1062.12 |                 144.45 |         678.09 |             131.08 |             12.36 |          77.65 |         0.000244 | False           | True                       |
| R06b              | cuda     | fp32        |         322.79 |                 195    |         361.06 |             147.38 |             50    |         185.43 |         2.1e-05  | False           | True                       |
| R07               | cpu      | fp32        |         108.04 |                 162.94 |         258.56 |             158.18 |              0.21 |           0    |       nan        |                 | True                       |
| R08a              | cuda     | fp32        |          96.55 |                 147.97 |        1140.16 |             125    |             20.69 |          18.87 |       nan        |                 | True                       |
| R08b              | cuda     | fp32        |          79.12 |                 143.87 |         162.44 |             122.23 |             20.27 |          22.68 |       nan        |                 | True                       |
| R09_ATA           | cuda     | fp32        |        2754.27 |                 149.03 |         161.83 |             100.06 |             47.84 |         391.12 |       nan        | True            | True                       |
| R09_TTA           | cuda     | fp32        |        3174.03 |                 158.53 |         237.49 |             105.22 |             50.41 |         391.12 |       nan        | True            | True                       |
| R10_music_VL      | cuda     | fp32        |        5187.19 |                 193.44 |         277.1  |             147.69 |             44.55 |        1320.93 |         0.003708 | False           | True                       |
| R10_singing_VL    | cuda     | fp32        |        5262.5  |                 167.98 |         191.84 |             121.81 |             43.97 |        1320.93 |         0.005669 | False           | True                       |
| R10_sound_VL      | cuda     | fp32        |        5666.98 |                 147.65 |         161.31 |              94.4  |             52.02 |        1320.93 |         3e-06    | False           | True                       |
| R10_sound_VL_Aug  | cuda     | fp32        |        5258.24 |                 141.97 |         158.46 |              93.35 |             45.32 |        1320.93 |         1.1e-05  | False           | True                       |
| R10_speech_VL     | cuda     | fp32        |        5623.51 |                 150.17 |         178.1  |             102.1  |             47.95 |        1320.93 |         0.014242 | False           | True                       |
| R10_speech_VL_Aug | cuda     | fp32        |        5307.98 |                 147.47 |         171.58 |              96.94 |             49.7  |        1320.93 |         0        | False           | True                       |
| RAW_CONV_DISC     | cpu      | fp32        |           0    |                 100.97 |         116.15 |              96.06 |              5.03 |           0    |       nan        |                 | True                       |

---

## 5. AV Sync, C2PA Provenance, Watermarking, 120s Music & Reference Comparison

- **AV Sync & Provenance (`diagnostic_av`, n=8)**: SyncNet signed lag + container PTS correction + C2PA manifest validation + AudioSeal 16-bit watermark check executed.
| clip_id             | condition          | sync_status   |   sync_conf |   raw_lag_ms |   pts_offset_ms |   corrected_lag_ms |   expected_lag_ms |   abs_err_raw_ms |   abs_err_corr_ms | c2pa_status      |   audioseal_prob | audioseal_detected   |
|:--------------------|:-------------------|:--------------|------------:|-------------:|----------------:|-------------------:|------------------:|-----------------:|------------------:|:-----------------|-----------------:|:---------------------|
| DIAG_AV_ALIGNED_01  | aligned_av         | inconclusive  |      0.0519 |       -597.6 |               0 |             -597.6 |                 0 |            597.6 |             597.6 | no_c2pa_manifest |         0.003685 | False                |
| DIAG_AV_ALIGNED_02  | aligned_av         | inconclusive  |      0.4232 |        465.2 |               0 |              465.2 |                 0 |            465.2 |             465.2 | no_c2pa_manifest |         0.000273 | False                |
| DIAG_AV_ADV150_01   | shift_plus_150ms   | inconclusive  |      0.0466 |          0   |               0 |                0   |               150 |            150   |             150   | no_c2pa_manifest |         0.000304 | False                |
| DIAG_AV_LAG150_01   | shift_minus_150ms  | inconclusive  |      0.0643 |       -517.9 |               0 |             -517.9 |              -150 |            367.9 |             367.9 | no_c2pa_manifest |         0.000855 | False                |
| DIAG_AV_SYNTH_01    | synth_speech_av    | inconclusive  |      0      |        nan   |               0 |              nan   |               nan |            nan   |             nan   | no_c2pa_manifest |         0.007631 | False                |
| DIAG_AV_SYNTH_02    | synth_speech_av    | inconclusive  |      0.3186 |        465.2 |               0 |              465.2 |               nan |            nan   |             nan   | no_c2pa_manifest |         0.051711 | False                |
| DIAG_AV_VISMANIP_01 | visual_dub_reenact | inconclusive  |      1.2017 |        519.5 |               0 |              519.5 |               nan |            nan   |             nan   | no_c2pa_manifest |         0        | False                |
| DIAG_AV_DUAL_01     | dual_av_synth      | inconclusive  |      0.15   |       -432.1 |               0 |             -432.1 |               nan |            nan   |             nan   | no_c2pa_manifest |         0.000473 | False                |

- **Reference Comparison (`A4_REF`, n=44)**: Same-recording acoustic matching & time-aligned structural residual verification evaluated against clean parents and negative controls.
| clip_id                                           | cohort              | condition         | variant           | matched   |   peak_corr |   offset_s |   aligned_rmse |   n_changed_spans |
|:--------------------------------------------------|:--------------------|:------------------|:------------------|:----------|------------:|-----------:|---------------:|------------------:|
| C3_EDIT_CUT_JOIN_D00                              | recording_integrity | clean             | unrelated_control | True      |      1.0102 |     0      |        0       |                 0 |
| C3_EDIT_COPY_REPEAT_D01                           | recording_integrity | clean             | unrelated_control | False     |      0.1203 |     0.6171 |      nan       |                 0 |
| C3_EDIT_SILENCE_INSERT_D02                        | recording_integrity | clean             | unrelated_control | False     |      0.0416 |    -1.8211 |      nan       |                 0 |
| C3_CTRL_NATURAL_PAUSE_D00                         | recording_integrity | natural_pause     | unrelated_control | False     |      0.165  |     2.5062 |      nan       |                 0 |
| C3_CTRL_SPEAKER_CHANGE_D01                        | recording_integrity | speaker_change    | unrelated_control | True      |      0.5512 |     0      |        0.05116 |                 5 |
| C3_CTRL_BENIGN_REEXPORT_D02                       | recording_integrity | benign_reexport   | unrelated_control | False     |      0.113  |     0.4267 |      nan       |                 0 |
| C3_EDIT_CUT_JOIN_T03                              | recording_integrity | clean             | unrelated_control | False     |      0.0756 |    -0.0855 |      nan       |                 0 |
| C3_EDIT_DELETION_JOIN_T04                         | recording_integrity | clean             | unrelated_control | False     |      0.0443 |    -0.2839 |      nan       |                 0 |
| C3_EDIT_DELETION_JOIN_T05                         | recording_integrity | clean             | unrelated_control | False     |      0.0762 |     0.3003 |      nan       |                 0 |
| C3_EDIT_COPY_REPEAT_T06                           | recording_integrity | clean             | unrelated_control | False     |      0.0703 |     0.1661 |      nan       |                 0 |
| C3_EDIT_SILENCE_INSERT_T07                        | recording_integrity | clean             | unrelated_control | False     |      0.0766 |    -0.5773 |      nan       |                 0 |
| C3_EDIT_DISSIMILAR_SPLICE_T08                     | recording_integrity | clean             | unrelated_control | False     |      0.1291 |   -13.8981 |      nan       |                 0 |
| C3_EDIT_DISSIMILAR_SPLICE_T09                     | recording_integrity | clean             | unrelated_control | False     |      0.0811 |    -4.6573 |      nan       |                 0 |
| C3_EDIT_OVERDUB_T10                               | recording_integrity | clean             | unrelated_control | False     |      0.106  |    -3.7279 |      nan       |                 0 |
| C3_EDIT_OVERDUB_T11                               | recording_integrity | clean             | unrelated_control | False     |      0.0571 |     0.2745 |      nan       |                 0 |
| C3_CTRL_NATURAL_PAUSE_T03                         | recording_integrity | natural_pause     | unrelated_control | False     |      0.0767 |    -1.7106 |      nan       |                 0 |
| C3_CTRL_NATURAL_PAUSE_T04                         | recording_integrity | natural_pause     | unrelated_control | False     |      0.1299 |   -12.0463 |      nan       |                 0 |
| C3_CTRL_NATURAL_PAUSE_T05                         | recording_integrity | natural_pause     | unrelated_control | False     |      0.1034 |    -6.4177 |      nan       |                 0 |
| C3_CTRL_SPEAKER_CHANGE_T06                        | recording_integrity | speaker_change    | unrelated_control | False     |      0.0896 |    -0.0855 |      nan       |                 0 |
| C3_CTRL_SPEAKER_CHANGE_T07                        | recording_integrity | speaker_change    | unrelated_control | False     |      0.069  |    -0.1293 |      nan       |                 0 |
| C3_CTRL_SPEAKER_CHANGE_T08                        | recording_integrity | speaker_change    | unrelated_control | False     |      0.0771 |    -2.7404 |      nan       |                 0 |
| C3_CTRL_BENIGN_REEXPORT_T09                       | recording_integrity | benign_reexport   | unrelated_control | False     |      0.0656 |     2.8289 |      nan       |                 0 |
| C3_CTRL_BENIGN_REEXPORT_T10                       | recording_integrity | benign_reexport   | unrelated_control | False     |      0.0766 |    -1.7106 |      nan       |                 0 |
| C3_CTRL_BENIGN_REEXPORT_T11                       | recording_integrity | benign_reexport   | unrelated_control | False     |      0.0496 |    -3.4006 |      nan       |                 0 |
| DIAG_DELIV_C1_ENG_REAL_DFADD_T00_OPUS_24K         | diagnostic_delivery | sim_opus_24k      | paired_parent     | True      |      1.3535 |     0      |        0.00501 |                 1 |
| DIAG_DELIV_C1_ENG_REAL_DFADD_T00_NARROWBAND_8K    | diagnostic_delivery | sim_narrowband_8k | paired_parent     | True      |      1.3551 |     0      |        0.00459 |                 2 |
| DIAG_DELIV_C1_ENG_REAL_DFADD_T01_NARROWBAND_8K    | diagnostic_delivery | sim_narrowband_8k | paired_parent     | True      |      1.3078 |     0      |        0.00358 |                 0 |
| DIAG_DELIV_C1_ENG_REAL_DFADD_T01_NOISE_10DB       | diagnostic_delivery | sim_noise_10db    | paired_parent     | True      |      1.2741 |     0      |        0.01634 |                 0 |
| DIAG_DELIV_C1_ENG_REAL_DFADD_T02_NOISE_10DB       | diagnostic_delivery | sim_noise_10db    | paired_parent     | True      |      0.953  |     0      |        0.01697 |                 0 |
| DIAG_DELIV_C1_ENG_REAL_DFADD_T02_CLIPPED          | diagnostic_delivery | sim_clipped       | paired_parent     | True      |      0.9776 |     0      |        0.04469 |                 1 |
| DIAG_DELIV_C1_ENG_REAL_DFADD_T03_CLIPPED          | diagnostic_delivery | sim_clipped       | paired_parent     | True      |      1.2015 |     0      |        0.00351 |                 0 |
| DIAG_DELIV_C1_ENG_REAL_DFADD_T03_OPUS_24K         | diagnostic_delivery | sim_opus_24k      | paired_parent     | True      |      1.1986 |     0      |        0.00261 |                 0 |
| DIAG_DELIV_C1_ENG_REAL_DFADD_T04_OPUS_24K         | diagnostic_delivery | sim_opus_24k      | paired_parent     | True      |      0.9924 |     0      |        0.00559 |                 0 |
| DIAG_DELIV_C1_ENG_REAL_DFADD_T04_NARROWBAND_8K    | diagnostic_delivery | sim_narrowband_8k | paired_parent     | True      |      0.9879 |     0      |        0.00683 |                 2 |
| DIAG_DELIV_C1_ENG_SYN_NS2_T00_NARROWBAND_8K       | diagnostic_delivery | sim_narrowband_8k | paired_parent     | True      |      1.0223 |     0      |        0.00287 |                 0 |
| DIAG_DELIV_C1_ENG_SYN_NS2_T00_NOISE_10DB          | diagnostic_delivery | sim_noise_10db    | paired_parent     | True      |      0.9776 |     0      |        0.0197  |                 0 |
| DIAG_DELIV_C1_ENG_SYN_GRADTTS_T01_NOISE_10DB      | diagnostic_delivery | sim_noise_10db    | paired_parent     | True      |      1.1705 |     0      |        0.05065 |                 0 |
| DIAG_DELIV_C1_ENG_SYN_GRADTTS_T01_CLIPPED         | diagnostic_delivery | sim_clipped       | paired_parent     | True      |      1.1301 |     0      |        0.17579 |                 5 |
| DIAG_DELIV_C1_ENG_SYN_PFLOW_T02_CLIPPED           | diagnostic_delivery | sim_clipped       | paired_parent     | True      |      1.291  |     0      |        0.0167  |                 1 |
| DIAG_DELIV_C1_ENG_SYN_PFLOW_T02_OPUS_24K          | diagnostic_delivery | sim_opus_24k      | paired_parent     | True      |      1.2885 |     0      |        0.00539 |                 1 |
| DIAG_DELIV_C1_ENG_SYN_PFLOW_T03_OPUS_24K          | diagnostic_delivery | sim_opus_24k      | paired_parent     | True      |      1.2518 |     0      |        0.00384 |                 0 |
| DIAG_DELIV_C1_ENG_SYN_PFLOW_T03_NARROWBAND_8K     | diagnostic_delivery | sim_narrowband_8k | paired_parent     | True      |      1.2528 |     0      |        0.00278 |                 0 |
| DIAG_DELIV_C1_ENG_SYN_STYLETTS2_T04_NARROWBAND_8K | diagnostic_delivery | sim_narrowband_8k | paired_parent     | True      |      1.1775 |     0      |        0.00516 |                 0 |
| DIAG_DELIV_C1_ENG_SYN_STYLETTS2_T04_NOISE_10DB    | diagnostic_delivery | sim_noise_10db    | paired_parent     | True      |      1.1427 |     0      |        0.01631 |                 0 |

- **Bounded 120s Music Diagnostic (`music_120s_diagnostic.csv`)**: Full-length >100s Suno/Udio tracks (`FMA Large` 30s genuine excerpts documented separately due to full-track CC licensing cap).
| file                                |   sonics_120s |   sonics_120s_ms |   sonics_5s_3win |   fakeprint |
|:------------------------------------|--------------:|-----------------:|-----------------:|------------:|
| LONG_AI_SUNO_C4_MUS_AI_SUNO_T01.mp3 |      0.959468 |           227.06 |         0.940415 |    0.99962  |
| LONG_AI_UDIO_C4_MUS_AI_UDIO_T02.mp3 |      0.978937 |           212.24 |         0.822441 |    0.998565 |

- **Blocked / Bounded Research Candidate**: `R11` (`VeriSpoof-Plus`, `6.36 GB` BF16 weights + KV cache, requires `transformers>=5.13`, license `CC-BY-NC-4.0`) recorded explicitly as `BLOCKED_HARDWARE_AND_ENV` (never counted as scored).
