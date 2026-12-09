# KalDrishti Video Forensics Integration Recommendation

## 1. Practical Local Stack for RTX 3060 (6 GiB VRAM)
All recommended components fit sequentially within **<= 3999.3 MB (3.91 GiB) peak VRAM** on Windows 11 with CUDA 12.4:
1. **Whole-Video Synthesis Screening (`full_synthesis`)**:
   - **Primary**: **R14c Smaug** (`1.0` test AUROC on ComGenVid, `965.7 MB` VRAM in BF16, ~`6.2s` warm median) + **R01 MARS** (`0.8642` test AUROC, `3999.35 MB` peak VRAM, ~`8.3s` warm median).
   - **Applied Shot-Aware Windows (`A1_mars`)**: `A1_mars` (`target_frames=64` FP32, `3999.35 MB` peak VRAM, ~`27.2s` warm median) achieves `0.8642` AUROC vs raw `R01` `0.8642` (paired ΔAUROC `+0.0000`, ΔBalAcc `-0.1111`).
   - **Applied Fusion (`A3`)**: Fusing visual + dynamics + screening (`A3`: `0.7407` AUROC vs `R02` alone `0.5185`, `+0.2222` AUROC / `+0.1111` BalAcc; `A3_d3_plus_stall` shifts `+0.0618` AUROC over `A3` by adding `R06b` STALL). Re-weight `A3` around `R01 MARS` + `R14c Smaug` + `R06b/R07` in the next dev calibration cycle rather than `R02 DFD-HR` (`0.5185` AUROC standalone).
2. **Facial Manipulation (`facial_manipulation`)**:
   - **Primary**: **R14b DinoLizer** (`0.8393` test AUROC, `0.0 MB` VRAM on timed backend, `15.1s` warm median) + **R04b FTCN** (`0.5536` on `facial_manipulation`, **`0.8154` AUROC** on `speech_av_edits` visual animations; `1160.97 MB` VRAM, ~`2.3s` warm median).
   - **Hold on `A2` Tracked Recipe**: `A2` regressed (`0.3673` AUROC, `4` FPs vs `R05` `0.5612` / `0` FP) due to Haar-cascade face-box jitter; replace Haar tracking with RetinaFace/MediaPipe landmarks before integrating multi-track `A2`.
3. **Regional Visual Edits (`regional_visual_edit`)**:
   - **Triage**: **A4 Blind** (`R14a TruFor` + `R14b DinoLizer` persistent masks, `2172.81 MB` peak VRAM, ~`3.6s` warm median) yields `0.2272` mean blind pixel IoU (`0.0700` false-flagged area on controls) — suitable for **reviewer triage** only, while `R14c Smaug` (`0.7361`) and `R14b DinoLizer` (`0.6667`) provide stronger clip-level regional screening than `R14a` (`0.4722`). Note that under dev calibration (`threshold=0.885`, inconclusive band `[0.835, 0.935]`), blind `A4` scores span `[0.2036, 0.8065]` across all 80 test clips, yielding `0/80` flagged (`0.0` sensitivity).
   - **Reference-Assisted Mode**: Deploy **A4 Reference-Assisted Subtraction** whenever the reviewer supplies an original source clip (`0.3679` mean IoU, up to `0.9429` on aligned splices).
4. **Temporal Edits (`temporal_edit`)**:
   - Deploy **A5 Continuity** (PyAV PTS + dHash/MSE + shot-cut suppression, `0.0 MB` VRAM, ~`2.1s` warm median CPU) as a **reviewer triage lead generator** (`+0.1750` AUROC vs `R07 D3`, FPs `5` -> `2`, though `3.63` false triggers/min on static authentic frames and `0.0109` tIoU prevent automated verdicts).
5. **Synthetic Speech & AV Sync (`synthetic_speech` / `audio_video_synchronization`)**:
   - **Strict Separation**: Keep `synthetic_speech` and `av_sync` separate in the UI.
   - **Caution on Speech Models**: `R11a AASIST-Orig` (`193.0 MB` VRAM, `66.4 ms`, mean `0.8823`, speech-only AUROC `0.7099`) flags compressed authentic AAC audio, while `R11b AASIST-ASV5` (`193.0 MB` VRAM, `63.43 ms`, mean `0.0504`, speech-only AUROC `0.2716`) misses many compressed TTS/ANAKIN speech edits. Windowed `A6` (`525.97 MB` VRAM, speech-only AUROC `0.2593`, paired ΔAUROC vs `R11b` on pooled AV `+0.0769`; note `A6.applied_score` also incorporates SyncNet's desync sigmoid when `sync_confidence > 1.5`, whereas `A7` routes `synthetic_speech` strictly on `synthetic_speech_score`). Do NOT ship uncalibrated AASIST as an automated verdict on AAC-compressed MP4s.
   - **SyncNet (`R12`)**: Useful as an inconclusive/triage offset indicator ONLY when sync confidence >= 1.5 (`524.33 MB` VRAM); low confidence (`< 1.0` on `17/18` speech/AV test clips) yields `419 ms` MAE (`15.0%` within 100 ms).

## 2. Readiness Classification by Method
- **Ready for App Pilot (with abstention & clear scope labels)**: `R14c Smaug` (AI-generated video screening), `R01 MARS` (full synthesis), `R14b DinoLizer` (facial/portrait & localized edit screening), `R04b FTCN` (talking-head / AV visual manipulation), `A3` Multi-Family Fusion, `A4` Reference-Assisted Subtraction (when original supplied).
- **Reviewer Triage Only (Not Automated Verdict)**: `A4` Blind Localization (`R14a TruFor` + `R14b DinoLizer` masks), `A5` Temporal Continuity, `R12 SyncNet` / `A6` Sync, `R05 SBI`, `R06b STALL-DINOv3`, `R07 D3`, `R02 DFD-HR`, `R03 GenD-PE`.
- **Blocked / Hold**: `A2` (Haar-tracked regression — needs landmark tracker upgrade), `R11a/R11b AASIST` & `A6` Speech (AAC domain-shift recalibration needed), `R04a TALL`, `R08 DeMamba`, `R10a/b VideoFACT`, `R13 BA-TFD+` (missing/unreleased weights), `R09a/b Qwen2.5ViT` (>6 GB VRAM).

## 3. Next Validation Needed Before User-Facing Claims
1. Unauthenticated/authorized `DF26` & `LAV-DF` expansion to test `R14c Smaug` / `R01 MARS` on newer I2V/T2V generators and localized AV speech boundaries.
2. Replace OpenCV Haar cascade in `A2` and `R12` with RetinaFace/MediaPipe landmarks and re-test paired face-tracking delta.
3. Fine-tune / calibrate `AASIST` on MP4 AAC-reencoded speech vs clean AAC controls before enabling automated synthetic-speech flags.
4. Suppress static-camera background stillness in `A5` freeze detection (requiring optical-flow / background motion discontinuity) to cut false triggers/min below 0.5/min.
