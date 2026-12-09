# KalDrishti research results

[Download the interactive research explorer](https://raw.githubusercontent.com/bhavyab212/KalDrishti/main/research/index.html) and open it in a browser. It runs offline and includes charts, cohort controls, a searchable scorecard for each modality and CSV export of the displayed rows.

| Research area | What to read |
| --- | --- |
| [Image forensics](image-forensics/ARCHIVE.md) | Whole-image synthesis, manipulated faces, local edits, tampering, background changes, mixed images, reference matching, provenance and captions |
| [Audio forensics](audio-forensics/README.md) | Synthetic speech, local edits, music, singing, mixtures, reference signals and audio/video synchronization |
| [Video forensics](video-forensics/README.md) | Whole-video generation, face and regional edits, temporal continuity, speech and synchronization |
| [Methods and citations](METHODS.md) | How to interpret results and trace each method to its inputs and implementation |

### What changed in the image benchmark

On identical files from Phase B, the forensic whole-image ensemble gained **2.8 percentage points**, the GenD-based face ensemble gained **7.6 points**, and sliding-window DinoLizer gained **9.1 points** on SAGI-D. Conventional tampering moved **−0.6 points**. These are changes in balanced accuracy, with a separate denominator for each test. [Matched results](image-forensics/matched_phase_b.csv)

The external whole-image score for the frozen Quick recipe was **95.7%**. Replaying the same settings on a smaller custom set gave **76.2%**. The case report also records false alarms, misses, and dataset-specific limitations. [Image interpretation and comparisons](image-forensics/ARCHIVE.md)

### Reading the results

The reports group results by the question asked of the evidence. Whole-image synthesis, face manipulation, image alterations and provenance use different labels and different kinds of evidence.

**Balanced accuracy** averages the proportion of positives caught and the proportion of controls correctly cleared. **AUROC** measures how well scores rank positives above controls over many cutoffs. **IoU** measures overlap between a predicted region and its labeled reference region. Coverage records which inputs were actually scored. Read these measures together with the cohort size, false alarms and misses.
