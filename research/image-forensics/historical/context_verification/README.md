# Forensic Evaluation Report: Image-Context and Event-Claim Verification

**Project:** KalDrishti Local Image Forensics
**Use Case:** Use Case 4 — Image-Context and Event-Claim Verification (Truthful, Miscaptioned, Out-of-Context, Contradicted, or Unverified Claims)
**Evaluation Workspace:** `D:\KalDrishti\model_testing_and_scoring\`
**Date:** November 23, 2026
**Hardware Platform:** NVIDIA GeForce RTX 3060 Laptop GPU (6 GB GDDR6 VRAM, strictly enforced 5.5 GiB peak ceiling)
**Execution Environment:** Isolated local Python 3.12 environment with CUDA acceleration (PyTorch 2.4.1+cu124, transformers 4.45.2, torchvision 0.19.1+cu124). Zero external network calls during evaluation.

---

## 1. Executive Summary & Forensic Context

### 1.1 Scope and Task Definition
Image-context and event-claim verification addresses one of the most pervasive forms of visual disinformation: **out-of-context miscaptioning** (frequently termed "cheapfakes" or semantic decontextualization). In this scenario, authentic, unmanipulated photographs from reputable sources are paired with fabricated, contradictory, or misleading captions to support false narratives regarding:
- **Identity & Entity Subversion:** False attribution of pictured persons to different public figures, political actors, or criminal suspects (`person_swap`).
- **Geographic & Environmental Relocation:** Reusing genuine disaster, military conflict, or protest imagery from one location and claiming it represents a different event or city (`scene_swap`).
- **Semantic & Event Divergence:** Pairing images with captions describing completely distinct historical, cultural, or political events while exploiting visual-thematic overlaps (`semantics_text_image` and `semantics_text_text`).

### 1.2 Separation from Other Forensic Tasks
Rigorous forensic triage demands strict modular separation across use cases:
- **Not Pixel Tampering (Use Case 1 & Use Case 2):** Unlike inpainting, copy-move, or splicing detection, the photographic pixels in context verification are **100% authentic camera captures**. The fraud is entirely multimodal and semantic.
- **Not Face Manipulation (Use Case 3):** Face swap detection analyzes anatomical landmarks, boundary blending seams, and frequency anomalies. Context verification evaluates whether a real, unedited portrait genuinely depicts the person and event named in the caption.
- **Not Whole-Image AI Screening (Use Case 5):** AI detector models search for latent diffusion noise or GAN frequency fingerprints. Passing an out-of-context news photo to an AI generator screener will correctly flag the image as "Real" while completely missing the contextual lie.
- **Strictly Multimodal Requirement:** The analysis requires **both** the image and the claim/caption. Evaluating the image alone cannot detect a caption falsehood.

---

## 2. Benchmark Dataset & Experimental Setup

### 2.1 Dataset Composition (KalDrishti Context Verification Benchmark)
The evaluation benchmark was constructed using the official annotations of **NewsCLIPpings** (Luo et al., UC Berkeley, EMNLP 2021) combined with photojournalistic images and article contexts from the **VisualNews** repository. The benchmark comprises exactly **1,200 multimodal evaluation pairs** (600 authentic vs 600 manipulated):

| Condition / Swap Category | Sample Count | % of Benchmark | Adversarial Construction Pipeline | Forensic Significance Tested |
|:---|---:|---:|:---|:---|
| **Authentic Context** (`authentic`) | 600 | 50.00% | Pristine photojournalistic image + original published caption (BBC, Guardian, USA Today, Washington Post). | Specificity on complex, genuine news photography and journalistic language. |
| **Scene / Location Swap** (`scene_swap`) | 150 | 12.50% | Places365 ResNet-50 visual nearest-neighbor caption retrieval across divergent geographic venues. | Detection of geographic relocation and environmental mismatch. |
| **Semantic Mismatch (Text-Text)** (`semantics_text_text`) | 150 | 12.50% | CLIP text-embedding nearest-neighbor retrieval between semantically proximate news articles. | Sensitivity to topic drift, chronological divergence, and event substitution. |
| **Semantic Mismatch (Text-Image)** (`semantics_text_image`) | 150 | 12.50% | CLIP cross-modal nearest-neighbor retrieval matching visual features to unrelated text claims. | Direct stress-test of cross-modal alignment manifolds against adversarial distractors. |
| **Person / Entity Swap** (`person_swap`) | 150 | 12.50% | SBERT named-entity and semantic retrieval matching similar demographics/settings. | Fine-grained named-entity verification (distinguishing identity within the same social role). |
| **Total Benchmark** | **1,200** | **100.0%** | **600 Authentic (50.0%) vs 600 Miscaptioned (50.0%)** | **Balanced, non-trivial adversarial multimodal evaluation** |

Every sample has an explicit SHA-256 hash, pixel dimensions, source outlet, topic, and source article context recorded in `datasets/context_verification/metadata.csv`.

### 2.2 Evaluated Multimodal Architectures
Four diverse multimodal architectures representing distinct vision-language paradigms were installed locally in `.local/models/context_verification/` and evaluated:
1. **CLIP ViT-B/32 (`clip_vit_b32`):** Dual-encoder contrastive visual-semantic alignment model with ViT-B/32 vision transformer and 12-layer text transformer (Radford et al., ICML 2021; 151.28M params).
2. **CLIP ViT-L/14 (`clip_vit_l14`):** High-capacity dual-encoder with dense $14 \times 14$ patch tokenization and 24-layer vision transformer (Radford et al., ICML 2021; 427.62M params).
3. **BLIP ITM Base (`blip_itm_base`):** Cross-attention Multimodal Mixture of Encoder-Decoder (MED) with binary Image-Text Matching classification head (Li et al., ICML 2022; 223.74M params).
4. **ViLT B/32 ITM (`vilt_b32_itm`):** Monolithic convolution-free Vision-and-Language Transformer with direct linear patch projection and early fusion (Kim et al., ICML 2021; 111.60M params).

---

## 3. Comparative Evaluation Results

### 3.1 Overall Model Performance Scorecard

| Model Identifier | Architecture Family | Params (M) | Weights (MiB) | Load Time (s) | Mean Latency (ms) | Peak VRAM (MiB) | Default Bal Acc (%) | ROC-AUC | PR-AUC (AP) | Precision (%) | Recall (%) | Specificity (%) | F1 Score (%) | Calibrated Threshold | Calibrated Bal Acc (%) |
|:---|:---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`clip_vit_l14`** | Large Dual-Encoder ViT-L/14 | 427.62 | 1631.3 | 1.59 | 51.83 | 1706.0 | 50.00%* | **0.8925** | **0.8957** | **80.06%** | **83.17%** | **79.33%** | **81.54%** | 0.3781 | **81.33%** |
| **`blip_itm_base`** | Cross-Attention MED + ITM | 223.74 | 853.7 | 0.84 | 58.41 | 990.0 | **72.33%** | 0.7968 | 0.7920 | 73.51% | 69.83% | 74.83% | 71.62% | 0.5434 | 72.50% |
| **`clip_vit_b32`** | Base Dual-Encoder ViT-B/32 | 151.28 | 577.2 | 7.76 | **27.42** | 634.0 | 50.00%* | 0.7507 | 0.7432 | 67.82% | 68.50% | 67.50% | 68.16% | 0.3533 | 68.00% |
| **`vilt_b32_itm`** | Monolithic Transformer ITM | **111.60** | **425.8** | **0.44** | 33.11 | **502.0** | 53.33% | 0.5749 | 0.5666 | 54.76% | 38.33% | 68.33% | 45.10% | 0.0345 | 58.25% |

*\*Note on Default Thresholds: CLIP models output uncalibrated cosine distances where natural image-caption pairs center around 0.35–0.38 distance. The uncalibrated default threshold (0.77/0.78) predictably flags zero samples as mismatches (100% specificity, 0% recall). Upon calibrating to the operational boundary ($\tau^* = 0.3781$), `clip_vit_l14` demonstrates dominant benchmark performance (81.33% balanced accuracy, 0.8925 ROC-AUC).*

---

### 3.2 Manipulation Subcategory Recall & Robustness Breakdown

The table below breaks down model detection capabilities across the four adversarial miscaptioning strategies and authentic specificity (measured at each model's operational threshold: $\tau = 0.50$ for BLIP and ViLT, calibrated $\tau^*$ for CLIP models):

| Model Identifier | Operating Threshold | Person Swap Recall (%) (N=150) | Scene Swap Recall (%) (N=150) | Semantic (Text-Image) Recall (%) (N=150) | Semantic (Text-Text) Recall (%) (N=150) | Authentic Specificity (%) (N=600) |
|:---|:---:|---:|---:|---:|---:|---:|
| **`clip_vit_l14`** | $\tau^* = 0.3781$ | **61.33%** (92/150) | **93.33%** (140/150) | **86.67%** (130/150) | **91.33%** (137/150) | **79.33%** (476/600) |
| **`blip_itm_base`** | $\tau = 0.5000$ | 50.00% (75/150) | 84.67% (127/150) | 62.67% (94/150) | 82.00% (123/150) | 74.83% (449/600) |
| **`clip_vit_b32`** | $\tau^* = 0.3533$ | 52.67% (79/150) | 84.67% (127/150) | 50.00% (75/150) | 86.67% (130/150) | 67.50% (405/600) |
| **`vilt_b32_itm`** | $\tau = 0.5000$ | 32.00% (48/150) | 47.33% (71/150) | 38.00% (57/150) | 36.00% (54/150) | 68.33% (410/600) |

---

## 4. Key Forensic Observations & Analytical Breakdown

### 4.1 The Dual-Encoder Cosine Calibration Phenomenon
A critical operational insight from this evaluation is the fundamental difference in output representation between **dual-encoder contrastive models** (CLIP) and **cross-attention classification models** (BLIP):
1. **Uncalibrated Cosine Collapse:** In CLIP, visual and textual features are mapped to separate unit spheres, and similarity is computed as a dot product $\cos(\theta) \in [-1.0, 1.0]$. In natural datasets, genuine image-caption pairs rarely exhibit cosine similarities above $0.35$; their normalized mismatch distance $(1 - \cos)/2$ clusters tightly between $0.30$ and $0.42$. Consequently, naive application of arbitrary default thresholds (e.g. $0.50$ or $0.77$) results in total detection failure ($0\%$ recall).
2. **Dominant Discriminative Power When Calibrated:** Once calibrated via Youden's J statistic ($\tau^* = 0.3781$), **CLIP ViT-L/14 achieves the highest overall accuracy (81.33%) and benchmark-leading ROC-AUC (0.8925)**. Its dense $14 \times 14$ patch representations capture subtle environmental context that separates genuine news scenes from out-of-context impostors.

### 4.2 Cross-Attention Native Calibration (BLIP)
- **Plug-and-Play Probabilistic Scoring:** BLIP's ITM head is explicitly trained with cross-entropy loss over binary matched/unmatched pairs. Its output reflects a true posterior probability $P(\text{Mismatch}) \in [0.0, 1.0]$.
- **Immediate Out-of-the-Box Viability:** At default threshold $\tau = 0.50$, BLIP achieves **72.33% balanced accuracy**, with 74.83% specificity on authentic news and 84.67% recall on scene swaps. This makes BLIP exceptionally dependable when uncalibrated zero-shot deployment is mandated.

### 4.3 The "Named Entity Blindness" Challenge (Person Swaps)
Across all four architectures, **person/entity swaps represent the most challenging failure mode**:
- Detection rates on person swaps hovered between **32.00% (ViLT)**, **50.00% (BLIP)**, and **61.33% (CLIP ViT-L/14)**.
- **Root Cause:** SBERT entity swaps pair genuine news photographs with captions describing individuals of similar gender, age, and profession in comparable settings (e.g. swapping one diplomat at a summit for another). Foundation vision-language models pre-trained on generic web captions excel at semantic category matching ("man in suit speaking at microphone") but lack fine-grained facial biometric resolution. When background context matches the caption, the model fails to register the facial substitution.

### 4.4 Monolithic Transformer Bottlenecks (ViLT Failure)
- ViLT achieved only **53.33% balanced accuracy** and a near-chance **0.5749 ROC-AUC**.
- Two architectural bottlenecks explain this failure:
  1. **Strict 40-Token Context Limit:** News wire captions frequently contain 30–60 words rich in geopolitical context. ViLT's fixed 40-position embedding table forced harsh truncation, lopping off critical names and event details.
  2. **Shallow Linear Patch Projection:** Omitting a deep convolutional or multi-layer visual backbone leaves ViLT unable to abstract high-level scene semantics from raw $32 \times 32$ pixel patches.

---

## 5. Operational Recommendations & Triage Strategy

1. **Primary Multimodal Screener:**
   - Deploy **CLIP ViT-L/14** calibrated at $\tau^* = 0.3781$ as the primary context verification engine. It delivers the highest discriminative confidence (0.8925 ROC-AUC, 81.33% balanced accuracy) with 51.8 ms latency and 1.7 GiB VRAM footprint, comfortably fitting the 5.5 GiB GPU ceiling.
2. **Zero-Configuration Fallback:**
   - Deploy **BLIP ITM Base** when threshold calibration data is unavailable. It operates reliably at $\tau = 0.50$ (72.33% balanced accuracy, 58.4 ms latency, 990 MiB VRAM).
3. **Mandatory Multi-Stage Pipeline for Person Claims:**
   - Because vision-language models miss 39–50% of entity swaps, multimodal verification **must not be used in isolation for identity claims**. A complete forensic pipeline must route person-related claims to:
     - Facial recognition and biometric comparison against official identity registries.
     - Named Entity Recognition (NER) + reverse-image search verification.

---

## 6. Checkpoint Hashes & Verification Log

All four models were installed and executed locally from `D:\KalDrishti\model_testing_and_scoring\.local\models\context_verification\`:

| Model Identifier | Weights File | Exact File Size (Bytes) | Cryptographic SHA-256 Hash | Parameter Count |
|:---|:---|---:|:---|---:|
| `clip_vit_b32` | `clip_vit_b32/pytorch_model.bin` | 605,247,071 | `a63082132ba4f97a80bea76823f544493bffa8082296d62d71581a4feff1576f` | 151,277,313 |
| `clip_vit_l14` | `clip_vit_l14/model.safetensors` | 1,710,540,580 | `a2bf730a0c7debf160f7a6b50b3aaf3703e7e88ac73de7a314903141db026dcb` | 427,616,513 |
| `blip_itm_base` | `blip_itm_base/pytorch_model.bin` | 895,139,697 | `017fb3e7f4e125f13a8a4717f1402dbe0d0bb877474b4a203db13a4447b0227f` | 223,744,258 |
| `vilt_b32_itm` | `vilt_b32_itm/pytorch_model.bin` | 446,463,583 | `8d79a91faf3067a25e604adac4717d064d4035b87d02a6ef9311222151a3ccea` | 111,595,777 |

All evaluation scripts, adapters, and benchmark artifacts are fully reproducible:
- Evaluator Script: [evaluate_context_verification.py](file:///D:/KalDrishti/model_testing_and_scoring/evaluate_context_verification.py)
- Adapter Definitions: [adapters.py](file:///D:/KalDrishti/model_testing_and_scoring/adapters.py)
- Model Manifest: [manifest.json](file:///D:/KalDrishti/model_testing_and_scoring/.local/models/context_verification/manifest.json)
- Per-Pair Predictions: [predictions.csv](file:///D:/KalDrishti/model_testing_and_scoring/reports/context_verification/predictions.csv)
- Benchmark Metrics: [model_comparison.csv](file:///D:/KalDrishti/model_testing_and_scoring/reports/context_verification/model_comparison.csv)
- Machine Summary: [summary.json](file:///D:/KalDrishti/model_testing_and_scoring/reports/context_verification/summary.json)


[Dataset card](dataset_card.md) · [Model comparison CSV](model_comparison.csv) · [Summary JSON](summary.json) · [Historical index](../README.md)
