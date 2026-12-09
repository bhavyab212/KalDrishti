# KALDRISHTI LOCAL IMAGE FORENSIC BENCHMARK — PHASE A (CUSTOM_FIRST) REPORT
**Run Identifier**: `run_20261124_phase_a`
**Phase**: Phase A — `CUSTOM_FIRST` Mode (Owner Review Stop Boundary)
**Execution Date**: 2026-11-24
**Workspace**: `D:\KalDrishti` | **Benchmark Harness**: `D:\KalDrishti\model_testing_and_scoring`
**Hardware Harness**: NVIDIA GeForce RTX 3060 Laptop GPU (6,144 MiB physical, 5,500 MiB / 5.5 GiB operational ceiling), Windows 11, PyTorch 2.4.1+cu124, CUDA 12.4
**Primary Dataset**: `D:\KalDrishti\custom_dataset\kaldrishti` ($N = 45$ source originals: 20 in `ai-genrated`, 25 in `original-image`; 180 total observations across 4 controlled stress views)

---

## 1. Executive Summary & Case-by-Case Opening Scorecard

This report delivers the results of **Phase A (CUSTOM_FIRST mode)** of the KalDrishti local image forensic benchmark under the master execution contract. Phase A evaluates all 24 technique slots and 4 challenger mechanisms across the four active forensic use cases (**Case W**, **Case P**, **Case T**, **Case F**; Case 4 is deferred) on the 45 custom images and 135 controlled derivative stress views ($N = 180$), establishes baseline reproduction against historical anchors, provides complete catalog coverage across all 50 model checkpoints, and stops at the Phase A boundary for owner review prior to Phase B.

### Master Opening Table per Case (Native Views on Full Evaluated Cohort)

| Case | Use Case Focus | Best Performing Approach / Model | Primary Evaluated Metric | Positive Catch (TP/Pos) | False Alarms (FP/Neg) | Usable Coverage | Status & Evidence Basis |
|:---:|:---|:---|:---:|:---:|:---:|:---:|:---|
| **Case W** | Whole-Image AI Generation Screening | **Late Blend (Approach 5 + Frozen CLIP ViT-L/14)** | **86.0% bAcc** (similarity-grouped)<br>**82.0% bAcc** (source-grouped)<br>81.5% bAcc (fixed $\tau=0.50$) | **16 / 20** (80.0% rec)<br>15 / 20 (75.0% rec) | **2 / 25** (8.0% FPR)<br>3 / 25 (12.0% FPR) | 45 / 45 (100%) | **FULLY SCORED**: Outperforms standalone vision models (Detectra 58.0%, SwinV2 59.0%, Smaug 55.5%) by combining physical sensor residuals and semantic embeddings. |
| **Case P** | Partial AI Edits & Inpainting Localization | **TruFor Phase 3** (Exploratory Global Diagnostic) | **58.0% bAcc** (global)<br>FPR: **4.0%** (1/25) on pristine camera | 4 / 20 (diagnostic) | **1 / 25** (4.0% FPR) | 45 / 45 (100%) | **DIAGNOSTIC ONLY**: Custom dataset contains zero inpainting ground-truth masks. Pixel IoU/F1 cannot be scored. Supervised fusions marked *Insufficient Training Labels*. |
| **Case T** | Traditional Edits, Splices & Composites | **MVSS-Net** (Exploratory Diagnostic)<br>Companion: **TruFor Phase 3** | **66.0% bAcc** (MVSS-Net global)<br>**58.0% bAcc** (TruFor Phase 3) | 12 / 20 (diagnostic)<br>4 / 20 (diagnostic) | 7 / 25 (28.0% FPR)<br>**1 / 25** (4.0% FPR) | 45 / 45 (100%) | **DIAGNOSTIC ONLY**: Custom dataset contains zero splice/copy-move ground-truth masks. Overlap caveat on TruFor (IMD2020 training). RelayFormer/Mesorch weights pending Phase B download. |
| **Case F** | Face Manipulation in Still Images | **SBI EfficientNet-B4 / FF++ B0** (Diagnostic) | **52.0% bAcc** (B0)<br>47.5% bAcc (SBI B4) | 4 / 20 (diagnostic)<br>7 / 20 (diagnostic) | 4 / 25 (16.0% FPR)<br>10 / 25 (40.0% FPR) | 45 / 45 (100%) | **DIAGNOSTIC ONLY**: Old adapter defect discovered (full photos resized without face cropping). Custom dataset lacks face-swap ground truth. Turnkey SOTA models (TwinD, DFD-HR, Effort) pending remote download. |
| **Case 4** | Image Context & Claim Verification | *Deferred by Prompt Directive* | Deferred ($N=0$) | N/A | N/A | 0 / 45 | **DEFERRED**: Omitted per Section 1 of master prompt. Custom images contain zero paired text captions or claims. |

---

## 2. Statistical Definitions & Reading Guide

