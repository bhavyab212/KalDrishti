# Dataset Card: KalDrishti Face Manipulation Benchmark (1,288 Still Images)

## 1. Overview & Dataset Scope
- **Dataset Name:** KalDrishti Face Forensics Benchmark (Still Images)
- **Use Case:** Use Case 3 — Face manipulation detection in still images
- **Total Images:** 1,288 still face images
- **Class Balance:**
  - **Authentic (Pristine):** 500 images (38.8%)
  - **Manipulated (Deepfake):** 788 images (61.2%)
- **Hardware Profile:** Evaluated on NVIDIA GeForce RTX 3060 Laptop GPU (6 GB VRAM, 5.5 GiB peak ceiling)
- **Primary Tasks:** Identity face swap screening, facial expression reenactment detection, facial attribute editing localization, and fully synthesized face discrimination.

---

## 2. Manipulation Taxonomy & Modalities

| Manipulation Modality | Count | % of Benchmark | Source Generator / Pipeline | Ground-Truth Basis & Provenance |
|-----------------------|-------|----------------|-----------------------------|---------------------------------|
| **Authentic Portraits** (`none`) | 300 | 23.3% | Unaltered camera capture | IMDB-WIKI celebrity photography archive |
| **Authentic Video Frames** (`none`) | 200 | 15.5% | H.264 camera capture | FaceForensics++ original pristine YouTube sequences |
| **Face Swap** (`face_swap`) | 292 | 22.7% | InsightFace / Deepfakes / FaceSwap | Identity transfer swapping source face onto target body |
| **Expression Reenactment** (`expression_reenactment`) | 146 | 11.3% | Face2Face / NeuralTextures | Source facial expressions transferred to target identity |
| **Facial Attribute Editing** (`attribute_editing`) | 200 | 15.5% | Stable Diffusion Inpainting | Localized edits (hair, eyes, skin, facial geometry) paired with IMDB-WIKI originals |
| **Synthesized Faces** (`face_synthesis`) | 150 | 11.6% | Stable Diffusion v1.5 Text2Img | Entire face synthetically generated from latent noise |

---

## 3. Data Lineage & Provenance Sources

1. **FaceForensics++ (TUM / Rossler et al., ICCV 2019):**
   - High quality c23 compression tier.
   - Extracted pristine original camera frames, Face2Face reenactments, NeuralTextures GAN renderings, FaceSwap transfers, and Deepfakes neural autoencoder swaps.
   - Standard OpenCV facial landmark detection with 25% boundary expansion margin preserving hairline and chin blending boundaries.
2. **DeepFakeFace (OpenRL Lab / Yin et al., 2023):**
   - Controlled paired benchmarking: each manipulated face has an associated pristine identity from IMDB-WIKI.
   - Stable Diffusion inpainting for localized attribute modification without altering unedited regions.
   - Full-frame diffusion generation for whole-face generative screening.
3. **DeepFakeFaceSwap (Kenjon / In-the-Wild):**
   - Diverse in-the-wild facial swaps under variable illumination, pose, and resolution.

---

## 4. Integrity, Formatting & Licensing

- **Image Format:** JPEG (Quality=95) with preserved color space (sRGB).
- **Resolution:** 256x256 to 512x512 pixels.
- **Checksums:** Every individual sample has a cryptographically computed SHA-256 hash recorded in `metadata.csv`.
- **License Compliance:**
  - IMDB-WIKI / DeepFakeFace: Research and educational evaluation use.
  - FaceForensics++: Non-commercial academic research terms (TUM).
  - Benchmark layout: Retained locally under `datasets/face_manipulation/images/`.
