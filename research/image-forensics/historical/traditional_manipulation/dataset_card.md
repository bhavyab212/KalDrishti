# Dataset Card: Traditional Image Manipulation and Localization (IMD2020 Real-Life Benchmark)

## 1. Dataset Overview and Forensic Task Scope

This dataset is dedicated strictly to **Use Case 2: Traditional Image Manipulation and Localization** within the KalDrishti forensic evaluation framework. It evaluates the capability of forensic architectures to:
1. Detect whether an image has been manipulated using traditional digital editing techniques: **image splicing / compositing**, **copy-move cloning**, **localized retouching**, or **object removal / content-aware fill**.
2. Accurately localize tampered pixel boundaries via a dense binary manipulation mask compared against human-annotated ground truth.
3. Maintain zero false alarm rates on authentic, unmodified camera photographs.

### Task Separation Principle
Forensic integrity requires keeping this use case strictly separated from:
- **Whole-Image AI Screening:** Whole-image generators (e.g. Midjourney, Stable Diffusion, Flux) synthesize entire rasters from scratch, embedding global frequency or latent generator artifacts across every pixel. In traditional manipulation, foreign elements or cloned regions are spliced into an authentic camera background, creating local boundary and sensor noise inconsistencies.
- **Partial Generative Inpainting (Use Case 1):** Modern diffusion-based generative fill leverages latent text-to-image priors. Traditional manipulation encompasses manual Photoshop edits, feathered cut-outs, copy-move duplication, and classical pixel-interpolation fills sourced from real-world human editing.
- **Face Manipulation (Use Case 3):** Face swaps and reenactments focus specifically on facial identity landmarks and biometric consistency. IMD2020 tests arbitrary scene objects, human bodies, animals, textures, and landscapes.
- **Out-of-Context Verification (Use Case 4):** Factual claim verification requires cross-modal external evidence retrieval, whereas traditional manipulation localization evaluates pixel-level physical, sensor, and compression integrity.

---

## 2. Provenance and Acquisition Details