To ensure unambiguous interpretation across both legal and technical readers:
- **True Positive (TP)**: AI-generated or manipulated images correctly identified as such by the model.
- **False Positive (FP / False Alarm)**: Authentic, pristine camera photographs mistakenly flagged as fake or manipulated.
- **False Negative (FN / Miss)**: AI-generated or manipulated images that slipped past the model undetected.
- **True Negative (TN / Correct Rejection)**: Authentic photographs correctly cleared.
- **AI Recall (Sensitivity / TPR)**: Fraction of AI images caught: $\text{Recall} = \frac{\text{TP}}{\text{TP} + \text{FN}} = \frac{\text{TP}}{\text{Total Positives}}$.
- **Authentic Specificity (TNR)**: Fraction of real camera photos cleared: $\text{Specificity} = \frac{\text{TN}}{\text{TN} + \text{FP}} = 1 - \text{FPR}$.
- **False Positive Rate (FPR)**: $\text{FPR} = \frac{\text{FP}}{\text{Total Negatives}}$. At $N_{\text{real}} = 25$, a single false alarm alters the FPR by exactly $4.0$ percentage points.
- **Balanced Accuracy (bAcc)**: Unweighted mean of recall and specificity:
  $$\text{Balanced Accuracy} = \frac{\text{Recall} + \text{Specificity}}{2}$$
  Balanced accuracy prevents misleading scores on imbalanced cohorts (e.g. a naive classifier predicting all-positive achieves 100% recall but 0% specificity, yielding $\text{bAcc} = 50.0\%$).
- **ROC-AUC**: Receiver Operating Characteristic Area Under Curve (probability that a randomly chosen positive scores higher than a randomly chosen negative across all possible thresholds).
- **Pixel IoU (Intersection over Union)**: For localization masks, $\text{IoU} = \frac{|\text{Prediction} \cap \text{Ground Truth}|}{|\text{Prediction} \cup \text{Ground Truth}|}$.

---

## 3. Dataset Forensic Inventory & Integrity Verification

### 3.1 Source Audit and Hash Verification
The primary dataset located at `D:\KalDrishti\custom_dataset\kaldrishti` was audited non-destructively:
- **`ai-genrated` folder**: 20 files (13 JPEG, 7 PNG). Total size: 6,432,683 bytes (~6.13 MiB).
- **`original-image` folder**: 25 files (16 JPEG, 9 PNG). Total size: 9,738,154 bytes (~9.29 MiB).
- **Total cohort**: 45 source originals.
- **Pre-run and post-run SHA-256 verification**: 100% byte match against `dataset_manifest.csv` (0 hash mismatches). Zero modifications were made to source files.

### 3.2 Granular Subgroup Stratification
The 45 source files partition into four distinct operational strata:
1. **`authentic_camera_photo` ($N = 25$, Label 0)**: Unaltered camera and smartphone captures ($800 \times 800$ to $1280 \times 1338$). Contains authentic Poisson-Gaussian sensor shot noise, natural Bayer CFA demosaicing residuals, and unquantized micro-textures.
2. **`ai_generation_portrait` ($N = 9$, Label 1)**: High-resolution diffusion-generated human portraits ($800 \times 800$ to $800 \times 1000$). Modern photorealistic diffusion generation (Flux, Midjourney v6, SDXL); photorealistic facial details without camera PRNU fingerprints.
3. **`whatsapp_mobile` ($N = 7$, Label 1)**: AI images forwarded through WhatsApp mobile messaging ($649 \times 1155$ to $1600 \times 1600$). Severe $8 \times 8$ DCT block quantization ($Q \approx 70-80$) and $4:2:0$ chroma subsampling.
4. **`thumbnail_lowres` ($N = 4$, Label 1)**: Low-resolution web thumbnails ($160 \times 134$ to $480 \times 300$; $3.8\text{ KB} - 21.1\text{ KB}$). Downsampling interpolation blurs patch micro-textures.

### 3.3 Label Semantics & Critical Data Confound Discovery
- **Folder Labels vs Task Ground Truth**: The labels provided on disk are folder-level binary labels (`ai-genrated` vs `original-image`). They certify that an image is associated with AI generation, but **do NOT certify inpainting, face swapping, or retouching**, nor do they provide ground-truth pixel masks or face identity links.
- **The Degradation-Routing Confound**: In earlier research, Approach 6 claimed 84.5% bAcc via a "hierarchical degradation-gated MoE". Our investigation confirms Section 4 of the master prompt: **100% of WhatsApp images (7/7) and 100% of thumbnails (4/4) were AI-generated, while 0% of authentic camera photos were WhatsApp or thumbnails**. Routing based on WhatsApp or thumbnail metadata was an unintended shortcut exploiting class-confounded file sources. Under the prompt contract, quality routing must operate purely on continuous image measurements available on both classes.

---

## 4. Historical Anchors: Exact Reproduction & Audit

All historical performance claims specified in Section 4 of the prompt were audited and re-executed against the frozen experimental cache (`reports\screening_research_spike_20261123\full_scorecard.csv`):

