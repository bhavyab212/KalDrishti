# Dataset Card: Partial AI Editing and Localization (MediaEval 2026 / SAGI-D COCO Subset)

## 1. Dataset Overview and Task Scope

This dataset is dedicated strictly to **Use Case 1: Partial AI Editing and Localization** within the KalDrishti forensic framework. It evaluates the ability of forensic models to:
1. Detect whether an image contains localized generative modifications (inpainting, generative fill, object removal, or object replacement).
2. Spatially delineate the manipulated pixels via a binary localization mask against pixel-level ground truth.

This dataset specifically isolates localized generative tampering from whole-image synthetic generation, face-swapping, and semantic out-of-context misattribution.

## 2. Provenance and Acquisition Details

- **Benchmark Source:** MediaEval 2026 Synthetic Image Detection (Task B: Manipulated Region Localization), developed by the MeVer Team (ITI-CERTH).
- **Project URL:** [https://mever-team.github.io/SAGI/](https://mever-team.github.io/SAGI/)
- **Benchmark Code & Docs:** [https://github.com/mever-team/mediaeval2026-sid](https://github.com/mever-team/mediaeval2026-sid)
- **Archive URL:** `https://artifacts.mever.iti.gr/MediaEval2025/taskb_val.tar`
- **Retrieval Method:** Direct authenticated HTTP Range-request tar stream extraction (`Offset: 16,520,107,520 bytes`).
- **Source Originals Acquisition:** Complete 1-to-1 retrieval of 500 matching authentic MS-COCO 2017 validation photographs from `http://images.cocodataset.org/val2017/` stored locally under `source_originals/`.
- **Retrieval Date:** November 22, 2026.
- **License / Terms:** The MediaEval Task B dataset annotations and synthetic edits are provided under Creative Commons Attribution 4.0 International (CC-BY 4.0). Base real images originate from the MS-COCO 2017 validation dataset (Flickr terms / non-commercial research use).

## 3. Dataset Composition and Split

A balanced, stratified subset of **1,000 evaluated images** was sampled from the official COCO validation split to strictly prevent data leakage from training distributions:

| Subset / Category | Evaluated Images | GT Masks | Source Originals | Label | Format | Ground Truth Status |
|:---|---:|---:|---:|:---:|:---:|:---|
| **Authentic Images** | 500 | 0 | 500 | `0` (Real) | JPEG | Untampered MS-COCO original photos (all-zero ground truth mask) |
| **Manipulated Images** | 500 | 500 | 500 | `1` (Tampered) | JPEG | Localized inpainting / generative replacement with pixel mask |
| **Total Media Assets** | **1,000** | **500** | **500** | - | - | **100% paired, 0 missing masks, 0 missing source originals** |

### Spatial Dimensions and Resolution
- **Width Range:** 240 px to 2,048 px (Median: 640 px, Mean: 622.5 px)
- **Height Range:** 168 px to 2,048 px (Median: 480 px, Mean: 521.9 px)
- **High-resolution outliers (>1024 px):** 39 images (dynamically resized during inference to preserve GPU VRAM while strictly interpolating back to native resolution for pixel-level IoU).

## 4. Manipulation Taxonomy & Breakdown

### Edit Scope & Generative Preservation
All 500 manipulated images are classified under `edit_scope: local_inpainting_preserving_background`. The surrounding context retains the authentic camera sensor characteristics and scene geometry, while only the masked region was generated or inpainted:

| Manipulation Method | Generator / Family | Count | Percentage | Description |
|:---|:---|---:|---:|:---|
| `removeanything` | LaMa (Large Mask Inpainting) | 173 | 34.6% | Object erasure and background texture hallucination |
| `controlnet` | Stable Diffusion 1.5 / 2.0 | 90 | 18.0% | Controlled regional replacement guided by edge/pose hints |
| `powerpaint` | RealisticVision | 83 | 16.6% | High-fidelity prompt-guided task-driven inpainting |
| `inpaintanything` | Stable Diffusion 2.0 | 79 | 15.8% | Segment-Anything (SAM) + SD2 generative object substitution |
| `hdpainter` | Stable Diffusion 2.0 / DreamShaper | 75 | 15.0% | High-resolution paint-by-example generative completion |

### Boundary Blending Methods
- **`direct` (Direct Inpaint / Raw Insertion):** 433 images (86.6%) — Direct raster insertion of generator output into source canvas.
- **`upscaled`:** 36 images (7.2%) — Inpainted region post-processed with super-resolution prior to compositing.
- **`blended`:** 31 images (6.2%) — Poisson gradient domain or Gaussian alpha feathering applied at the edit boundary.

### Tamper Coverage Distribution (Manipulated Set)
- **Minimum Coverage:** 0.02% (very small localized erasure / retouch)
- **25th Percentile:** 3.69%
- **Median Coverage:** 10.87%
- **75th Percentile:** 26.15%
- **Maximum Coverage:** 94.90%
- **Mean Coverage:** 17.31%

## 5. Storage and File Integrity

- **Directory Structure:**
  ```
  D:\KalDrishti\model_testing_and_scoring\datasets\partial_ai_edit\
  ├── images\           # 1,000 evaluated images (500 authentic, 500 tampered)
  ├── masks\            # 500 binary .png ground-truth masks (255 = tampered, 0 = authentic)
  ├── source_originals\ # 500 matching authentic MS-COCO source photos for tampered set
  └── metadata.csv      # Master manifest with per-file SHA-256, labels, and edit scopes
  ```
- **File Manifest (`metadata.csv`):** Contains exact columns `image_id`, `label`, `label_name`, `manipulation_method`, `generator`, `blending`, `edit_scope`, `source_image_id`, `has_mask`, `mask_filename`, `mask_exists`, `mask_tamper_coverage`, `source_original_exists`, `width`, `height`, `format`, `sha256`, `size_bytes`.
- **Integrity Rule:** All hashes and images were verified locally before inference. No image data or hashes were transmitted to external servers.