- **Benchmark Source:** IMD2020 Real-Life Manipulated Images benchmark.
- **Reference Paper:** Adam Novozámský, Babak Mahdian, and Stanislav Saic, *"IMD2020: A Large-Scale Annotated Dataset Tailored for Detecting Manipulated Images"*, IEEE Winter Conference on Applications of Computer Vision Workshops (WACVW), 2020.
- **Academic Host:** Institute of Information Theory and Automation (UTIA), Czech Academy of Sciences.
- **Official Portal:** `http://staff.utia.cas.cz/novozada/db/`
- **Distribution Package:** Enhanced Parquet Release curated from upstream ForgeryVCR release: `https://huggingface.co/datasets/ThaneJoss/IMD2020`
- **Retrieval Date:** November 22, 2026.
- **License / Terms:** Academic and non-commercial research use. Real-life manipulated images originate from public internet submissions (including Reddit /r/PhotoshopBattles) paired with original pristine photos and manual ground-truth masks provided by the UTIA research team.
- **Local Storage:** `D:\KalDrishti\model_testing_and_scoring\datasets\traditional_manipulation\`

---

## 3. Dataset Composition and Ground-Truth Protocol

The evaluation benchmark contains **1,233 images** preserving official dataset integrity without artificial synthetic padding:

| Subset / Category | Evaluated Images | GT Masks | Source Originals Paired | Ground Truth Label | Resolution | Ground Truth Protocol |
|:---|---:|---:|---:|:---:|:---:|:---|
| **Authentic Originals** | 414 | 414 | 414 | `0` (Authentic) | 832 × 832 | All-zero binary mask (`0` = pristine pixel, 0% tamper ratio) |
| **Tampered Real-Life** | 819 | 819 | 777 | `1` (Tampered) | 832 × 832 | Manual pixel-level binary mask (`255` = tampered pixel) |
| **Total Media Assets** | **1,233** | **1,233** | **1,191** | - | - | **100% paired binary masks, 94.9% source original pairing** |

### Pairing and Ground-Truth Verification
- Every single evaluated image has an associated binary ground-truth mask stored in `masks/<stem>_mask.png`.
- Ground truth binary masks are strictly formatted: `0` for pristine background, `255` for manipulated pixels.
- The 414 authentic images have verified clean all-zero ground-truth masks, enabling measurement of pixel false alarm rate (FAR) and clean mask rate.
- 777 of the 819 tampered images are 1-to-1 paired with their authentic source original photograph archived under `source_originals/`, mapped via `orig_mapping.json`.

---

## 4. Manipulation Taxonomy & Breakdown

In IMD2020, manipulations represent real-world edits collected from internet challenges:

| Manipulation Category | Count (N) | Percentage | Description & Forensic Characteristics |
|:---|---:|---:|:---|
| **`splicing_compositing`** | 536 | 43.47% | Splicing an external subject/element into an authentic photo (donor noise inconsistency, boundary feathering, edge artifacts) |
| **`authentic_pristine`** | 414 | 33.58% | Untampered camera photographs from diverse consumer camera sensors and mobile phones |
| **`retouching_removal`** | 272 | 22.06% | Localized object removal, healing brush, or retouching (< 3.0% of total image area) |
| **`major_composite_splicing`** | 10 | 0.81% | Extensive multi-element montage or major composite background replacement (> 35.0% area) |
| **`copy_move_composition`** | 1 | 0.08% | Multiple identical or translated source regions cloned within the same canvas |

### Tampering Spatial Coverage Distribution (Tampered Subset)
- **Minimum Tamper Ratio:** 0.003% (minute pixel retouch)
- **25th Percentile:** 1.58%
- **Median Tamper Ratio:** 6.42%
- **75th Percentile:** 14.89%
- **Maximum Tamper Ratio:** 76.12%
- **Mean Tamper Ratio:** 10.15%

---

## 5. Directory Structure & File Manifest

```
D:\KalDrishti\model_testing_and_scoring\datasets\traditional_manipulation\
├── images\            # 1,233 evaluated PNG images (414 authentic, 819 tampered)
├── masks\             # 1,233 binary PNG ground-truth masks (255 = tampered, 0 = authentic)
├── source_originals\  # 414 matching authentic source original photographs
├── orig_mapping.json  # 2,010-item mapping from edit stem to authentic original filename
├── metadata.csv       # Master manifest with SHA-256 hashes, labels, and metrics
└── parquet_cache\     # Cached downloaded Parquet archive shards
```

### Metadata Fields (`metadata.csv`)
1. `sample_id`: Unique benchmark record identifier (e.g. `imd20_00006_fake`).
2. `filename`: Image filename in `images/`.
3. `label`: Binary classification target (`0` = authentic, `1` = tampered).
4. `class_name`: String label (`authentic` or `tampered`).
5. `manipulation_type`: Detailed manipulation category (`splicing_compositing`, `retouching_removal`, etc.).
6. `edit_scope`: Scope description (`local_tampering_preserving_background` or `authentic_unmodified`).
7. `image_path`: Relative path to image file.
8. `mask_path`: Relative path to paired ground-truth mask.
9. `source_original_path`: Relative path to authentic original photograph.
10. `source_original_present`: Boolean indicating whether paired source original is present.
11. `mask_present`: Boolean indicating whether ground truth mask is present.
12. `width`, `height`: Image dimensions (832 × 832).
13. `format`: Image raster encoding format (`PNG`).
14. `tamper_pixels`: Number of white pixels in ground truth mask.
15. `total_pixels`: Total pixels in image ($832 \times 832 = 692,224$).
16. `tamper_ratio_pct`: Percentage of altered pixels.
17. `sha256`: Cryptographic SHA-256 hash of the exact image bytes.
18. `split`: Fixed evaluation split (`test`).