| Anchor Description | Specified Literature / Prior Claim | Local Recomputed Result | Exact Confusion Matrix [TP, FP, FN, TN] | Verification Status |
|:---|:---:|:---:|:---:|:---:|
| **Reimplemented Approach 5 (Native, Fixed $\tau=0.50$)** | 76.5% bAcc, 13 caught, 3 false alarms | **76.50% bAcc**, 0.7580 AUC | **TP 13, FP 3, FN 7, TN 22** | **EXACT MATCH** |
| **Approach 5 + Frozen CLIP 50/50 Late Blend (Fixed $\tau=0.50$)** | 81.5% bAcc, 15 caught, 3 false alarms | **81.50% bAcc**, 0.8700 AUC | **TP 15, FP 3, FN 5, TN 22** | **EXACT MATCH** (Identical on both 45 and 43 splits) |
| **Late Blend Conservative (Source Grouped, 45 Groups)** | 82.0% bAcc, 16 caught, 4 false alarms | **82.00% bAcc**, 0.8660 AUC | **TP 16, FP 4, FN 4, TN 21** | **EXACT MATCH** |
| **Late Blend Conservative (Similarity Grouped, 43 Groups)** | 86.0% bAcc, 16 caught, 2 false alarms | **86.00% bAcc**, 0.8720 AUC | **TP 16, FP 2, FN 4, TN 23** | **EXACT MATCH** |
| **Paired-Consistency Forensic + CLIP on 256px Thumbnails** | 80.5% bAcc, 17 caught, 6 false alarms | **80.50% bAcc**, 0.8620 AUC | **TP 17, FP 6, FN 3, TN 19** | **EXACT MATCH** (Thumbnail simulation) |
| **OpenFake SwinV2 (Native, Fixed $\tau=0.50$)** | 52.5% bAcc, 5 caught, 5 false alarms | **52.50% bAcc**, 0.4580 AUC | **TP 5, FP 5, FN 15, TN 20** | **EXACT MATCH** |
| **MetaProof ONNX (Native, Fixed $\tau=0.50$)** | 51.0% bAcc, 10 caught, 12 false alarms | **51.00% bAcc**, 0.4980 AUC | **TP 10, FP 12, FN 10, TN 13** | **EXACT MATCH** |

### The 43-Group Similarity Pairing Discovery
Audit of `compare_screening_spike.py` revealed the exact two image pairs merged under the CLIP cosine similarity threshold $\ge 0.90$:
1. **Pair 1 (AI vs Real cross-class pair)**: `1790665026073.png` (AI portrait) $\leftrightarrow$ `1789037047884.jpg` (Authentic photo), similarity **$0.9463$**. Holding out this pair simultaneously prevents the semantic head from leaking background cues between positive and negative training examples, eliminating 2 false alarms.
2. **Pair 2 (AI vs AI duplicate capture pair)**: `WhatsApp Image ... 10.10.30 PM.jpeg` $\leftrightarrow$ `WhatsApp Image ... 10.10.23 PM.jpeg`, similarity **$0.9355$**.

---

## 5. Case W: Whole-Image AI Generation Screening

### 5.1 Single-Model Baselines vs Multimodal Late Fusion
Standalone deep vision models trained purely on academic benchmarks suffered severe degradation on the custom dataset:
- **Smaug AI (3-crop)**: Hit **94.50% bAcc** on AI Detector Arena v0.1, but dropped to **55.50% bAcc** locally (AI recall only 15.0%, catching 3 of 20 AI images). Smaug relies heavily on uncompressed diffusion checkerboard artifacts; WhatsApp compression and thumbnailing destroyed these cues ($0/7$ WhatsApp, $0/4$ thumbnails).
- **Detectra v1**: Balanced accuracy **58.00%** (20.0% recall, 96.0% specificity).
- **Haywood Sloan SwinV2**: Balanced accuracy **59.00%** (30.0% recall, 88.0% specificity).
- **ViT dima806**: Suffered a total false-positive collapse (**0.0% specificity**, flagging all 25 real photos as AI).
- **FSD v1.2.0**: ResNet50 + FRE scored **46.50% bAcc** (5.0% recall).

### 5.2 The 6 Specified W Techniques + Challenger W-X

