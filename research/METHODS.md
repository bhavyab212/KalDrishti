# Experiment methods and citations

## From input to interpretation

```mermaid
flowchart LR
    A[Define claim and labels] --> B[Preserve bytes and SHA-256]
    B --> C[Group related files]
    C --> D[Development and calibration]
    C --> E[Holdout and external cohorts]
    D --> F[Freeze recipe and threshold]
    F --> G[Score each eligible input]
    E --> G
    G --> H[Report misses, false alarms, coverage and artifacts]
```

1. **Match the evidence.** Comparisons to Phase B join on SHA-256, case and label. A face crop, a full image, and a reference pair require their own evaluation. The matched result file stores positive and negative denominators and both confusion counts. [Matched Phase B results](image-forensics/matched_phase_b.csv)
2. **Freeze preprocessing and cutoffs.** The case-specific study records crops, model weights, score polarity, calibration and fusion recipes. Use the saved scores and calibrated labels to reproduce the leaderboard. Fitting a threshold on the evaluation images produces an exploratory score. [Recipes](image-forensics/reports/case_specific_image_forensics_20261208_234803/recipes_summary.csv) · [Model inventory](image-forensics/reports/case_specific_image_forensics_20261208_234803/model_inventory.csv)
3. **Count the right output.** Image-level scores describe screening. A model map shows where a model responded. Registration and valid overlap support a measured change relative to a specific reference. Location accuracy requires independent edit masks or intervals. [Case matrix](image-forensics/reports/case_specific_image_forensics_20261208_234803/case_matrix.csv)
4. **Keep uncertain and unavailable outcomes visible.** Compare precision and recall at comparable coverage. Inspect false alarms, difficult subgroups and failed checks. [Experiment log](image-forensics/reports/case_specific_image_forensics_20261208_234803/experiment_log.csv) · [Slice metrics](image-forensics/reports/case_specific_image_forensics_20261208_234803/slice_metrics.csv)

## Technique families

| Technique | Measured signal | What to check in the results |
| --- | --- | --- |
| Multi-crop whole-image classifiers | Smaug responds to one or several spatial crops. The frozen Quick recipe combines the one-crop result with Detectra and CommFor. The Forensic recipe uses additional model families and image features. | Compare by generator, dataset and hard negatives. A change to calibration can move the binary decisions even if the raw model ranking stays fixed. [Recipe implementation](image-forensics/case_forensics_benchmark/run_benchmark.py) · [Smaug model card](https://huggingface.co/abacusai/Smaug-AI-Image-Detector) |
| Approach 5 and semantic blending | The historical experiment trained on physical and statistical cues and combined the result with a frozen CLIP head. The later recreation evaluated a different feature and model recipe. | Phase A had 45 source images. Its historical 86.0% similarity-grouped result, 82.0% source-grouped result and later recreation belong to separate evaluation records. [Phase A report](image-forensics/historical/phase-a/report.md) · [Historical recreation record](image-forensics/reports/case_specific_image_forensics_20261208_234803/historical_custom45_loocv.json) |
| Face models | GenD, DFD-HR, FSFM, SBI and SigLIP2 contribute face-level evidence. A supplied crop isolates classifier performance. A full scene also tests whether the relevant face was found. | Inspect swaps, attributes and reenactment separately. Review the reported crop counts and missing proposals. [GenD implementation](https://github.com/yermandy/GenD) · [Slices](image-forensics/reports/case_specific_image_forensics_20261208_234803/slice_metrics.csv) |
| Local generative edits | DinoLizer looks for generative inpainting traces. Sliding windows let the model inspect small regions at a larger scale. | Compare image-level scores with mask IoU and false flagged area. The MagicBrush slice generated many false alarms. The OpenSDI external positives were full-frame synthetic images in this benchmark. [DinoLizer implementation](https://github.com/anonyme610/dinolizer) · [MagicBrush paper and data](https://osu-nlp-group.github.io/MagicBrush/) |
| Conventional edits | TruFor combines RGB and learned noise traces. Classical measures and copy-move matching probe narrower patterns. | Crop, recompression and domain shift can change the traces. Treat regions on the reliability and response maps in context. [TruFor project](https://grip-unina.github.io/TruFor/) · [Phase B report](image-forensics/historical/phase-b/report.md) |
| Provenance and context | C2PA validates credential assertions and binding. Caption checks measure image and text consistency. | Track unsigned metadata, unsupported or absent credentials, trust and content mismatch as separate outcomes. [C2PA specification](https://spec.c2pa.org/specifications/) · [Dataset cards](image-forensics/reports/case_specific_image_forensics_20261208_234803/dataset_cards.md) |
| Audio and video techniques | Windowed classifiers, voice-activity gating, temporal and acoustic alignment, region tracks, reference subtraction and independent sync checks. | Read the technique ablations, AUROC, operating point, coverage, temporal or spatial IoU, and runtime for the intended task. [Audio evidence](audio-forensics/README.md) · [Video evidence](video-forensics/README.md) |

Upstream sources describe the original methods and data. The linked CSVs and reports describe what KalDrishti measured in its own runs.
