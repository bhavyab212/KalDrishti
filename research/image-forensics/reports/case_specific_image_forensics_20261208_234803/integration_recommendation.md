# KalDrishti Integration Recommendation

Generated from reproducible run `case_specific_image_forensics_20261208_234803`.

## 1. Quick Analysis vs Forensic Analysis Winners (Measured Holdout)

| Case | Forensic Winner | Forensic Holdout AUC | Forensic bAcc | Quick Winner | Quick Holdout AUC | Quick bAcc |
|---|---|---:|---:|---|---:|---:|
| W | `W_Forensic_Ensemble` | 0.9975 | 0.9765 | `W_Quick_Ensemble` | 0.9893 | 0.9587 |
| F | `F_YuNet_fsfm_max` | 0.9286 | 0.8036 | `gend_crop` | 0.9054 | 0.8400 |
| P | `P_Forensic_Loc_Ensemble` | 0.8937 | 0.8488 | `trufor_ph3` | 0.6841 | 0.6367 |
| B | `B_reference_diff` | 0.8357 | 0.8157 | `fullimg_trufor_ph3` | 0.7708 | 0.6424 |
| T | `T_ZeroOverlap_Forensic_Ensemble` | 0.8220 | 0.7326 | `trufor_ph3` | 0.8680 | 0.8158 |
| E | `smaug_3crop` | 0.9097 | 0.8333 | `detectra_v1` | 0.6806 | 0.6042 |
| R | `R_Homography_SIFT_AKAZE` | 0.8030 | 0.8438 | `R_App_Affine_SIFT` | 0.8049 | 0.8542 |
| V | `-` | nan | nan | `C2PA_Node_ValidateCredentials` | 1.0000 | 1.0000 |
| C | `C_Multimodal_Ensemble` | 0.8715 | 0.7831 | `clip_vit_l14` | 0.8675 | 0.7835 |

## 2. Production Bugs & Fixes Validated in This Benchmark
1. **FSFM Class Polarity Inversion:** Prior Phase B (`fsfm_predictions_case_f.csv`) treated `probs[1]` as fake, when `probs[0]` is fake (explaining Phase B AUC=0.272). Correcting to `1 - probs[1]` restores positive discrimination.
2. **DinoLizer Sliding Windows vs Single Resize:** Replacing `Resize((504,504))` with official `504x504` stride-128/252 sliding windows + spatial pooling recovers fine partial-edit localization.
3. **RelayFormer Dynamic Padding + Cutoff Calibration:** Using native `A.PadIfNeeded` and calibrating thresholds on `cal` fixes Phase B's 50% bAcc collapse.
4. **MaskCLIP Checkpoint Mismatch:** Old `MaskCLIP_sd15_20241103_17_45_16.pth` (`SideCLIP`) collapsed to `1.0000` under `OpenSDI` code; documented cleanly.
5. **Checkpoint Alias Audit:** AppData `image_aigi` and `image_aigi_vitbase` share identical SHA-256 (`4f5d0d4e8e6475fa` = `dima806/ai_vs_real_image_detection`); `commfor_384` (`b89f3627...`) and `detectra_v1` (`6ba0d020...`) are verified distinct weights.

## 3. Recommended Pipeline Architecture (`KalDrishti-Rebuild`)
- **Step 0 (Provenance & Reference Pre-Check):** Run `@contentauth/c2pa-node` (`validateCredentials`) first (~2–15 ms). If valid C2PA indicates AI origin AND signature+binding pass, route straight to AI provenance badge while still surfacing local edits if edited post-capture. If a reference is provided, run `register_and_compare_reference` (`ECC/ORB + dense SSIM/L1 diff`).
- **Quick Analysis Mode (Single GPU Pass Budget <= 2s):** Run `smaug_1crop` / `detectra_v1` + `yunet_2023mar` + `fsfm`/`gend` + `trufor_ph3` + `clip_vit_l14` (only when caption present).
- **Forensic Analysis Mode (6 GB VRAM Sequential Swapping):** Run `smaug_3crop + spai + detectra_v1 + commfor_384` ensemble for Whole-Image; multi-face `YuNet` + `fsfm + dfd_hr + sbi_detector + gend` for Face; `trufor_ph3 + diffusionprint_trufor + dinolizer_sliding + relayformer_dynamic` + Classical SIFT-RANSAC copy-move for Partial/Background/Traditional tampering; separate Foreground-vs-Background boundary mask pooling for Case B; and `CLIP ViT-L/14 + BLIP ITM + Qwen3-VL 4B` for Context/Explanation.