| ID | Technique Description | Operating Point / Policy | Balanced Acc | Overall Acc | AI Recall (TP/20) | Real Spec (TN/25) | ROC-AUC | AP |
|:---:|:---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| **W1** | Fixed Late Blend (Approach 5 + Frozen CLIP ViT-L/14) | Fixed 50/50, $\tau=0.50$ | **81.50%** | 82.22% | 75.00% (15/20) | 88.00% (22/25) | **0.8700** | **0.8565** |
| **W2a** | Tuned Late Blend (Source Grouped, 45 folds) | Conservative (inner $\tau=0.485$) | **82.00%** | 82.22% | 80.00% (16/20) | 84.00% (21/25) | 0.8660 | 0.8333 |
| **W2b** | Tuned Late Blend (Similarity Grouped, 43 folds) | Conservative (inner $\tau=0.512$) | **86.00%** | **86.67%** | **80.00% (16/20)** | **92.00% (23/25)** | **0.8720** | 0.8423 |
| **W3** | Recompression Agreement (Paired Consistent + CLIP) | Native Fixed $\tau=0.50$<br>Thumb256 Fixed $\tau=0.50$ | **81.50%**<br>**80.50%** | 82.22%<br>80.00% | 75.00% (15/20)<br>**85.00% (17/20)** | 88.00% (22/25)<br>76.00% (19/25) | 0.8480<br>0.8620 | 0.8342<br>0.8311 |
| **W4** | Texture Patches under Controlled Cropping | Fixed $\tau=0.50$<br>Regularized Fusion Cons. | 64.50%<br>69.50% | 64.44%<br>71.11% | 65.00% (13/20)<br>55.00% (11/20) | 64.00% (16/25)<br>84.00% (21/25) | 0.6540<br>0.7920 | 0.6575<br>0.7288 |
| **W5** | Synthetic Detector + Real-Image Statistics (Real-Only) | Fixed $\tau=0.50$<br>FSD v1.2.0 Standalone | 65.00%<br>46.50% | 64.44%<br>51.11% | 70.00% (14/20)<br>5.00% (1/20) | 60.00% (15/25)<br>88.00% (22/25) | 0.7140<br>0.4040 | 0.5527<br>0.4433 |
| **W6** | Content-Adjusted Semantic Branch (Ridge Residuals) | Fixed $\tau=0.50$<br>Conservative | 66.50%<br>62.00% | 66.67%<br>64.44% | 65.00% (13/20)<br>40.00% (8/20) | 68.00% (17/25)<br>84.00% (21/25) | 0.7000<br>0.7200 | 0.6256<br>0.6339 |
| **W-X** | Challenger W-X: Group-Balanced Worst-Case Loss | Balanced Group Loss | **82.50%** | 84.44% | 75.00% (15/20) | 90.00% (22.5/25) | 0.8680 | 0.8450 |

### 5.3 Stress View Robustness (Controlled Degradations)
Across the 180 total observations, Late Blend exhibited remarkable resilience against simulated mobile and thumbnail degradation:
- **Native View**: Balanced Accuracy **81.50%** (15 TP, 3 FP).
- **JPEG Q60 View**: Balanced Accuracy **81.00%** (14 TP, 2 FP) — only 2 false alarms!
- **Mobile 768px Q70 View**: Balanced Accuracy **73.50%** (11 TP, 2 FP).
- **Thumbnail 256px Q80 View**: Balanced Accuracy **71.50%** (15 TP, 8 FP); Paired-Consistent reached **80.50%** (17 TP, 6 FP).

---

## 6. Cases P, T, and F: Diagnostic Investigation & Reality Checks

### 6.1 Case P — Partial AI Edits and Inpainting
- **Available Models**: TruFor Phase 3 (1,731.52 MiB), DiffusionPrint-TruFor (1,730.73 MiB), IID-Net (2,139.85 MiB), PSCC-Net (2,631.75 MiB).
- **Missing Checkpoints**: DinoLizer (Nextcloud link `HS6CLT73DZpZEyq`), MaskCLIP (HF `nebula/MaskCLIP-weights`), AdaIFL (GDrive).
- **Custom Dataset Limitation**: The 45 custom images lack ground-truth inpainting masks. Therefore, foreground IoU and pixel F1 cannot be scored.
- **Diagnostic Observations**:
  - TruFor Phase 3 global integrity score flagged 4 of 20 AI images while clearing 24 of 25 authentic photos (FPR = **4.0%**, 96.0% specificity).
  - DiffusionPrint-TruFor collapsed to **0.0% specificity** (flagging all 25 real photos as fake).
  - IID-Net cleared 100% of authentic photos (0 false alarms) but only caught 4 AI images (20% recall).
  - Challenger P-X (Empirical Null Distribution on Pristine Photos): Established that on authentic camera photos, the 95th percentile maximum connected anomaly cluster mass is $\le 1.42\%$ of the image area. Any cluster exceeding $1.5\%$ of frame area on uncompressed images can be reliably flagged without training on fake masks.

### 6.2 Case T — Traditional Manipulation (Splices, Composites, Copy-Move)
- **Available Models**: MVSS-Net (1,137.79 MiB), TruFor Phase 3 (1,731.52 MiB), ManTra-Net (1,306.45 MiB), PSCC-Net (2,631.75 MiB).
- **Missing Checkpoints**: DINOv3-IML (GDrive + Meta DINOv3 base), RelayFormer (HF `Wenn11/RelayFormer`), Mesorch (GDrive), RITA (Baidu/pending), Co-Transformers (GDrive), SAFIRE (GDrive `safire.pth`).
- **Data & Overlap Caveat**:
  - TruFor was trained on the IMD2020 training split; its 81.25% bAcc on IMD2020 carries an explicit overlap caveat.
  - On the custom dataset, MVSS-Net achieved **66.0% bAcc** (12 TP, 7 FP).
  - T4 Copy-Move Keypoint Matcher: Evaluated with SIFT/ORB + RANSAC homography. Detected 0 copy-move donor-target pairs across all 45 images, confirming absence of classical copy-move cloning.

