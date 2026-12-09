# Dataset Card: KalDrishti Context Verification Benchmark (NewsCLIPpings Subset)

## 1. Overview & Dataset Scope

- **Dataset Name:** KalDrishti Image-Context and Event-Claim Verification Benchmark (NewsCLIPpings-Balanced-1200)
- **Use Case:** Use Case 4 — Image-context and event-claim verification (truthful, miscaptioned, out-of-context, contradicted, or unverified claims)
- **Total Multimodal Pairs:** 1,200 evaluation pairs
- **Unique Images:** 1,169 distinct news photographs (JPEG)
- **Unique Articles:** 1,074 news article context files (JSON)
- **Class Balance:**
  - **Authentic (Pristine Context):** 600 pairs (50.0%)
  - **Miscaptioned / Out-of-Context:** 600 pairs (50.0%)
- **Hardware Profile:** Evaluated on NVIDIA GeForce RTX 3060 Laptop GPU (6 GB VRAM, 5.5 GiB peak ceiling)
- **Primary Task:** Discriminating whether an image and its accompanying caption/event claim truthfully correspond to each other or represent an out-of-context miscaptioning (cheapfake / decontextualization).

> **Forensic Distinction:** This task does NOT measure pixel-level tampering, copy-move splicing, or synthetic face artifacts. The pixels in the photographs are authentic camera captures from photojournalistic sources; the manipulation is strictly contextual/semantic (multimodal misalignment between visual evidence and textual claim).

---

## 2. Manipulation Taxonomy & Swap Strategies

The dataset utilizes the rigorous adversarial generation taxonomy established by Luo et al. (EMNLP 2021) in *NewsCLIPpings: Automatic Generation of Out-of-Context Multimodal Media*. Instead of trivial random caption shuffling (which simple bag-of-words models can detect), NewsCLIPpings employs automated adversarial retrieval to produce plausible, high-difficulty distractors across four distinct failure modes:

| Condition / Strategy | Label | Samples | % of Benchmark | Adversarial Construction Pipeline | Forensic Significance |
|:---|:---:|:---:|:---:|:---|:---|
| **Authentic Context** (`authentic`) | 0 | 600 | 50.0% | Verifiable pristine image + published caption pair from original photojournalistic coverage. | Tests false positive rate (specificity) when confronted with real, complex news imagery and captions. |
| **Person / Entity Swap** (`person_swap`) | 1 | 150 | 12.5% | SBERT-based entity and semantic retrieval: captions describing similar events/people paired with visually similar faces/figures. | Tests fine-grained named entity discrimination (e.g. confusing one political figure or athlete for another). |
| **Scene / Location Swap** (`scene_swap`) | 1 | 150 | 12.5% | Places365 ResNet-50 scene feature nearest neighbors: captions swapped between visually similar environments (e.g. courthouses, press briefings, stadiums). | Tests environmental and contextual coherence across differing geographic locations or events. |
| **Semantic Mismatch (Text-Image)** (`semantics_text_image`) | 1 | 150 | 12.5% | CLIP cross-modal similarity matching: retrieves captions that have high cosine similarity to the visual content but describe unrelated events. | Directly attacks dual-encoder CLIP visual-semantic alignment manifolds. |
| **Semantic Mismatch (Text-Text)** (`semantics_text_text`) | 1 | 150 | 12.5% | CLIP text-embedding nearest neighbor matching: retrieves captions semantically close to the true caption but belonging to different images. | Tests fine-grained semantic drift and event divergence. |

---

## 3. Data Lineage & Provenance Sources

1. **NewsCLIPpings Benchmark (Luo et al., EMNLP 2021):**
   - Official paper: *NewsCLIPpings: Automatic Generation of Out-of-Context Multimodal Media* (Grace Luo, Trevor Darrell, Anna Rohrbach; UC Berkeley, EMNLP 2021).
   - Official repository: `https://github.com/g-luo/news_clippings`
   - Split: Test split annotations from `merged_balanced/test.json` (unbiased mixture across all retrieval strategies).
2. **VisualNews Repository (Liu et al., EMNLP 2021):**
   - Origin of source photographs and full news articles: VisualNews dataset containing over 1 million photojournalistic articles.
   - Outlets sampled in this benchmark:
     - **BBC** (British Broadcasting Corporation)
     - **The Guardian**
     - **USA Today**
     - **The Washington Post**
   - Topics include international politics, climate, economics, crime, sports, arts, and science.
3. **Sampling Protocol:**
   - Stratified random sampling with fixed seed (`seed = 42`) ensuring exactly 600 authentic and 600 manipulated pairs (150 per swap category).
   - Preserves 1-to-1 association between images, captions, source articles, and bounding boxes.
   - Avoids contamination from training or validation splits.

---

## 4. Integrity, Formatting & Licensing

- **Image Format:** JPEG (RGB, standard color profile).
- **Resolution Range:** Widths ranging from 256 to 1200 pixels; Heights from 170 to 1200 pixels.
- **Context Metadata:** Every sample includes:
  - `sample_id`: Unique identifier (e.g., `nc_test_000042`)
  - `filename`: Image filename in `datasets/context_verification/images/`
  - `image_sha256`: Cryptographic SHA-256 hash of the image file
  - `image_width` & `image_height`: Explicit pixel dimensions
  - `caption`: Full original news caption / claim
  - `label`: Binary ground truth (`0 = Authentic`, `1 = Miscaptioned/Out-of-Context`)
  - `swap_category`: Generation mechanism (`authentic`, `person_swap`, `scene_swap`, `semantics_text_image`, `semantics_text_text`)
  - `source_outlet`: News agency publisher
  - `topic`: News category / domain
  - `article_path`: Relative path to full source article JSON in `datasets/context_verification/articles/`
- **License Terms:**
  - NewsCLIPpings is released under the MIT License for academic and forensic research.
  - VisualNews images and text are distributed under fair-use provisions for non-commercial research and evaluation.
  - All data is stored locally under `D:\KalDrishti\model_testing_and_scoring\datasets\context_verification\`. No private data or external API requests are involved.
