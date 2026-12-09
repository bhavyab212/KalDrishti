# Forensic Evaluation Report: Traditional Image Manipulation & Localization

**Project:** KalDrishti Local Image Forensics
**Use Case:** Use Case 2 — Traditional Image Manipulation and Localization (Splicing/Compositing, Copy-Move, Retouching, and Object Removal)
**Evaluation Workspace:** `D:\KalDrishti\model_testing_and_scoring\`
**Date:** November 23, 2026
**Hardware Platform:** NVIDIA GeForce RTX 3060 Laptop GPU (6 GB GDDR6 VRAM, 5.5 GiB peak allocated VRAM ceiling)
**Execution Environment:** Isolated local Python 3.12 environment with CUDA acceleration (PyTorch 2.4.1+cu124). Zero external network calls during evaluation.

---

## 1. Executive Summary & Forensic Context

### 1.1 Scope and Task Definition
Traditional image manipulation encompasses non-generative, digital image tampering techniques performed with editing software (e.g., Adobe Photoshop, GIMP, pixel editors):
- **Image Splicing & Compositing:** Cutting an object or subject from a donor photograph and pasting it into an authentic host image.
- **Copy-Move Forgery:** Duplicating and translating a region within the same image to conceal an element or multiply identical objects.
- **Localized Retouching / Content-Aware Removal:** Classical pixel interpolation, healing brush, clone stamping, or feature erasing.
- **Compositing & Boundary Blending:** Feathering, Poisson blending, or gradient transitions used to hide seam artifacts.

### 1.2 Separation from Other Forensic Tasks
Forensic integrity demands strict boundary separation:
- **Not Whole-Image AI Screening (Use Case 5):** Whole-image AI generators create synthetic artifacts across all pixels. Traditional manipulations embed donor patches into camera originals, leaving localized camera sensor noise (PRNU), color filter array (CFA), and compression grid discontinuities.
- **Not Partial AI Inpainting (Use Case 1):** Inpainting relies on modern diffusion models (e.g., Stable Diffusion, LaMa), generating latent diffusion residual signatures. Traditional manipulation uses manual pixel splicing, cutting, and geometric transformations.
- **Not Face Manipulation (Use Case 3):** Face swaps evaluate identity and facial landmark coherence. Traditional manipulation tests arbitrary foreground objects, bodies, animals, textures, and landscapes.
- **Not Context Verification (Use Case 4):** Traditional forensics analyzes pixel, sensor, and compression physics without requiring text claim or external news retrieval.

---

## 2. Benchmark Dataset & Experimental Setup

### 2.1 Dataset Composition (IMD2020 Real-Life Benchmark)
Evaluation was conducted on the full **1,233-image** IMD2020 Real-Life Manipulated Images benchmark (Novozámský et al., WACV 2020):
- **Authentic Class:** 414 untampered camera photographs from diverse consumer camera sensors and smartphones.
- **Manipulated Class:** 819 real-life tampered photographs with verified human-annotated pixel-level ground truth binary masks.
- **Source Originals Paired:** 777 of the 819 tampered images (94.9%) are 1-to-1 paired with their authentic source original photographs archived in `source_originals/`.
- **Manipulation Taxonomy:**
  - Splicing / Compositing: 536 images (43.47%)
  - Localized Retouching / Removal: 272 images (22.06%)
  - Authentic Pristine: 414 images (33.58%)
  - Major Composite / Montage: 10 images (0.81%)
  - Copy-Move Composition: 1 image (0.08%)
- **Tamper Area Distribution:** Mean tamper ratio 10.15% (min 0.003%, median 6.42%, max 76.12%).

### 2.2 Evaluated Models
Four task-specific architectures were installed and evaluated locally:
1. **TruFor Phase 3 (`trufor_ph3`):** Dual-branch RGB + Noiseprint++ camera sensor noise CMX Transformer (CVPR 2023).
2. **MVSS-Net (`mvss_net`):** Multi-View Multi-Scale Supervised ResNet-50 fusing RGB, Bayar noise conv, and Sobel edge streams (ICCV 2021).
3. **PSCC-Net (`pscc_net`):** Progressive Spatio-Channel Correlation Network with HRNet backbone (CVPR 2021).
4. **ManTra-Net (`mantra_net`):** Image Manipulation Trace Feature Extractor + ConvLSTM local anomaly detector (CVPR 2019). Per user directive, ManTra-Net was evaluated on 400 images and halted/deferred due to excessive inference latency (~22.6 s/image).

---

## 3. Comparative Evaluation Results

### 3.1 Overall Model Performance Summary

| Model Identifier | Architecture Family | Params (M) | Weights (MiB) | Load Time (s) | Mean Latency (ms) | Peak VRAM (MiB) | Balanced Acc (%) | ROC-AUC | PR-AUC (AP) | F1 Score | Specificity (%) | Tampered Recall (%) | Tampered mIoU | Tampered Pixel F1 | Authentic Pixel FAR (%) | Authentic Clean Rate (%) | Status |
|:---|:---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|:---|
| **`trufor_ph3`** | RGB + Noiseprint++ CMX | 68.70 | 265.68 | 7.43 | 409.8 | 1,513.03 | **81.25%** | **0.8746** | **0.9419** | **0.8152** | 90.34% | **72.16%** | **0.6153** | **0.7049** | 7.60% | 0.24% | **Complete (1,233 imgs)** |
| **`mvss_net`** | Multi-View ResNet-50 | 146.88 | 572.99 | 3.41 | **188.8** | **1,137.85** | 67.98% | 0.7461 | 0.8568 | 0.7208 | 71.50% | 64.47% | 0.1997 | 0.2579 | **1.56%** | **36.96%** | **Complete (1,233 imgs)** |
| **`pscc_net`** | Correlation HRNet | 3.67 | 25.83 | **0.35** | 289.8 | 2,230.75 | 50.39% | 0.4865 | 0.6631 | 0.1040 | **95.17%** | 5.62% | 0.0807 | 0.1393 | 100.0% | 0.00% | **Complete (1,233 imgs)** |
| **`mantra_net`** | IMTFE + ConvLSTM | 3.81 | 26.52 | 0.68 | ~22,586 | 3,414.88 | - | - | - | - | - | - | - | - | - | - | *Halted & deferred per user directive (400/1233)* |

*All metrics reported at default uncalibrated threshold $\tau = 0.50$ without test-split tuning.*

---

## 4. Key Forensic Observations

1. **TruFor Phase 3 is the Dominant Architecture for Traditional Forensics:**
   - TruFor Phase 3 achieved an outstanding **0.8746 ROC-AUC**, **0.9419 PR-AUC**, and **0.6153 Tampered mIoU** on real-world traditional manipulations.
   - Dual-branch analysis (pairing semantic RGB features with Noiseprint++ camera PRNU residuals) reliably exposes spliced donors whose sensor noise fingerprint diverges from host camera sensor patterns.
2. **MVSS-Net Offers Fast Dual-Stream Detection:**
   - MVSS-Net demonstrated rapid inference (188.8 ms/image) and low VRAM usage (1,137.85 MiB).
   - It attained a balanced accuracy of 67.98% and 0.7461 ROC-AUC, with superior authentic clean mask generation (36.96% clean masks, 1.56% pixel FAR).
3. **PSCC-Net Sensitivity Breakdown on Real-Life Splicing:**
   - Although PSCC-Net achieved 95.17% image specificity on pristine images, its tampered recall on real-world splicing was only 5.62% (0.4865 ROC-AUC). Furthermore, its dense localization map produces an elevated noise baseline across pristine images (100% pixel false alarm rate).
4. **ManTra-Net Operational Bottleneck:**
   - ManTra-Net's recurrent ConvLSTM architecture requires sequential recurrent passes over 4-scale spatial anomaly volumes, incurring an unsustainable ~22.6 seconds per 832×832 image on consumer hardware. Per user directive, full execution was halted at 400 images and deferred.

---

## 5. Artifacts and How to Reproduce

- **Dataset Card:** [dataset_card.md](file:///D:/KalDrishti/model_testing_and_scoring/reports/traditional_manipulation/dataset_card.md)
- **Model Comparison Table:** [model_comparison.csv](file:///D:/KalDrishti/model_testing_and_scoring/reports/traditional_manipulation/model_comparison.csv)
- **Configuration & Summary:** [summary.json](file:///D:/KalDrishti/model_testing_and_scoring/reports/traditional_manipulation/summary.json)
- **Model Cards:**
  - [models/trufor_ph3.md](file:///D:/KalDrishti/model_testing_and_scoring/reports/traditional_manipulation/models/trufor_ph3.md)
  - [models/mvss_net.md](file:///D:/KalDrishti/model_testing_and_scoring/reports/traditional_manipulation/models/mvss_net.md)
  - [models/pscc_net.md](file:///D:/KalDrishti/model_testing_and_scoring/reports/traditional_manipulation/models/pscc_net.md)
  - [models/mantra_net.md](file:///D:/KalDrishti/model_testing_and_scoring/reports/traditional_manipulation/models/mantra_net.md)


[Dataset card](dataset_card.md) · [Model comparison CSV](model_comparison.csv) · [Summary JSON](summary.json) · [Historical index](../README.md)