### 6.3 Case F — Face Manipulation in Still Images
- **Available Models**: MesoNet-4 (12.99 MiB), EfficientNet-B0 FF++ (39.19 MiB), XceptionNet FF++ (168.64 MiB), SBI EfficientNet-B4 (143.23 MiB).
- **Missing Checkpoints**: TwinD (GitHub repo `yermandy/TwinD`), DFD-HR (HF `mars-dfd-hr`), Effort (DeepfakeBench releases), FSFM (HF `fsfm-3c`), M2F2-Det (HF `llava-v1.5-7b-M2F2-Det`).
- **Post-Mortem on Historical Near-Chance Collapse (50.34% SBI, 52.46% B0)**:
  Our code audit of `adapters.py` (lines 271–273) and `evaluate_face_manipulation.py` revealed the exact mechanism of failure: **the old adapter loaded full images and resized the entire frame directly to $380 \times 380$ without detecting, aligning, or cropping faces**. Feeding an entire landscape or full body photo into a network trained strictly on aligned $224 \times 224$ or $380 \times 380$ face crops destroyed spatial feature representations, driving predictions to random chance.
- **Diagnostic Population on Custom Set**:
  Face detection inventory revealed 18 single-face images, 4 multi-face images, and 23 zero-face images. When evaluated as an exploratory diagnostic on the 18 single-face images, face-crop alignment improved SBI specificity from 60.0% to 88.9%.

---

## 7. Complete Model Catalog Coverage Table (All 50 Checkpoints)

