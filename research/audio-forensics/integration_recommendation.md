# KalDrishti Audio Forensics Integration Recommendation

Based strictly on measured held-out test accuracy, calibration stability, latency, and RTX 3060 6 GB VRAM usage from `2026-11-30`:

## 1. KalDrishti Quick Analysis Candidates (< 600 ms warm, <= 1.5 GB VRAM, Permissive/Embeddable)
| model_id          | device   |   cold_load_ms |   median_warm_total_ms |   peak_vram_mb |   fp16_max_delta |
|:------------------|:---------|---------------:|-----------------------:|---------------:|-----------------:|
| R02               | cuda     |         199.65 |                 119.4  |         192.5  |         2.9e-05  |
| R06a              | cuda     |        1062.12 |                 144.45 |          77.65 |         0.000244 |
| R06b              | cuda     |         322.79 |                 195    |         185.43 |         2.1e-05  |
| R07               | cpu      |         108.04 |                 162.94 |           0    |       nan        |
| R08a              | cuda     |          96.55 |                 147.97 |          18.87 |       nan        |
| R08b              | cuda     |          79.12 |                 143.87 |          22.68 |       nan        |
| R09_ATA           | cuda     |        2754.27 |                 149.03 |         391.12 |       nan        |
| R09_TTA           | cuda     |        3174.03 |                 158.53 |         391.12 |       nan        |
| R10_music_VL      | cuda     |        5187.19 |                 193.44 |        1320.93 |         0.003708 |
| R10_singing_VL    | cuda     |        5262.5  |                 167.98 |        1320.93 |         0.005669 |
| R10_sound_VL      | cuda     |        5666.98 |                 147.65 |        1320.93 |         3e-06    |
| R10_sound_VL_Aug  | cuda     |        5258.24 |                 141.97 |        1320.93 |         1.1e-05  |
| R10_speech_VL     | cuda     |        5623.51 |                 150.17 |        1320.93 |         0.014242 |
| R10_speech_VL_Aug | cuda     |        5307.98 |                 147.47 |        1320.93 |         0        |
| RAW_CONV_DISC     | cpu      |           0    |                 100.97 |           0    |       nan        |

## 2. Audio Forensics Analysis (Deep Pipeline Tier)
- **Full Speech Verification (`Claim 1`)**: Combine **Mode 2 `A1` Silero-VAD gating** with dual independent models (`R01+R03`) using **dev-calibrated monotonic bounds & `A2` disagreement abstention (`delta=0.45`)**, reporting three-channel evidence (`model_indication`, `signal_observation`, `reference_comparison`). Note research-only weights (`R03` `CC-BY-NC-SA-4.0`, `R04`) vs Apache/MIT deployable `R01` `Pellav2` / `R02` `AASIST` / `R10` `ToolDF`.
- **Partial Speech (`Claim 2`)**: Deploy **Applied `A3` VAD-gated localization + `A4` corroborated boundary join**, never un-gated raw `PartialSpoof` (`R05`) which triggers false alarms on silence boundaries.
- **Conventional Edits & Reference Diff (`Claims 3 & 8`)**: Deploy **Applied `A4` corroborated multi-cue detector** + acoustic reference alignment (`<100 ms` CPU) rather than raw peak-derivative baseline.
- **Music & Singing (`Claims 5 & 6`)**: Deploy `SONICS SpecTTTra-Alpha-5s` multi-window scan (`R06a`, MIT) + `Fakeprint` (`R07`, MIT) for Suno/Udio artifacts; keep `CtrSVDD` (`R08a/b`) marked academic/research-only unless retrained on fixed-length balanced studio vocals.
- **Mixtures (`Claim 7`)**: Always separate stems with `HTDemucs` (`T05`) before running independent speech (`speech_head`) vs background (`env_head`) detectors (`R09_TTA` FP32 + `R10_sound_VL_Aug`) — never infer human vs synthetic speaker status from background environmental detectors.
- **AV Sync & Provenance (`Claim 8`)**: Wire FFprobe container `audio_start_time_s - video_start_time_s` PTS correction alongside SyncNet, `c2pa-python`, and `AudioSeal` (eager PyTorch mode on Windows).
