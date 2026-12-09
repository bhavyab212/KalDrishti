# Dataset Card: AI Detector Arena Benchmark v0.1 (Forensic Evaluation Pack)

## 1. Dataset Overview

- **Dataset Name:** AI Detector Arena Benchmark Dataset
- **Version:** v0.1 (Deduplicated Forensic Pack)
- **Release Date:** February 2026
- **DOI:** [10.5281/zenodo.18620634](https://doi.org/10.5281/zenodo.18620634)
- **Source Repository:** [https://github.com/AI-Detect-Arena/benchmark-dataset](https://github.com/AI-Detect-Arena/benchmark-dataset)
- **Official Homepage & Live Leaderboard:** [https://aidetectarena.com](https://aidetectarena.com)
- **Canonical Download Mirror:** `https://aidetectarena-benchmark.nyc3.cdn.digitaloceanspaces.com/datasets-archive/benchmark-v0.1.zip`
- **Archive SHA-256:** `1e62844bba714c2e190792844d4169fa3119fac3c2c143dad1eb8062e20b67e4` (Verified)
- **Archive Size:** 1,497,305,999 bytes (1.43 GiB compressed, 1.41 GiB uncompressed)
- **Licenses:**
  - Code & Tools: MIT License
  - Dataset Metadata & Documentation: Creative Commons Attribution 4.0 International (CC BY 4.0)
  - Authentic Camera Images: Unsplash License
  - AI-Generated Images: Generated via official developer APIs for academic evaluation

---

## 2. Dataset Composition & Scope

The dataset evaluates **Whole-Image AI Generation Screening** (separating full-frame synthetic generations from genuine camera photographs). It is strictly held-out for benchmarking and was never used for training any of the evaluated models.

### 2.1 Class Distribution (Post-Deduplication)

| Class | Label | Original Released | Deduplicated Valid Count | Percentage | Description |
|:---|:---:|---:|---:|---:|:---|
| **AI-Generated** | `1` | 1,018 | **1,018** | 50.12% | Synthetic full-frame images generated across 17 distinct AI architectures |
| **Real (Camera)** | `0` | 1,020 | **1,013** | 49.88% | Authentic, unedited camera photographs from diverse DSLR/phone sensors |
| **Total** | — | **2,038** | **2,031** | **100.00%** | **Strictly balanced forensic evaluation pack** |

*Note on Deduplication:* 7 byte-identical duplicate files in the real class were identified and excluded during forensic integrity auditing. These occurred in the upstream release where identical Unsplash images were downloaded under different tag queries (e.g. `art_72_pastel_colors_watercolor_wash.jpg` and `art_58_watercolor_landscape_painting.jpg` had identical SHA-256 `30b656209fa9...`). All 7 duplicates were safely pruned to prevent evaluation bias.

---

## 3. Generative Architecture Coverage

The AI-generated partition includes **17 distinct generative models** spanning four primary technological families:

| Generator Family | Generators Included | Samples | Key Architectural Paradigms Tested |
|:---|:---|---:|:---|
| **Flow-Matching (Flux)** | `flux_pro_v1.1`, `flux_2_flex`, `flux_schnell` | 180 | Rectified flow matching, 12B/24B parameter diffusion transformers with continuous-time formulation. |
| **Latent Diffusion Models** | `sd_3.5_large`, `ideogram_v3`, `recraft_v3`, `hunyuan_v3` | 240 | Multimodal diffusion transformers (MMDiT), high-resolution spatial latents, advanced typographic rendering. |
| **Autoregressive / Flow Hybrid** | `qwen_2512`, `glm_image`, `wan_v2.6`, `seedream_v3`, `seedream_v4`, `z_image` | 360 | Discrete visual tokenizers, next-token autoregressive generation, bilingual vision-language decoders. |
| **Commercial Closed API SOTA** | `gpt_image_1.5`, `gemini_3_pro`, `grok_aurora`, `leonardo_phoenix` | 238 | Proprietary closed-source multi-stage rendering pipelines with heavy post-filtering and super-resolution. |
| **Total AI Images** | **17 Generators** | **1,018** | **Exhaustive coverage of current generative image synthesis** |

---

## 4. Scene & Subject Categories

The dataset spans six balanced photographic and visual categories:

| Category | AI Images | Real Photos | Total | Forensic Challenges Tested |
|:---|---:|---:|---:|:---|
| **Art** | 170 | 166 | 336 | Digital paintings, watercolor textures, canvas grain, brushstroke synthesis. |
| **Portrait** | 170 | 170 | 340 | Skin texture, pore rendering, iris reflection, hair strand fine detail, ear anatomy. |
| **Product** | 170 | 169 | 339 | Studio lighting, reflections, synthetic text labels, edge bevels, materials. |
| **Food** | 170 | 169 | 339 | Moisture, organic textures, steam, depth of field, translucency. |
| **Animal** | 170 | 169 | 339 | Fur density, whiskers, ocular clarity, natural motion blur. |
| **Landscape** | 168 | 170 | 338 | Complex foliage, cloud gradients, atmospheric perspective, geological formations. |
| **Total** | **1,018** | **1,013** | **2,031** | **Broad semantic distribution across natural and synthetic scenes** |

---

## 5. Technical Specifications

- **File Formats:** PNG (AI generations, lossless) and JPEG (Real photographs, high-quality camera captures)
- **Color Space:** Standard RGB (8 bits per channel)
- **Pixel Dimensions:** Variable high resolution (native outputs ranging from $1024 \times 1024$ to $2048 \times 2048$)
- **Storage Location:** `D:\KalDrishti\model_testing_and_scoring\datasets\whole_image_screening\`
  - `images/`: Hard-linked image directory (zero redundant disk footprint)
  - `metadata.csv`: Per-image manifest mapping `dest_filename`, `label`, `label_name`, `generator`, `generator_family`, `category`, `sha256`, `width`, `height`, and `format`.
  - `dataset_manifest.json`: Complete cryptographic and demographic manifest.

---

## 6. Intended Use & Forensic Boundaries

### Intended Use
- Objective, reproducible benchmarking of whole-image AI-generated image screening detectors.
- Stress testing detector robustness against diverse generative architectures.
- Calibrating operational decision thresholds for forensic intake triage.

### Out-of-Scope & Non-Permitted Uses
- **Do NOT use for detector training:** This is an evaluation-only benchmark. Training on this dataset voids its validity as an independent forensic test set.
- **Do NOT use for localization:** This dataset evaluates whole-image generation. It does not contain localized edit masks, inpainting boundaries, or face-swap seam annotations.
- **Do NOT interpret scores as absolute authenticity proof:** A detector score indicates statistical resemblance to generative model distributions; it does not replace expert chain-of-custody or metadata verification.