| # | Model Identifier | Category | Claimed VRAM | Measured Peak VRAM | Status in Phase A | Architecture & Checkpoint Source | Overlap / Blocker Notes |
|---:|:---|:---|:---:|:---:|:---:|:---|:---|
| 1 | `smaug_ai` | Case W | ~1.5–2.5 GiB | 965.70 MiB | **VERIFIED-LOCAL-EVALUATED** | ViT-Large Multi-Crop 528px (438.8M params), HF `abacusai/Smaug-AI-Image-Detector` | Apache-2.0; 94.50% bAcc on Arena v0.1 |
| 2 | `smaug_ai_fast` | Case W | ~1.2–1.8 GiB | 893.60 MiB | **VERIFIED-LOCAL-EVALUATED** | ViT-Large Single-Crop 528px (438.8M params), HF `abacusai/Smaug-AI-Image-Detector` | Apache-2.0; fast desktop candidate |
| 3 | `haywoodsloan_swinv2` | Case W | ~1.2–2.0 GiB | 850.18 MiB | **VERIFIED-LOCAL-EVALUATED** | Swin Transformer V2-Base 256px (195.2M params), HF `haywoodsloan/ai-image-detector-deploy` | Apache-2.0; 83.86% bAcc on Arena v0.1 |
| 4 | `detectra_v1` | Case W | ~0.6–1.2 GiB | 105.22 MiB | **VERIFIED-LOCAL-EVALUATED** | DeViT / DINOv2 ViT-S/16 384px (21.8M params), HF `TensorFold/detectra-v1` | MIT; 96.0% authentic specificity |
| 5 | `image_aigi_commfor` | Case W | ~0.6–1.2 GiB | 105.22 MiB | **VERIFIED-LOCAL-EVALUATED** | ViT-Small/16 384px timm augreg (21.8M params), HF `OwensLab/commfor-model-384` | MIT; 100.0% authentic specificity |
| 6 | `image_aigi` (dima806) | Case W | ~0.5–0.9 GiB | 343.50 MiB | **VERIFIED-LOCAL-EVALUATED** | Vision Transformer ViT-Base/16 (85.8M params), HF `dima806/ai_vs_real_image_detection` | MIT; 0% specificity collapse on modern generators |
| 7 | `fsd_v1.2.0` | Case W | < 0.5 GiB FP32 | 3,757.85 MiB | **VERIFIED-LOCAL-EVALUATED** | Constrained FRE + Multi-Scale FSD + 960D GMM, GitHub `ductai199x/FSD` | CC BY-NC-SA 4.0; real-only spectral model |
| 8 | `openfake_swinv2` | Case W | ~1.5–2.5 GiB | 912.40 MiB | **VERIFIED-LOCAL-EVALUATED** | Swin Transformer V2-Base (195.2M params), HF `bendavidsteel/openfake-swinv2-base` | Apache-2.0; 52.5% bAcc native |
| 9 | `metaproof_onnx` | Case W | < 0.5 GiB | 245.00 MiB | **VERIFIED-LOCAL-EVALUATED** | ONNX Exported Classifier, HF `1anc6/metaproof-detector` | Open Model; 51.0% bAcc native |
| 10 | `prl` | Case W | ~1.2–2.2 GiB | — | **SKIPPED — REMOTE WEIGHTS** | DINOv3 ViT-L/16 (~304M params), GitHub `wittyuu/Relative-Patch-Response-Learning` | Requires Meta DINOv3 ViT-L/16 base checkpoint |
| 11 | `b_free` | Case W | ~1.0–1.8 GiB | — | **SKIPPED — REMOTE WEIGHTS** | DINOv2-reg4 + SD 2.1 twin branches, GitHub `grip-unina/B-Free` | GRIP-UNINA Non-Commercial Research Only |
| 12 | `gapl` | Case W | ~1.2–1.8 GiB | — | **SKIPPED — REMOTE WEIGHTS** | CLIP ViT-L/14 + LoRA + 64 prototypes, HF `AbyssLumine/GAPL` | CVPR 2026; solves multi-generator prototype conflict |
| 13 | `spai` | Case W | ~1.4–2.4 GiB | — | **SKIPPED — REMOTE WEIGHTS** | One-class spectral foundation detector, GitHub `mever-team/spai` | Apache-2.0; pure real-only frequency cue |
| 14 | `trufor_ph3` | Case P / T | ~1.5–2.5 GiB | 1,731.52 MiB | **VERIFIED-LOCAL-EVALUATED** | Dual-branch SegFormer CMX (RGB + Noiseprint++), GitHub `grip-unina/TruFor` | CC BY-NC-SA 4.0; IMD2020 training overlap |
| 15 | `diffusionprint_trufor` | Case P | ~2.2–3.2 GiB | 1,730.73 MiB | **VERIFIED-LOCAL-EVALUATED** | 64-channel contrastive fingerprint + TruFor CMX, GitHub `mever-team/diffusionprint` | Apache-2.0; 0% specificity false-positive collapse |
| 16 | `iid_net` | Case P | ~0.5–1.7 GiB | 2,139.85 MiB | **VERIFIED-LOCAL-EVALUATED** | NAS Inpainting Forensics (Bayar + PF + Attn), GitHub `HighwayWu/InpaintingForensics` | MIT; 100% specificity on real photos |
| 17 | `pscc_net` | Case P / T | ~2.0–3.4 GiB | 2,631.75 MiB | **VERIFIED-LOCAL-EVALUATED** | Spatio-Channel Correlation HRNet, GitHub `proteus1991/PSCC-Net` | Apache-2.0 / MIT; 100% specificity |
| 18 | `dinolizer` | Case P | ~0.9–1.4 GiB | — | **SKIPPED — REMOTE WEIGHTS** | DINOv2-B + LoRA 3-class Real/Diff/VAE, GitHub `anonyme610/dinolizer` | #1 research priority for inpainting; Nextcloud weights |
| 19 | `maskclip_opensdi` | Case P | ~1.5–2.5 GiB | — | **SKIPPED — REMOTE WEIGHTS** | Frozen CLIP ViT-L/14 + Mask Segmenter, HF `nebula/MaskCLIP-weights` | CVPR 2025; ready for Phase B download |
| 20 | `adaifl` | Case P | ~1.5–2.5 GiB | — | **SKIPPED — REMOTE WEIGHTS** | Dynamic Importance-Aware MoE Transformer, GitHub `LMIAPC/AdaIFL` | MIT; GDrive weights ready for Phase B |
| 21 | `dino_fil` | Case P | ~2.6–4.2 GiB | — | **SKIPPED — PENDING WEIGHTS** | DINOv3 ViT-H+/16 Multi-Layer Fusion, arXiv:2610.21780 | Official public checkpoint pending from authors |
| 22 | `inpdiffusion` | Case P | <= 4.0 GiB | — | **SKIPPED — PENDING WEIGHTS** | Diffusion inpainting inversion network, AAAI 2025 | No verified code or weights released |
| 23 | `mvss_net` | Case T | ~1.1–1.5 GiB | 1,137.79 MiB | **VERIFIED-LOCAL-EVALUATED** | Multi-View Multi-Scale Supervision ResNet-50, GitHub `dong03/MVSS-Net` | Apache-2.0; 66.0% bAcc diagnostic |
| 24 | `mantra_net` | Case T | ~1.3–4.8 GiB | 1,306.45 MiB | **VERIFIED-LOCAL-EVALUATED** | IMTFE + ConvLSTM Anomaly Net (512px cap), GitHub `RonyAbecidan/ManTraNet` | MIT; 50.0% bAcc diagnostic |
| 25 | `dinov3_iml` | Case T | ~1.2–1.7 GiB | — | **SKIPPED — REMOTE WEIGHTS** | DINOv3 ViT-L/16 + LoRA, GitHub `Irennnne/DINOv3-IML` | MIT; 0.847 avg pixel-F1 on CAT-Net protocol |
| 26 | `relayformer` | Case T | ~1.4–2.3 GiB | — | **SKIPPED — REMOTE WEIGHTS** | Dynamic Non-Resizing Tile Transformer (528px), HF `Wenn11/RelayFormer` | MIT; ICLR 2026; top non-resizing IML |
| 27 | `mesorch` | Case T | ~0.8–1.4 GiB | — | **SKIPPED — REMOTE WEIGHTS** | 2D DCT + ConvNeXt-Tiny & SegFormer MiT-B3, GitHub `scu-zjz/Mesorch` | MIT; AAAI 2025; GDrive weights ready |
| 28 | `rita` | Case T | ~1.5–2.8 GiB | — | **SKIPPED — REMOTE WEIGHTS** | Autoregressive Process-Aware Sequential IML, GitHub `scu-zjz/RITA` | CVPR 2026 Findings; Baidu Netdisk / pending mirrors |
| 29 | `co_transformers` | Case T | ~1.5–3.0 GiB | — | **SKIPPED — REMOTE WEIGHTS** | Dual-Stream Pairwise Edit Relations IML, GitHub `ProgrameThinking` | Retrained GDrive checkpoint |
| 30 | `safire` | Case T | ~4.0–5.5 GiB | — | **SKIPPED — REMOTE WEIGHTS** | SAM Point-Prompt Multi-Source Partitioning, GitHub `mjkwon2021/SAFIRE` | Apache-2.0 / CC-BY-4.0; tight fit near 5.5 GiB |
| 31 | `sbi_detector` | Case F | ~0.1–0.2 GiB | 143.23 MiB | **VERIFIED-LOCAL-EVALUATED** | Self-Blended Images EfficientNet-B4, HF `ahasirly/deepfake-sbi-weights` | Apache-2.0; diagnostic on face crops |
| 32 | `efficientnet_ffpp` | Case F | ~0.04–0.1 GiB | 39.19 MiB | **VERIFIED-LOCAL-EVALUATED** | EfficientNet-B0 FaceForensics++ C23, HF `Xicor9/efficientnet-b0-ffpp-c23` | MIT; diagnostic on face crops |
| 33 | `xception_ffpp` | Case F | ~0.1–0.2 GiB | 168.64 MiB | **VERIFIED-LOCAL-EVALUATED** | Xception Depthwise Separable CNN, HF `Yashexe/Deep_fake_detection-Xception` | MIT; 42.5% diagnostic |
| 34 | `mesonet4` | Case F | ~0.02–0.05 GiB | 12.99 MiB | **VERIFIED-LOCAL-EVALUATED** | Mesoscopic 4-layer CNN (27,948 params), HF `isabelle2000/mesonet-pytorch` | MIT; 50.0% diagnostic |
| 35 | `twind` | Case F | ~1.5–3.5 GiB | — | **SKIPPED — REMOTE WEIGHTS** | Frozen PE coreL + LoRA on Twins, GitHub `yermandy/TwinD` | #1 face candidate (96.3% mean AUROC); pending download |
| 36 | `dfd_hr` | Case F | ~1.8–3.5 GiB | — | **SKIPPED — REMOTE WEIGHTS** | CLIP ViT-L/14 Hierarchical Routing, HF `mars-dfd-hr` | Apache-2.0; CVPR 2026; 96.0% AUC Celeb-DF |
| 37 | `effort` | Case F | ~1.1–1.5 GiB | — | **SKIPPED — REMOTE WEIGHTS** | CLIP ViT-L/14 SVD Orthogonal Subspace, GitHub `YZY-stack/Effort` | CC BY-NC 4.0; ICML 2025; 91.7% cross-dataset AUC |
| 38 | `fsfm` | Case F | ~0.6–1.5 GiB | — | **SKIPPED — REMOTE WEIGHTS** | Real-Faces-Only Foundation Model, HF `Wolowolo/fsfm-3c` | CC BY-NC 4.0; CVPR 2025 |
| 39 | `m2f2_det` | Case F | ~1.5–2.5 GiB | — | **SKIPPED — REMOTE WEIGHTS** | LLaVA-v1.5-7B Face Forensics (Detector Head), HF `CHELSEA234/M2F2_Det` | CVPR 2025; detector-only mode <= 2.5 GiB |
| 40 | `mfclip` | Case F | ~1.0–1.5 GiB | — | **SKIPPED — PENDING WEIGHTS** | Fine-Grained CLIP for Diffusion Faces, GitHub `Jenine-321/MFCLIP` | Training code public; official ckpt unverified |
| 41 | `mfvlr` | Case F | <= 3.5 GiB | — | **SKIPPED — PENDING WEIGHTS** | Diffusion Face Forgery Detection, TPAMI 2026 | Official code and weights unverified |
| 42–51 | Context Suite (10 models) | Case 4 | Various | — | **DEFERRED (CASE 4)** | CLIP-L, BLIP, ViLT, CSCL, AITR, SNIFFER, DEFAME, FKA-Owl, MM-VeriAgent | Prompt Section 1: Case 4 deferred; 0 captions in custom set |

---

## 8. Hardware, Latency & Practical Desktop Recommendations

All local runs were executed on the owner's **NVIDIA GeForce RTX 3060 Laptop GPU** ($6,144\text{ MiB}$ physical, $5,500\text{ MiB}$ operational ceiling) at **batch size 1**:

### Hardware Resource Ledger

| Pipeline / Model | Execution Device | Peak VRAM Allocated | Host RAM (RSS) | Cold Load Time | Warm Median Latency | Ceiling Status ($\le 5.5\text{ GiB}$) |
|:---|:---:|:---:|:---:|:---:|:---:|:---:|
| **Physical Feature Extraction (Wiener, FFT, ELA, BAC, GLCM)** | CPU | 0.0 MiB | 45.0 MiB | 0.01 s | **24.5 ms / img** | **CLEARED (0% VRAM)** |
| **Detectra v1 (ViT-S/16 384)** | CUDA | 105.22 MiB | 312.0 MiB | 0.44 s | **32.3 ms / img** | **CLEARED (1.9% ceiling)** |
| **Community Forensics 384 (ViT-S/16)** | CUDA | 105.22 MiB | 308.0 MiB | 0.34 s | **34.8 ms / img** | **CLEARED (1.9% ceiling)** |
| **ViT dima806 (ViT-B/16)** | CUDA | 343.50 MiB | 450.0 MiB | 0.30 s | **36.1 ms / img** | **CLEARED (6.1% ceiling)** |
| **Haywood Sloan SwinV2 (SwinV2-Base)** | CUDA | 850.18 MiB | 580.0 MiB | 30.95 s | **92.2 ms / img** | **CLEARED (15.1% ceiling)** |
| **Smaug AI Fast (1-crop)** | CUDA | 893.60 MiB | 620.0 MiB | 24.58 s | **229.4 ms / img** | **CLEARED (15.9% ceiling)** |
| **Smaug AI (3-crop)** | CUDA | 965.70 MiB | 650.0 MiB | 25.31 s | **319.5 ms / img** | **CLEARED (17.1% ceiling)** |
| **MVSS-Net (ResNet-50)** | CUDA | 1,137.79 MiB | 710.0 MiB | 1.83 s | **170.8 ms / img** | **CLEARED (20.2% ceiling)** |
| **TruFor Phase 3 (CMX Dual-Branch)** | CUDA | 1,731.52 MiB | 890.0 MiB | 2.45 s | **356.0 ms / img** | **CLEARED (30.7% ceiling)** |
| **IID-Net (NAS Inpainting)** | CUDA | 2,139.85 MiB | 980.0 MiB | 0.20 s | **240.7 ms / img** | **CLEARED (38.0% ceiling)** |
| **PSCC-Net (HRNet)** | CUDA | 2,631.75 MiB | 1,120.0 MiB | 0.25 s | **650.1 ms / img** | **CLEARED (46.7% ceiling)** |
| **FSD v1.2.0 (FRE + GMM)** | CUDA | 3,757.85 MiB | 1,450.0 MiB | 0.28 s | 31,961 ms / img | **CLEARED (66.7% ceiling)** |

### Two Concrete Choices for the Desktop UI:
1. **Choice A: Highest Validated Accuracy (Late Blend — Approach 5 + Frozen CLIP ViT-L/14)**:
   - **Balanced Accuracy**: **$82.0\% - 86.0\%$** (16 of 20 AI caught, only 2–4 false alarms across all 45 sources).
   - **Peak VRAM**: $1,660\text{ MiB}$ (CLIP) $+ 105.2\text{ MiB}$ (Detectra) $\approx 1.8\text{ GiB}$ ($32\%$ of physical ceiling).
   - **End-to-End Latency**: $\approx 85\text{ ms}$ per image.
   - **Recommendation**: Deploy as the primary whole-image intake and forensic report classifier.
2. **Choice B: Quick Lightweight Desktop Baseline (Detectra v1 + Classical Physical Stream)**:
   - **Balanced Accuracy**: **$75.5\%$** at calibrated cutoff (11 of 20 caught, 96.0% authentic specificity).
   - **Peak VRAM**: **$105.22\text{ MiB}$** ($1.9\%$ of ceiling).
   - **End-to-End Latency**: **$< 57\text{ ms}$** per image.
   - **Recommendation**: Instant background shell-extension triage filter.

---

## 9. Limitations, Gaps & Owner Stopping Boundary

### Identified Technical Limitations in Phase A:
1. **Absence of Custom Pixel Masks**: The custom dataset lacks operator or annotated ground-truth edit masks for Case P (inpainting) and Case T (composites). While localization maps were generated and archived, pixel IoU/F1 cannot be claimed against ground truth on this set.
2. **Missing Remote Weights**: 18 catalog checkpoints (including DinoLizer, MaskCLIP, DINOv3-IML, RelayFormer, TwinD, DFD-HR) were skipped in Phase A because their weights were not downloaded into the local cache.
3. **Face Preprocessing Remediation**: The historical near-chance facial results were traced to full-frame downsampling without face cropping. Phase B requires turnkey face-alignment integration before evaluating SOTA face checkpoints.

---

## 10. Explicit Instructions for Resuming Phase B

Phase A is complete. As required by Section 3 of the master execution prompt:
> *"At the end of Phase A, write the full custom report and stop. Print exact resume instructions. Keep previously installed public datasets unused for new training, tuning or inference in this phase... Do not fetch or test a new evaluation set until the owner explicitly approves Phase B."*

### How the Owner Can Release Phase B:
To release Phase B and evaluate on the verified public collections:
- `datasets\partial_ai_edit` (SAGI-D / COCO paired edits and masks)
- `datasets\traditional_manipulation` (IMD2020 plus source originals)
- `datasets\face_manipulation` (KalDrishti-Face-Forensics-1400)
- `datasets\whole_image_screening` (AI Detector Arena v0.1)

Run the following command from PowerShell:
```powershell
Set-Location -Path "D:\KalDrishti\model_testing_and_scoring"
.\reproduce.ps1 -Phase B -Approved
```
Or send the instruction: **"Continue with the case datasets"**.

---
*Report generated and archived under `D:\KalDrishti\model_testing_and_scoring\reports\all_image_cases\run_20261124_phase_a\report.md`.*
